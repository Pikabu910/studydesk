/* StudyDesk Node tests.
 * Run: node tests/test-node.mjs
 * Covers: JSON validity, manifest<->network consistency, runtime validation,
 * argument validation, extractive helpers, critic approve/revise, a full
 * pipeline run with mocked Wikipedia responses, and static cross-checks.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const json = (p) => JSON.parse(read(p));

const { validateNetwork, validateArgs, StudyDeskRuntime } = require('../runtime/runtime.js');
const { AGENTS, helpers } = require('../runtime/agents.js');
const { SITE_ACTIONS, getAction } = require('../runtime/site-actions.js');

const network = json('research_desk.network.json');
const manifest = json('agent-manifest.json');
const links = json('links.json');

/* ---------- Wikipedia fixtures (mocked fetch) ---------- */

const SEARCH_FIXTURE = [
  { title: 'Photosynthesis', pageid: 1, snippet: 'Photosynthesis is a system of biological processes by which phototrophs convert light energy into chemical energy.' },
  { title: 'Chlorophyll', pageid: 2, snippet: 'Chlorophyll is the green pigment that captures light for photosynthesis in plants and algae.' },
  { title: 'Light-dependent reaction', pageid: 3, snippet: 'The light-dependent reactions are the first stage of photosynthesis and take place in thylakoid membranes.' },
  { title: 'Calvin cycle', pageid: 4, snippet: 'The Calvin cycle is a series of biochemical reactions that take place in the stroma of chloroplasts during photosynthesis.' },
  { title: 'Cellular respiration', pageid: 5, snippet: 'Cellular respiration releases energy from glucose and is in many ways the reverse of photosynthesis.' }
];

const EXTRACT_FIXTURE = {
  'Photosynthesis':
    'Photosynthesis is a system of biological processes by which phototrophs convert light energy into chemical energy. ' +
    'The process was discovered by Jan Ingenhousz in 1779. ' +
    'Photosynthesis takes place in chloroplasts, which contain the pigment chlorophyll. ' +
    'The overall equation is 6CO2 + 6H2O + light energy produces C6H12O6 + 6O2. ' +
    'Oxygen is released as a byproduct of splitting water molecules. ' +
    '== History == Joseph Priestley discovered in 1774 that plants restore air. ' +
    'Jan Ingenhousz showed in 1779 that sunlight is required for the process. ' +
    '== Process == Light-dependent reactions occur in the thylakoid membranes of chloroplasts. ' +
    'The Calvin cycle fixes carbon dioxide into sugar in the stroma.',
  'Chlorophyll':
    'Chlorophyll is any of several related green pigments found in cyanobacteria and in the chloroplasts of algae and plants. ' +
    'The name comes from the Greek words chloros, meaning green, and phyllon, meaning leaf. ' +
    'Chlorophyll absorbs light most strongly in the blue and red parts of the electromagnetic spectrum. ' +
    'Chlorophyll a was first isolated by Joseph Bienaimé Caventou and Pierre Joseph Pelletier in 1817. ' +
    'There are several types of chlorophyll, including chlorophyll a, chlorophyll b, chlorophyll c and chlorophyll d. ' +
    '== Function == Chlorophyll allows plants to absorb energy from light. ' +
    'The absorbed energy drives the synthesis of carbohydrates from carbon dioxide and water.',
  'Light-dependent reaction':
    'The light-dependent reactions are the first stage of photosynthesis. ' +
    'They take place in the thylakoid membranes inside chloroplasts. ' +
    'During these reactions, water is split into oxygen, protons and electrons. ' +
    'The reactions produce ATP and NADPH, which power the Calvin cycle. ' +
    'Photosystem II was characterized in detail during the 1980s. ' +
    '== Discovery == The Z-scheme was proposed by Robert Hill and Fay Bendall in 1960.'
};

function mockFetch(url) {
  const ok = (data) => ({ ok: true, json: async () => data });
  if (url.includes('list=search')) return Promise.resolve(ok({ query: { search: SEARCH_FIXTURE } }));
  if (url.includes('prop=extracts')) {
    const title = decodeURIComponent(new URL(url).searchParams.get('titles'));
    const extract = EXTRACT_FIXTURE[title];
    if (!extract) return Promise.resolve(ok({ query: { pages: { '-1': { missing: '' } } } }));
    return Promise.resolve(ok({
      query: { pages: { 1: { title, canonicalurl: 'https://en.wikipedia.org/wiki/' + encodeURIComponent(title), extract } } }
    }));
  }
  return Promise.reject(new Error('unexpected URL in mock fetch: ' + url));
}

function fixturePassages() {
  const passages = [];
  Object.keys(EXTRACT_FIXTURE).forEach((title) => {
    helpers.splitSentences(EXTRACT_FIXTURE[title]).forEach((s) => {
      passages.push({ text: s, section: null, source: { title, url: 'https://en.wikipedia.org/wiki/' + title } });
    });
  });
  return passages;
}

/* ---------- JSON + manifest consistency ---------- */

