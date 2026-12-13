/* StudyDesk agents.
 *
 * The six agents of the research_desk network, implemented as deterministic
 * code (no LLM needed). Each agent is a function (args, ctx) that uses only:
 *   - ctx.delegate(agentName, args)  — call another agent in this network
 *   - ctx.callAction(name, args)     — call a registered site action
 *   - ctx.trace(kind, message)       — write to the visible run trace
 *   - ctx.settings                   — visitor settings (incl. optional BYOK)
 *   - ctx.fetchImpl                  — fetch (browser or injected mock)
 *   - ctx.blackboard                 — shared run state (rounds, counts)
 *
 * Facts always come from the Wikipedia passages the reader fetched. The
 * synthesizer never invents content; the critic verifies every answer
 * against those passages and can send the run back for one more round.
 */

(function () {
  'use strict';

  var STOPWORDS = {};
  ('a an the and or of to in on for with by at from as is are was were be been being ' +
   'it its this that these those which who whom he she they we you i me my our their ' +
   'his her not no nor but if then than so such into over under after before between ' +
   'through during each other some any all both more most other only own same too very ' +
   'just also can could should would will shall may might must do does did have has had ' +
   'am an the').split(' ').forEach(function (w) { STOPWORDS[w] = true; });

  function words(text) {
    return (text || '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter(Boolean);
  }

  function keywordsOf(text) {
    var seen = {};
    var out = [];
    words(text).forEach(function (w) {
      if (w.length > 2 && !STOPWORDS[w] && !seen[w]) { seen[w] = true; out.push(w); }
    });
    return out;
  }

  function norm(text) {
    return (text || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').replace(/\s+/g, ' ').trim();
  }

  function splitSentences(text) {
    var clean = (text || '').replace(/\s+/g, ' ').trim();
    if (!clean) return [];
    var parts = clean.match(/[^.!?]+[.!?]+["')\]]*\s*/g) || [clean];
    return parts.map(function (s) { return s.trim(); }).filter(function (s) { return s.length >= 25; });
  }

  function hasNumberOrDate(s) {
    return /\b\d{3,4}\b/.test(s) || /\b\d+(\.\d+)?\s*(percent|%|million|billion|kilometres|kilometers|metres|meters|years|days)\b/i.test(s);
  }

  function scoreSentence(sentence, keywords, position) {
    var ws = words(sentence);
    var hits = 0;
    keywords.forEach(function (k) { if (ws.indexOf(k) !== -1) hits += 1; });
    var score = hits * 2;
    if (hasNumberOrDate(sentence)) score += 1.5;
    if (position < 3) score += 1;
    if (sentence.length >= 40 && sentence.length <= 240) score += 0.5;
    return score;
  }

  function wordOverlap(a, b) {
    var wa = {};
    var wb = {};
    words(a).forEach(function (w) { if (!STOPWORDS[w]) wa[w] = true; });
    words(b).forEach(function (w) { if (!STOPWORDS[w]) wb[w] = true; });
    var inter = 0, union = 0;
    Object.keys(wa).forEach(function (w) { if (wb[w]) inter += 1; union += 1; });
    Object.keys(wb).forEach(function (w) { if (!wa[w]) union += 1; });
    return union === 0 ? 0 : inter / union;
  }

  function passageText(p) { return p.text || ''; }

  /* Extractive summary: the highest-scoring sentences, returned in document order. */
  function extractiveSummary(passages, topic, maxSentences) {
    var keywords = keywordsOf(topic);
    var scored = [];
    passages.forEach(function (p, pi) {
      splitSentences(passageText(p)).forEach(function (s, si) {
        scored.push({ text: s, source: p.source, section: p.section, order: pi * 1000 + si, score: scoreSentence(s, keywords, si) });
      });
    });
    scored.sort(function (a, b) { return b.score - a.score; });
    var picked = [];
    var seenStart = {};
    scored.forEach(function (s) {
      if (picked.length >= maxSentences) return;
      var key = norm(s.text).slice(0, 40);
      if (seenStart[key]) return;
      seenStart[key] = true;
      picked.push(s);
    });
    picked.sort(function (a, b) { return a.order - b.order; });
    return picked;
  }

  function extractKeyFacts(passages, topic, maxFacts) {
    var keywords = keywordsOf(topic);
    var scored = [];
    passages.forEach(function (p, pi) {
      splitSentences(passageText(p)).forEach(function (s, si) {
        var ws = words(s);
        var hits = 0;
        keywords.forEach(function (k) { if (ws.indexOf(k) !== -1) hits += 1; });
        var definitional = /\b(is|are|was|were|refers to|defined as|known as|consists of)\b/i.test(s);
        if (hits === 0 && !definitional) return;
        scored.push({ text: s, source: p.source, section: p.section, order: pi * 1000 + si, score: scoreSentence(s, keywords, si) + (definitional ? 0.5 : 0) });
      });
    });
    scored.sort(function (a, b) { return b.score - a.score; });
    var picked = [];
    var seenStart = {};
    scored.forEach(function (s) {
      if (picked.length >= maxFacts) return;
      var key = norm(s.text).slice(0, 40);
      if (seenStart[key]) return;
      seenStart[key] = true;
      picked.push(s);
    });
    picked.sort(function (a, b) { return a.order - b.order; });
    return picked.map(function (f) { return { text: f.text, source: f.source, section: f.section }; });
  }

  function buildOutline(pages) {
    return (pages || []).map(function (p) {
      return { title: p.title, sections: (p.sections || []).slice(0, 12) };
    });
  }

  /* Pick one term to blank out of a sentence: a number/date first, then a
   * capitalized phrase, then the longest distinctive word. Never the topic. */
  function clozeTerm(sentence, topic) {
    var topicWords = {};
    keywordsOf(topic).forEach(function (w) { topicWords[w] = true; });
    var m = sentence.match(/\b\d{3,4}s?\b|\b\d+(\.\d+)?\s*(percent|%)\b/);
    if (m) return m[0];
    var phrases = sentence.match(/\b[A-Z][a-z]+(?:\s+[A-Z][a-z]+){1,2}\b/g) || [];
    for (var i = 0; i < phrases.length; i++) {
      var ph = phrases[i];
      if (!topicWords[norm(ph).split(' ')[0]] && ph.length > 4) return ph;
    }
    var best = null;
    words(sentence).forEach(function (w) {
      if (w.length >= 6 && !STOPWORDS[w] && !topicWords[w]) {
        if (!best || w.length > best.length) best = w;
      }
    });
    if (best) {
      var idx = sentence.toLowerCase().indexOf(best);
      return sentence.slice(idx, idx + best.length);
    }
    return null;
  }

  function blankTerm(sentence, term) {
    var idx = sentence.indexOf(term);
    if (idx === -1) {
      idx = sentence.toLowerCase().indexOf(term.toLowerCase());
      if (idx === -1) return null;
    }
    return sentence.slice(0, idx) + '_____' + sentence.slice(idx + term.length);
  }

  function makeFlashcards(facts, topic, n) {
    var cards = [];
    var usedAnswers = {};
    facts.forEach(function (f) {
      if (cards.length >= n) return;
      var term = clozeTerm(f.text, topic);
      if (!term) return;
      var key = norm(term);
      if (usedAnswers[key]) return;
      var question = blankTerm(f.text, term);
      if (!question) return;
      usedAnswers[key] = true;
      cards.push({ question: question, answer: term, source: f.source });
    });
    return cards;
  }

  function shuffle(arr, rng) {
    var a = arr.slice();
    var r = rng || Math.random;
    for (var i = a.length - 1; i > 0; i--) {
      var j = Math.floor(r() * (i + 1));
      var t = a[i]; a[i] = a[j]; a[j] = t;
    }
    return a;
  }

  function makeQuiz(facts, topic, n, rng) {
    var items = [];
    var allTerms = [];
    facts.forEach(function (f) {
      var term = clozeTerm(f.text, topic);
      if (term) allTerms.push(term);
    });
    facts.forEach(function (f) {
      if (items.length >= n) return;
      var term = clozeTerm(f.text, topic);
      if (!term) return;
      var question = blankTerm(f.text, term);
      if (!question) return;
      var distractors = [];
      var seen = {};
      seen[norm(term)] = true;
      shuffle(allTerms, rng).forEach(function (t) {
        if (distractors.length >= 3) return;
        if (!seen[norm(t)]) { seen[norm(t)] = true; distractors.push(t); }
      });
      if (distractors.length < 3) return;
      var options = shuffle([term].concat(distractors), rng);
      items.push({
        question: 'Fill in the blank: ' + question,
        options: options,
        correctIndex: options.indexOf(term),
        source: f.source
      });
    });
    return items;
  }

  /* The critic: every answer must be found in the fetched passages, every
   * fact must overlap a passage, and coverage minimums must hold. */
  function verifyPack(pack, passages) {
    var issues = [];
    var checks = [];
    var corpus = passages.map(function (p) { return norm(passageText(p)); });
    function grounded(text) {
      var n = norm(text);
      if (!n) return false;
      for (var i = 0; i < corpus.length; i++) {
        if (corpus[i].indexOf(n) !== -1) return true;
      }
      return false;
    }
    function overlaps(text) {
      for (var i = 0; i < passages.length; i++) {
        if (wordOverlap(text, passageText(passages[i])) >= 0.6) return true;
      }
      return false;
    }
    (pack.flashcards || []).forEach(function (c, i) {
      var ok = grounded(c.answer);
      checks.push({ name: 'flashcard ' + (i + 1) + ' answer is in the sources', passed: ok });
      if (!ok) issues.push('flashcard ' + (i + 1) + ' answer "' + c.answer + '" does not appear in any fetched passage');
    });
    (pack.quiz || []).forEach(function (q, i) {
      var correct = q.options[q.correctIndex];
      var ok = grounded(correct);
      checks.push({ name: 'quiz ' + (i + 1) + ' correct answer is in the sources', passed: ok });
      if (!ok) issues.push('quiz ' + (i + 1) + ' correct answer "' + correct + '" does not appear in any fetched passage');
    });
    (pack.keyFacts || []).forEach(function (f, i) {
      var ok = overlaps(f.text);
      checks.push({ name: 'key fact ' + (i + 1) + ' overlaps a fetched passage', passed: ok });
      if (!ok) issues.push('key fact ' + (i + 1) + ' is not supported by any fetched passage');
    });
    (pack.overview || []).forEach(function (s, i) {
      var ok = overlaps(s.text);
      checks.push({ name: 'overview sentence ' + (i + 1) + ' overlaps a fetched passage', passed: ok });
      if (!ok) issues.push('overview sentence ' + (i + 1) + ' is not supported by any fetched passage');
    });
    var sources = {};
    passages.forEach(function (p) { if (p.source && p.source.title) sources[p.source.title] = true; });
    var sourceCount = Object.keys(sources).length;
    checks.push({ name: 'at least 2 source pages were read', passed: sourceCount >= 2, detail: sourceCount + ' read' });
    if (sourceCount < 2) issues.push('only ' + sourceCount + ' source page(s) were read; need at least 2');
    checks.push({ name: 'at least 5 key facts', passed: (pack.keyFacts || []).length >= 5, detail: (pack.keyFacts || []).length + ' facts' });
    if ((pack.keyFacts || []).length < 5) issues.push('only ' + (pack.keyFacts || []).length + ' key facts; need at least 5');
    checks.push({ name: 'at least 3 flashcards', passed: (pack.flashcards || []).length >= 3, detail: (pack.flashcards || []).length + ' cards' });
    if ((pack.flashcards || []).length < 3) issues.push('only ' + (pack.flashcards || []).length + ' flashcards; need at least 3');
    checks.push({ name: 'at least 3 quiz questions', passed: (pack.quiz || []).length >= 3, detail: (pack.quiz || []).length + ' questions' });
    if ((pack.quiz || []).length < 3) issues.push('only ' + (pack.quiz || []).length + ' quiz questions; need at least 3');
    return { verdict: issues.length === 0 ? 'approve' : 'revise', issues: issues, checks: checks };
  }

  function formatCitations(sources) {
    return (sources || []).map(function (s, i) {
      return { n: i + 1, title: s.title, url: s.url, retrievedAt: s.retrievedAt || new Date().toISOString() };
    });
  }

  function packToMarkdown(pack, citations) {
    var lines = [];
    lines.push('# Study pack: ' + pack.topic);
    lines.push('');
    lines.push('Generated by StudyDesk (research_desk network). Every fact cites a source below.');
    lines.push('');
    lines.push('## Overview');
    lines.push('');
    (pack.overview || []).forEach(function (s) { lines.push(s.text + ' [' + (s.sourceN || '?') + ']'); });
    lines.push('');
    lines.push('## Key facts');
    lines.push('');
    (pack.keyFacts || []).forEach(function (f) { lines.push('- ' + f.text + ' [' + (f.sourceN || '?') + ']'); });
    lines.push('');
    lines.push('## Outline');
    lines.push('');
    (pack.outline || []).forEach(function (o) {
      lines.push('### ' + o.title);
      (o.sections || []).forEach(function (sec) { lines.push('- ' + sec); });
    });
    lines.push('');
    lines.push('## Flashcards');
    lines.push('');
    (pack.flashcards || []).forEach(function (c, i) {
      lines.push((i + 1) + '. Q: ' + c.question);
      lines.push('   A: ' + c.answer);
    });
    lines.push('');
    lines.push('## Quiz');
    lines.push('');
    (pack.quiz || []).forEach(function (q, i) {
      lines.push((i + 1) + '. ' + q.question);
      q.options.forEach(function (opt, j) { lines.push('   ' + String.fromCharCode(65 + j) + '. ' + opt); });
      lines.push('   Answer: ' + String.fromCharCode(65 + q.correctIndex));
    });
    lines.push('');
    lines.push('## Sources');
    lines.push('');
    (citations || []).forEach(function (c) { lines.push('[' + c.n + '] ' + c.title + ' — ' + c.url + ' (retrieved ' + c.retrievedAt + ')'); });
    lines.push('');
    return lines.join('\n');
  }

  function sourceNumberFor(source, citations) {
    for (var i = 0; i < citations.length; i++) {
      if (citations[i].title === source.title) return citations[i].n;
    }
    return null;
  }

  /* Optional BYOK polish: rewrite the overview with the visitor's own
   * OpenAI-compatible model. Facts are never added here — the prompt only
   * allows rewording the given sentences, and the critic re-checks the
   * result against the passages. Any failure falls back to extractive text. */
  async function polishOverview(sentences, passages, settings, fetchImpl) {
    var llm = (settings && settings.llm) || {};
    if (!llm.enabled || !llm.apiKey || !llm.baseUrl || !fetchImpl) return sentences;
    var passageText = passages.slice(0, 12).map(function (p) { return passageTextSafe(p); }).join('\n').slice(0, 6000);
    function passageTextSafe(p) { return (p.text || '').slice(0, 400); }
    var draft = sentences.map(function (s) { return s.text; }).join(' ');
    try {
      var res = await fetchImpl(String(llm.baseUrl).replace(/\/$/, '') + '/chat/completions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + llm.apiKey },
        body: JSON.stringify({
          model: llm.model || 'gpt-4o-mini',
          temperature: 0.2,
          messages: [
            { role: 'system', content: 'Rewrite the draft overview in clear plain English, in 3-5 sentences. Use ONLY facts from the passages below. Do not add any fact, date, number or name that is not in the passages. Keep the meaning of every sentence.' },
            { role: 'user', content: 'Passages:\n' + passageText + '\n\nDraft overview:\n' + draft }
          ]
        })
      });
      if (!res.ok) return sentences;
      var data = await res.json();
      var text = data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
      if (!text) return sentences;
      var polished = splitSentences(text).map(function (s) {
        return { text: s, source: sentences[0] ? sentences[0].source : null, section: null, polished: true };
      });
      return polished.length > 0 ? polished : sentences;
    } catch (e) {
      return sentences;
    }
  }

  /* ---------------- Agent implementations ---------------- */

  async function scout(args, ctx) {
    ctx.trace('action', 'Searching Wikipedia for "' + args.topic + '"');
    var res = await ctx.callAction('wikipedia_search', { query: args.topic, limit: 8 });
    if (res.status !== 'succeeded') {
      return { status: 'failed', reason: 'Wikipedia search failed: ' + (res.reason || 'unknown error') };
    }
    var results = res.results || [];
    if (results.length === 0) {
      return { status: 'succeeded', pages: [], note: 'no pages found' };
    }
    var topicNorm = norm(args.topic);
    var scored = results.map(function (r) {
      var score = 0;
      if (norm(r.title) === topicNorm) score += 10;
      else if (norm(r.title).indexOf(topicNorm) !== -1) score += 5;
      var snip = words(r.snippet || '');
      keywordsOf(args.topic).forEach(function (k) { if (snip.indexOf(k) !== -1) score += 1; });
      return { title: r.title, pageid: r.pageid, snippet: r.snippet, score: score };
    });
    scored.sort(function (a, b) { return b.score - a.score; });
    var pages = scored.slice(0, 5).map(function (p) {
      return { title: p.title, pageid: p.pageid, reason: p.score >= 10 ? 'exact title match' : 'relevant match' };
    });
    ctx.trace('result', 'Scout picked ' + pages.length + ' page(s): ' + pages.map(function (p) { return p.title; }).join(', '));
    return { status: 'succeeded', pages: pages };
  }

  async function reader(args, ctx) {
    var passages = [];
    var sources = [];
    var pages = [];
    for (var i = 0; i < (args.titles || []).length; i++) {
      var title = args.titles[i];
      ctx.trace('action', 'Reading "' + title + '"');
      var res = await ctx.callAction('wikipedia_read', { title: title });
      if (res.status !== 'succeeded') {
        ctx.trace('error', 'Could not read "' + title + '": ' + (res.reason || 'unknown error'));
        continue;
      }
      var source = { title: res.title, url: res.url, retrievedAt: new Date().toISOString() };
      sources.push(source);
      pages.push({ title: res.title, sections: res.sections || [] });
      splitSentences(res.extract || '').forEach(function (s) {
        passages.push({ text: s, section: null, source: source });
      });
    }
    if (passages.length === 0) {
      return { status: 'failed', reason: 'no passages could be read from the chosen pages' };
    }
    ctx.trace('result', 'Reader collected ' + passages.length + ' passages from ' + sources.length + ' page(s)');
    return { status: 'succeeded', passages: passages, sources: sources, pages: pages };
  }

  async function synthesizer(args, ctx) {
    var passages = args.passages || [];
    var topic = args.topic || '';
    ctx.trace('action', 'Building the study pack from ' + passages.length + ' passages');
    var overview = extractiveSummary(passages, topic, 5);
    var polished = await polishOverview(overview, passages, ctx.settings, ctx.fetchImpl);
    if (polished !== overview) ctx.trace('result', 'Overview wording polished with the visitor\u2019s own model key');
    var keyFacts = extractKeyFacts(passages, topic, 8);
    var flashcards = makeFlashcards(keyFacts, topic, 6);
    var quiz = makeQuiz(keyFacts, topic, 4);
    var pack = {
      topic: topic,
      overview: polished,
      keyFacts: keyFacts,
      outline: buildOutline(args.pages || []),
      flashcards: flashcards,
      quiz: quiz
    };
    return { status: 'succeeded', pack: pack };
  }

  async function critic(args, ctx) {
    var result = verifyPack(args.pack || {}, args.passages || []);
    ctx.trace('verdict', 'Critic: ' + result.verdict + ' (' + result.issues.length + ' issue(s))');
    return { status: 'succeeded', verdict: result.verdict, issues: result.issues, checks: result.checks };
  }

  async function librarian(args, ctx) {
    var citations = formatCitations(args.sources || []);
    var pack = args.pack || {};
    function withNumbers(items) {
      return (items || []).map(function (it) {
        var n = it.source ? sourceNumberFor(it.source, citations) : null;
        var copy = {};
        Object.keys(it).forEach(function (k) { copy[k] = it[k]; });
        copy.sourceN = n;
        return copy;
      });
    }
    var finalPack = {
      topic: pack.topic,
      overview: withNumbers(pack.overview),
      keyFacts: withNumbers(pack.keyFacts),
      outline: pack.outline || [],
      flashcards: withNumbers(pack.flashcards),
      quiz: withNumbers(pack.quiz)
    };
    var markdown = packToMarkdown(finalPack, citations);
    return { status: 'succeeded', pack: finalPack, citations: citations, markdown: markdown };
  }

  async function desk_coordinator(args, ctx) {
    var topic = (args.topic || '').trim();
    var depth = args.depth || 'standard';
    var pageCount = depth === 'quick' ? 3 : depth === 'deep' ? 5 : 4;
    ctx.trace('plan', 'Plan: scout \u2192 reader \u2192 synthesizer \u2192 critic \u2192 librarian (max 2 critic rounds)');
    var found = await ctx.delegate('scout', { topic: topic });
    if (found.status !== 'succeeded') {
      return { status: 'failed', reason: found.reason || 'scout failed' };
    }
    if (!found.pages || found.pages.length === 0) {
      return { status: 'no_results', reason: 'Wikipedia returned no pages for "' + topic + '"', topic: topic };
    }
    var firstBatch = found.pages.slice(0, pageCount);
    var read = await ctx.delegate('reader', { titles: firstBatch.map(function (p) { return p.title; }) });
    if (read.status !== 'succeeded') {
      return { status: 'failed', reason: read.reason || 'reader failed' };
    }
    var allPassages = read.passages.slice();
    var allSources = read.sources.slice();
    var allPages = read.pages.slice();
    var built = await ctx.delegate('synthesizer', { topic: topic, passages: allPassages, pages: allPages });
    if (built.status !== 'succeeded') {
      return { status: 'failed', reason: built.reason || 'synthesizer failed' };
    }
    var verdict = await ctx.delegate('critic', { pack: built.pack, passages: allPassages });
    var rounds = 1;
    ctx.blackboard.rounds = rounds;
    while (verdict.status === 'succeeded' && verdict.verdict === 'revise' && rounds < 2) {
      rounds += 1;
      ctx.blackboard.rounds = rounds;
      ctx.trace('plan', 'Critic asked for a revision (round ' + rounds + '): reading more pages');
      var extra = found.pages.slice(pageCount);
      if (extra.length > 0) {
        var more = await ctx.delegate('reader', { titles: extra.map(function (p) { return p.title; }) });
        if (more.status === 'succeeded') {
          allPassages = allPassages.concat(more.passages);
          allSources = allSources.concat(more.sources);
          allPages = allPages.concat(more.pages);
        }
      }
      built = await ctx.delegate('synthesizer', { topic: topic, passages: allPassages, pages: allPages });
      if (built.status !== 'succeeded') {
        return { status: 'failed', reason: built.reason || 'synthesizer failed on round ' + rounds };
      }
      verdict = await ctx.delegate('critic', { pack: built.pack, passages: allPassages });
    }
    if (verdict.status !== 'succeeded') {
      return { status: 'failed', reason: verdict.reason || 'critic failed' };
    }
    var finalPack = await ctx.delegate('librarian', { pack: built.pack, sources: allSources });
    if (finalPack.status !== 'succeeded') {
      return { status: 'failed', reason: finalPack.reason || 'librarian failed' };
    }
    return {
      status: 'done',
      topic: topic,
      pack: finalPack.pack,
      citations: finalPack.citations,
      markdown: finalPack.markdown,
      rounds: rounds,
      criticVerdict: verdict.verdict,
      criticIssues: verdict.issues || [],
      criticChecks: verdict.checks || [],
      sources: allSources
    };
  }

  var AGENTS = {
    desk_coordinator: desk_coordinator,
    scout: scout,
    reader: reader,
    synthesizer: synthesizer,
    critic: critic,
    librarian: librarian
  };

  var api = {
    AGENTS: AGENTS,
    helpers: {
      words: words, keywordsOf: keywordsOf, norm: norm, splitSentences: splitSentences,
      scoreSentence: scoreSentence, wordOverlap: wordOverlap,
      extractiveSummary: extractiveSummary, extractKeyFacts: extractKeyFacts,
      buildOutline: buildOutline, clozeTerm: clozeTerm, blankTerm: blankTerm,
      makeFlashcards: makeFlashcards, makeQuiz: makeQuiz,
      verifyPack: verifyPack, formatCitations: formatCitations, packToMarkdown: packToMarkdown
    }
  };
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    globalThis.StudyDeskAgents = api;
  }
})();
