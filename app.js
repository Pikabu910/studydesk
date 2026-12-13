/* StudyDesk page controller.
 *
 * Loads agent-manifest.json + research_desk.network.json, validates them
 * with the runtime, runs the network on the visitor's topic, and renders
 * the live agent trace and the finished study pack. No key is needed:
 * the default run is deterministic. The visitor may add their own
 * OpenAI-compatible key in settings; it is stored only in their browser
 * (localStorage) and sent only to the provider they choose.
 */
(function () {
  'use strict';

  var SETTINGS_KEY = 'studydesk.settings.v1';
  var LIBRARY_KEY = 'studydesk.library.v1';

  var PEERS = [
    { name: 'Deadline Desk', url: 'https://deadline-desk-agent.pages.dev/', manifest: 'https://deadline-desk-agent.pages.dev/agent-manifest.json' },
    { name: 'Agent Atlas', url: 'https://agent-atlas-phi.vercel.app/', manifest: 'https://agent-atlas-phi.vercel.app/agent-manifest.json' },
    { name: 'Recalled?', url: 'https://chen931222.github.io/recalled/', manifest: 'https://chen931222.github.io/recalled/agent-manifest.json' }
  ];

  var AGENT_COLORS = {
    desk_coordinator: 'agent-blue',
    scout: 'agent-teal',
    reader: 'agent-amber',
    synthesizer: 'agent-violet',
    critic: 'agent-red',
    librarian: 'agent-green',
    runtime: 'agent-grey',
    visitor: 'agent-grey'
  };

  var manifest = null;
  var network = null;
  var runtime = null;
  var currentResult = null;
  var pendingWrite = null;

  function $(id) { return document.getElementById(id); }

  function esc(s) {
    return String(s === undefined || s === null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function showError(msg) {
    var el = $('error-banner');
    el.textContent = msg;
    el.hidden = false;
  }

  function clearError() { $('error-banner').hidden = true; $('error-banner').textContent = ''; }

  function setStatus(msg) { $('status-line').textContent = msg; }

  function loadSettings() {
    try {
      var s = JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}');
      return {
        llm: {
          enabled: !!s.llm_enabled,
          baseUrl: s.llm_base_url || 'https://api.openai.com/v1',
          model: s.llm_model || 'gpt-4o-mini',
          apiKey: s.llm_api_key || ''
        }
      };
    } catch (e) { return { llm: { enabled: false, baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini', apiKey: '' } }; }
  }

  function saveSettings() {
    var s = {
      llm_enabled: $('llm-enabled').checked,
      llm_base_url: $('llm-base-url').value.trim(),
      llm_model: $('llm-model').value.trim(),
      llm_api_key: $('llm-key').value
    };
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(s));
    return loadSettings();
  }

  function fillSettingsForm() {
    var s = loadSettings().llm;
    $('llm-enabled').checked = s.enabled;
    $('llm-base-url').value = s.baseUrl;
    $('llm-model').value = s.model;
    $('llm-key').value = s.apiKey;
  }

  function traceEvent(ev) {
    var li = document.createElement('li');
    li.className = 'trace-item ' + (AGENT_COLORS[ev.agent] || 'agent-grey');
    var secs = (ev.at / 1000).toFixed(1);
    li.innerHTML = '<span class="trace-time">' + esc(secs) + 's</span>' +
      '<span class="trace-agent">' + esc(ev.agent) + '</span>' +
      '<span class="trace-kind">' + esc(ev.kind) + '</span>' +
      '<span class="trace-msg">' + esc(ev.message || '') + '</span>';
    $('trace-list').appendChild(li);
    li.scrollIntoView({ block: 'nearest' });
  }

  function renderNetwork() {
    var wrap = $('network-diagram');
    var html = '';
    (network.tools || []).forEach(function (agent) {
      var tools = (agent.tools || []).map(function (t) {
        return '<span class="chip">' + esc(t) + '</span>';
      }).join(' ') || '<span class="chip chip-none">no downstream calls</span>';
      html += '<article class="agent-card ' + (AGENT_COLORS[agent.name] || '') + '">' +
        '<h3>' + esc(agent.name) + '</h3>' +
        '<p>' + esc(agent.function.description) + '</p>' +
        '<p class="agent-calls"><strong>Calls:</strong> ' + tools + '</p>' +
        '</article>';
    });
    wrap.innerHTML = html;
    $('network-links').innerHTML =
      '<a href="./research_desk.network.json">research_desk.network.json</a> · ' +
      '<a href="./agent-manifest.json">agent-manifest.json</a> · ' +
      '<a href="./links.json">links.json</a>';
  }

  function renderSources(citations) {
    return (citations || []).map(function (c) {
      return '<li><a href="' + esc(c.url) + '" target="_blank" rel="noopener">[' + c.n + '] ' + esc(c.title) + '</a> <span class="muted">retrieved ' + esc(c.retrievedAt) + '</span></li>';
    }).join('');
  }

  function renderPack(result) {
    var pack = result.pack;
    $('pack-topic').textContent = pack.topic;
    $('pack-meta').innerHTML =
      'Critic: <strong>' + esc(result.criticVerdict || '?') + '</strong> · ' +
      esc(String(result.rounds || 1)) + ' round(s) · ' +
      esc(String(result.steps || '?')) + ' steps · ' +
      esc(String((result.citations || []).length)) + ' source(s)';
    $('pack-overview').innerHTML = (pack.overview || []).map(function (s) {
      return '<p>' + esc(s.text) + ' <sup>[' + esc(String(s.sourceN === null || s.sourceN === undefined ? '?' : s.sourceN)) + ']</sup></p>';
    }).join('');
    $('pack-facts').innerHTML = (pack.keyFacts || []).map(function (f) {
      return '<li>' + esc(f.text) + ' <sup>[' + esc(String(f.sourceN === null || f.sourceN === undefined ? '?' : f.sourceN)) + ']</sup></li>';
    }).join('');
    $('pack-outline').innerHTML = (pack.outline || []).map(function (o) {
      var secs = (o.sections || []).map(function (s) { return '<li>' + esc(s) + '</li>'; }).join('');
      return '<li><strong>' + esc(o.title) + '</strong><ul>' + secs + '</ul></li>';
    }).join('');
    $('pack-flashcards').innerHTML = (pack.flashcards || []).map(function (c, i) {
      return '<div class="flashcard" tabindex="0" role="button" aria-label="Flashcard ' + (i + 1) + ', click to reveal the answer">' +
        '<div class="flash-q">' + esc(c.question) + '</div>' +
        '<div class="flash-a" hidden>Answer: <strong>' + esc(c.answer) + '</strong> <sup>[' + esc(String(c.sourceN === null || c.sourceN === undefined ? '?' : c.sourceN)) + ']</sup></div>' +
        '<div class="flash-hint">click to reveal</div></div>';
    }).join('');
    Array.prototype.forEach.call(document.querySelectorAll('.flashcard'), function (card) {
      function toggle() {
        var a = card.querySelector('.flash-a');
        a.hidden = !a.hidden;
        card.querySelector('.flash-hint').textContent = a.hidden ? 'click to reveal' : 'click to hide';
      }
      card.addEventListener('click', toggle);
      card.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); } });
    });
    $('pack-quiz').innerHTML = (pack.quiz || []).map(function (q, qi) {
      var opts = q.options.map(function (opt, oi) {
        return '<label class="quiz-opt"><input type="radio" name="quiz-' + qi + '" value="' + oi + '"> ' + esc(opt) + '</label>';
      }).join('');
      return '<div class="quiz-q" data-correct="' + q.correctIndex + '"><p><strong>Q' + (qi + 1) + '.</strong> ' + esc(q.question) + '</p>' + opts + '<p class="quiz-feedback" hidden></p></div>';
    }).join('') + '<p><button id="quiz-check" type="button">Check answers</button> <span id="quiz-score" class="muted"></span></p>';
    $('quiz-check').addEventListener('click', checkQuiz);
    $('pack-sources').innerHTML = renderSources(result.citations);
    $('pack-section').hidden = false;
    $('pack-section').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function checkQuiz() {
    var score = 0;
    var total = 0;
    Array.prototype.forEach.call(document.querySelectorAll('.quiz-q'), function (qEl) {
      total += 1;
      var correct = parseInt(qEl.getAttribute('data-correct'), 10);
      var picked = qEl.querySelector('input[type="radio"]:checked');
      var fb = qEl.querySelector('.quiz-feedback');
      fb.hidden = false;
      if (picked && parseInt(picked.value, 10) === correct) {
        score += 1;
        fb.textContent = 'Correct.';
        fb.className = 'quiz-feedback ok';
      } else {
        fb.textContent = 'Not quite — the correct answer is option ' + String.fromCharCode(65 + correct) + '.';
        fb.className = 'quiz-feedback no';
      }
    });
    $('quiz-score').textContent = 'Score: ' + score + ' / ' + total;
  }

  function openConfirm(actionName, args, summary) {
    pendingWrite = { action: actionName, args: args };
    $('confirm-title').textContent = 'Confirm: ' + actionName;
    $('confirm-body').textContent = summary;
    var dlg = $('confirm-dialog');
    if (typeof dlg.showModal === 'function') dlg.showModal();
    else pendingWrite = null;
  }

  async function runWrite(actionName, args, summary) {
    var first = await runtime.callAction(actionName, args, {});
    if (first.status === 'needs_confirmation') {
      openConfirm(actionName, args, summary);
      return;
    }
    handleWriteResult(actionName, first);
  }

  async function handleWriteResult(actionName, res) {
    if (res.status === 'succeeded') {
      setStatus(actionName + ': done' + (res.filename ? ' — ' + res.filename : '') + '.');
      if (actionName === 'save_to_library') renderLibrary();
    } else if (res.status === 'unknown') {
      showError(actionName + ': outcome unknown — ' + (res.reason || 'it may or may not have happened. Please check.'));
    } else {
      showError(actionName + ' failed: ' + (res.reason || 'unknown error'));
    }
  }

  async function runStudy() {
    clearError();
    var topic = $('topic-input').value.trim();
    if (!topic) { showError('Type a topic first — for example "Photosynthesis".'); return; }
    var depth = $('depth-select').value;
    $('run-btn').disabled = true;
    $('pack-section').hidden = true;
    $('trace-list').innerHTML = '';
    $('trace-section').hidden = false;
    setStatus('Running the agent network…');
    runtime = new StudyDeskRuntime({
      network: network,
      agents: StudyDeskAgents.AGENTS,
      actions: StudyDeskActions.SITE_ACTIONS,
      fetchImpl: fetch.bind(window),
      settings: loadSettings()
    });
    var result = await runtime.run({ topic: topic, depth: depth }, traceEvent);
    currentResult = result;
    $('run-btn').disabled = false;
    if (result.status === 'done') {
      setStatus('Done in ' + (result.elapsedMs / 1000).toFixed(1) + 's · ' + result.steps + ' steps · critic: ' + result.criticVerdict + '.');
      renderPack(result);
    } else if (result.status === 'no_results') {
      setStatus('No pages found for "' + topic + '".');
      showError('Wikipedia returned no pages for "' + topic + '". Try a different spelling or a broader topic.');
    } else {
      setStatus('Run failed.');
      showError('Run failed: ' + (result.reason || 'unknown error'));
    }
  }

  function slugify(s) {
    return String(s || 'study-pack').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'study-pack';
  }

  function renderLibrary() {
    var list = [];
    try { list = JSON.parse(localStorage.getItem(LIBRARY_KEY) || '[]'); } catch (e) { list = []; }
    var wrap = $('library-list');
    if (list.length === 0) {
      wrap.innerHTML = '<p class="muted">No saved packs yet. Run a topic, then save the pack.</p>';
      return;
    }
    wrap.innerHTML = list.map(function (entry, i) {
      var p = entry.pack || {};
      return '<div class="library-item"><strong>' + esc(p.topic || 'Untitled') + '</strong> ' +
        '<span class="muted">' + esc(entry.savedAt || '') + '</span> ' +
        '<button type="button" data-lib-load="' + i + '">Open</button> ' +
        '<button type="button" data-lib-del="' + i + '">Delete</button></div>';
    }).join('');
    Array.prototype.forEach.call(wrap.querySelectorAll('[data-lib-load]'), function (btn) {
      btn.addEventListener('click', function () {
        var entry = list[parseInt(btn.getAttribute('data-lib-load'), 10)];
        if (!entry || !entry.pack) return;
        var rec = entry.pack;
        currentResult = {
          status: 'done', topic: rec.topic, pack: rec.pack,
          citations: rec.citations || [], markdown: rec.markdown || '',
          rounds: rec.rounds || 1, criticVerdict: rec.criticVerdict || '?', steps: '?'
        };
        renderPack(currentResult);
      });
    });
    Array.prototype.forEach.call(wrap.querySelectorAll('[data-lib-del]'), function (btn) {
      btn.addEventListener('click', function () {
        var idx = parseInt(btn.getAttribute('data-lib-del'), 10);
        list.splice(idx, 1);
        localStorage.setItem(LIBRARY_KEY, JSON.stringify(list));
        renderLibrary();
      });
    });
  }

  async function renderPeers() {
    var wrap = $('peer-list');
    wrap.innerHTML = PEERS.map(function (p) {
      return '<article class="peer-card" data-peer="' + esc(p.name) + '"><h3>' + esc(p.name) + '</h3><p class="muted">Checking…</p></article>';
    }).join('');
    for (var i = 0; i < PEERS.length; i++) {
      (function (peer) {
        var card = wrap.querySelector('[data-peer="' + peer.name + '"]');
        if (!card) return;
        runtime.callAction('peer_status', { manifest_url: peer.manifest }).then(function (res) {
          if (res.status === 'succeeded') {
            card.innerHTML = '<h3>' + esc(peer.name) + '</h3>' +
              '<p><span class="dot-ok">●</span> reachable — ' + esc(res.description || res.brand || 'agentic website') + '</p>' +
              '<p class="muted">Network: ' + esc(res.network || '?') + ' · front agent: ' + esc(res.front_man || '?') + '</p>' +
              '<p><a href="' + esc(peer.url) + '" target="_blank" rel="noopener">Open ' + esc(peer.name) + ' ↗</a></p>';
          } else {
            card.innerHTML = '<h3>' + esc(peer.name) + '</h3>' +
              '<p><span class="dot-bad">●</span> unreachable right now — ' + esc(res.reason || 'manifest could not be read') + '</p>' +
              '<p><a href="' + esc(peer.url) + '" target="_blank" rel="noopener">Open ' + esc(peer.name) + ' ↗</a></p>';
          }
        });
      })(PEERS[i]);
    }
  }

  async function boot() {
    fillSettingsForm();
    var netRes, manRes;
    try {
      manRes = await fetch('./agent-manifest.json');
      netRes = await fetch('./research_desk.network.json');
    } catch (e) {
      showError('Could not load the agent files. Serve this folder over HTTP (for example: python3 -m http.server 8000) and open http://127.0.0.1:8000/ — opening index.html straight from disk blocks the network files in most browsers.');
      return;
    }
    if (!manRes.ok || !netRes.ok) {
      showError('Agent files did not load (manifest ' + manRes.status + ', network ' + netRes.status + ').');
      return;
    }
    manifest = await manRes.json();
    network = await netRes.json();
    var check = StudyDeskValidate.validateNetwork(network, StudyDeskActions.SITE_ACTIONS.map(function (a) { return a.name; }));
    if (!check.ok) {
      showError('Network failed validation: ' + check.errors.join('; '));
      return;
    }
    var frontMan = network.metadata.front_man;
    if (!manifest.networks || !manifest.networks[0] || manifest.networks[0].front_man !== frontMan) {
      showError('agent-manifest.json does not point at the network front agent.');
      return;
    }
    renderNetwork();
    runtime = new StudyDeskRuntime({
      network: network,
      agents: StudyDeskAgents.AGENTS,
      actions: StudyDeskActions.SITE_ACTIONS,
      fetchImpl: fetch.bind(window),
      settings: loadSettings()
    });
    renderPeers();
    renderLibrary();

    $('run-btn').addEventListener('click', runStudy);
    $('topic-input').addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); runStudy(); } });
    Array.prototype.forEach.call(document.querySelectorAll('[data-sample]'), function (btn) {
      btn.addEventListener('click', function () {
        $('topic-input').value = btn.getAttribute('data-sample');
        runStudy();
      });
    });
    $('download-btn').addEventListener('click', function () {
      if (!currentResult || !currentResult.markdown) return;
      runWrite('download_pack',
        { filename: 'study-pack-' + slugify(currentResult.topic) + '.md', markdown: currentResult.markdown },
        'Download "study-pack-' + slugify(currentResult.topic) + '.md" (' + currentResult.markdown.length + ' bytes) to your device?');
    });
    $('save-btn').addEventListener('click', function () {
      if (!currentResult) return;
      runWrite('save_to_library',
        { pack: { topic: currentResult.topic, pack: currentResult.pack, citations: currentResult.citations, markdown: currentResult.markdown, rounds: currentResult.rounds, criticVerdict: currentResult.criticVerdict } },
        'Save the study pack for "' + currentResult.topic + '" to this browser\u2019s library? It stays on this device.');
    });
    $('confirm-ok').addEventListener('click', async function () {
      var dlg = $('confirm-dialog');
      if (typeof dlg.close === 'function') dlg.close();
      if (!pendingWrite) return;
      var w = pendingWrite;
      pendingWrite = null;
      var res = await runtime.callAction(w.action, w.args, { confirmed: true });
      handleWriteResult(w.action, res);
    });
    $('confirm-cancel').addEventListener('click', function () {
      pendingWrite = null;
      var dlg = $('confirm-dialog');
      if (typeof dlg.close === 'function') dlg.close();
      setStatus('Write cancelled — nothing changed.');
    });
    $('llm-save-btn').addEventListener('click', function () {
      saveSettings();
      if (runtime) runtime.settings = loadSettings();
      $('llm-test-result').textContent = 'Settings saved in this browser.';
    });
    $('llm-test-btn').addEventListener('click', async function () {
      var s = loadSettings().llm;
      var out = $('llm-test-result');
      if (!s.apiKey) { out.textContent = 'No API key set. The desk works without one; the key only enables wording polish.'; return; }
      out.textContent = 'Testing…';
      try {
        var res = await fetch(String(s.baseUrl).replace(/\/$/, '') + '/models', {
          headers: { 'Authorization': 'Bearer ' + s.apiKey }
        });
        out.textContent = res.ok ? 'Connection OK — provider answered.' : 'Provider answered HTTP ' + res.status + '. Check the base URL and key.';
      } catch (e) {
        out.textContent = 'Could not reach the provider: ' + (e && e.message ? e.message : e);
      }
    });
    setStatus('Ready. Type a topic and press "Research it".');
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