test('network, manifest and links JSON files are valid', () => {
  assert.equal(typeof network, 'object');
  assert.equal(typeof manifest, 'object');
  assert.equal(typeof links, 'object');
  assert.equal(links.version, 1);
});

test('manifest points at the network front agent', () => {
  assert.equal(manifest.networks.length, 1);
  assert.equal(manifest.networks[0].name, 'research_desk');
  assert.equal(manifest.networks[0].front_man, network.metadata.front_man);
  assert.equal(manifest.networks[0].front_man, 'desk_coordinator');
  assert.equal(manifest.networks[0].hocon, './research_desk.network.json');
  assert.ok(fs.existsSync(path.join(ROOT, 'research_desk.network.json')));
  assert.equal(manifest.peer_policy.mode, 'closed');
  assert.deepEqual(manifest.allowed_peers, []);
});

test('every manifest agentTool exists as a site action', () => {
  manifest.actions.agentTools.forEach((name) => {
    assert.ok(getAction(name), 'missing site action: ' + name);
  });
  assert.equal(SITE_ACTIONS.length, manifest.actions.agentTools.length);
});

test('every network agent has an implementation', () => {
  network.tools.forEach((agent) => {
    assert.equal(typeof AGENTS[agent.name], 'function', 'missing implementation: ' + agent.name);
  });
});

/* ---------- runtime validation ---------- */

test('validateNetwork accepts the real network', () => {
  const actionNames = SITE_ACTIONS.map((a) => a.name);
  const res = validateNetwork(network, actionNames);
  assert.deepEqual(res.errors, []);
  assert.equal(res.ok, true);
});

test('validateNetwork rejects dangling tool references', () => {
  const bad = JSON.parse(JSON.stringify(network));
  bad.tools[0].tools.push('no_such_agent');
  const res = validateNetwork(bad, SITE_ACTIONS.map((a) => a.name));
  assert.equal(res.ok, false);
  assert.ok(res.errors.some((e) => e.includes('no_such_agent')));
});

test('validateNetwork rejects duplicate agent names and a bad front agent', () => {
  const dup = JSON.parse(JSON.stringify(network));
  dup.tools.push(JSON.parse(JSON.stringify(dup.tools[0])));
  assert.equal(validateNetwork(dup).ok, false);
  const badFront = JSON.parse(JSON.stringify(network));
  badFront.metadata.front_man = 'ghost';
  assert.equal(validateNetwork(badFront).ok, false);
});

test('validateArgs checks required fields, types and enums', () => {
  const schema = {
    type: 'object',
    properties: {
      topic: { type: 'string' },
      depth: { type: 'string', enum: ['quick', 'standard', 'deep'] },
      limit: { type: 'integer' }
    },
    required: ['topic']
  };
  assert.equal(validateArgs(schema, { topic: 'x' }).ok, true);
  assert.equal(validateArgs(schema, {}).ok, false);
  assert.equal(validateArgs(schema, { topic: 5 }).ok, false);
  assert.equal(validateArgs(schema, { topic: 'x', depth: 'huge' }).ok, false);
  assert.equal(validateArgs(schema, { topic: 'x', limit: 1.5 }).ok, false);
});

/* ---------- extractive helpers + critic ---------- */

test('extractive summary picks topic-relevant sentences', () => {
  const passages = fixturePassages();
  const summary = helpers.extractiveSummary(passages, 'Photosynthesis', 3);
  assert.equal(summary.length, 3);
  assert.ok(summary.some((s) => s.text.toLowerCase().includes('photosynthesis')));
});

test('flashcards and quiz are grounded in the passages', () => {
  const passages = fixturePassages();
  const facts = helpers.extractKeyFacts(passages, 'Photosynthesis', 8);
  assert.ok(facts.length >= 5, 'expected >= 5 facts, got ' + facts.length);
  const cards = helpers.makeFlashcards(facts, 'Photosynthesis', 6);
  assert.ok(cards.length >= 3, 'expected >= 3 flashcards, got ' + cards.length);
  cards.forEach((c) => {
    assert.ok(c.question.includes('_____'));
    assert.ok(passages.some((p) => helpers.norm(p.text).includes(helpers.norm(c.answer))),
      'flashcard answer not in passages: ' + c.answer);
  });
  const quiz = helpers.makeQuiz(facts, 'Photosynthesis', 4, () => 0.5);
  assert.ok(quiz.length >= 3, 'expected >= 3 quiz questions, got ' + quiz.length);
  quiz.forEach((q) => {
    assert.equal(q.options.length, 4);
    assert.ok(q.correctIndex >= 0 && q.correctIndex < 4);
    assert.equal(new Set(q.options).size, 4, 'quiz options must be distinct');
  });
});

test('critic approves a grounded pack and rejects an ungrounded answer', () => {
  const passages = fixturePassages();
  const facts = helpers.extractKeyFacts(passages, 'Photosynthesis', 8);
  const pack = {
    topic: 'Photosynthesis',
    overview: helpers.extractiveSummary(passages, 'Photosynthesis', 3),
    keyFacts: facts,
    outline: [],
    flashcards: helpers.makeFlashcards(facts, 'Photosynthesis', 6),
    quiz: helpers.makeQuiz(facts, 'Photosynthesis', 4, () => 0.5)
  };
  const good = helpers.verifyPack(pack, passages);
  assert.equal(good.verdict, 'approve');
  assert.deepEqual(good.issues, []);
  const badPack = JSON.parse(JSON.stringify(pack));
  badPack.flashcards[0].answer = 'Antarctica penguins';
  const bad = helpers.verifyPack(badPack, passages);
  assert.equal(bad.verdict, 'revise');
  assert.ok(bad.issues.length > 0);
});

/* ---------- full pipeline with mocked Wikipedia ---------- */

test('full pipeline run produces a checked study pack', async () => {
  const rt = new StudyDeskRuntime({
    network,
    agents: AGENTS,
    actions: SITE_ACTIONS,
    fetchImpl: mockFetch,
    settings: { llm: { enabled: false } }
  });
  const events = [];
  const result = await rt.run({ topic: 'Photosynthesis', depth: 'quick' }, (ev) => events.push(ev));
  assert.equal(result.status, 'done');
  assert.equal(result.criticVerdict, 'approve');
  assert.ok(result.rounds <= 2);
  assert.ok(result.steps <= 12, 'steps exceeded max: ' + result.steps);
  assert.ok(result.pack.overview.length >= 1);
  assert.ok(result.pack.keyFacts.length >= 5);
  assert.ok(result.pack.flashcards.length >= 3);
  assert.ok(result.pack.quiz.length >= 3);
  assert.ok(result.citations.length >= 2);
  assert.ok(result.markdown.includes('# Study pack: Photosynthesis'));
  assert.ok(result.markdown.includes('## Sources'));
  const kinds = events.map((e) => e.agent + ':' + e.kind);
  assert.ok(kinds.some((k) => k.startsWith('scout:')), 'trace should show the scout');
  assert.ok(kinds.some((k) => k.startsWith('critic:verdict')), 'trace should show the critic verdict');
  const delegateOrder = events.filter((e) => e.kind === 'delegate').map((e) => e.message);
  assert.ok(delegateOrder[0].includes('scout'), 'first delegation should be the scout, got: ' + delegateOrder[0]);
});

test('pipeline reports no_results for an unknown topic', async () => {
  const emptyFetch = (url) => {
    if (url.includes('list=search')) return Promise.resolve({ ok: true, json: async () => ({ query: { search: [] } }) });
    return Promise.reject(new Error('unexpected URL'));
  };
  const rt = new StudyDeskRuntime({
    network, agents: AGENTS, actions: SITE_ACTIONS,
    fetchImpl: emptyFetch, settings: { llm: { enabled: false } }
  });
  const result = await rt.run({ topic: 'Zxqv Wobblefroth', depth: 'quick' }, () => {});
  assert.equal(result.status, 'no_results');
});

test('download_pack returns the markdown when there is no DOM', async () => {
  const rt = new StudyDeskRuntime({
    network, agents: AGENTS, actions: SITE_ACTIONS,
    fetchImpl: mockFetch, settings: { llm: { enabled: false } }
  });
  const res = await rt.callAction('download_pack', { filename: 'x.md', markdown: '# hi' }, { confirmed: true });
  assert.equal(res.status, 'succeeded');
  assert.equal(res.markdown, '# hi');
});

test('write actions need visitor confirmation', async () => {
  const rt = new StudyDeskRuntime({
    network, agents: AGENTS, actions: SITE_ACTIONS,
    fetchImpl: mockFetch, settings: { llm: { enabled: false } }
  });
  const res = await rt.callAction('download_pack', { filename: 'x.md', markdown: '# hi' }, {});
  assert.equal(res.status, 'needs_confirmation');
});

/* ---------- static cross-checks ---------- */

test('every element id used by app.js exists in index.html or app.js', () => {
  const html = read('index.html');
  const app = read('app.js');
  const defined = new Set();
  [...html.matchAll(/id="([^"]+)"/g)].forEach((m) => defined.add(m[1]));
  [...app.matchAll(/id="([^"]+)"/g)].forEach((m) => defined.add(m[1]));
  const used = new Set();
  [...app.matchAll(/\$\('([^']+)'\)/g)].forEach((m) => used.add(m[1]));
  [...app.matchAll(/getElementById\("([^"]+)"\)/g)].forEach((m) => used.add(m[1]));
  used.forEach((id) => {
    assert.ok(defined.has(id), 'id used by app.js but defined nowhere: ' + id);
  });
});

test('every script/css file referenced by index.html exists', () => {
  const html = read('index.html');
  const refs = [...html.matchAll(/(?:src|href)="(\.[^"]+)"/g)].map((m) => m[1]);
  assert.ok(refs.length >= 4, 'expected at least 4 local references');
  refs.forEach((ref) => {
    assert.ok(fs.existsSync(path.join(ROOT, ref)), 'missing referenced file: ' + ref);
  });
});
