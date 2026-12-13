# StudyDesk — an agentic study-pack builder

**Entry for the [Open Agentic Web Challenge](https://cognizant-agenticweb.devpost.com/)** (Cognizant, Devpost).
Deadline: **Mon 11 Jan 2027, 23:00 WIB**. Prizes: $10,000 cash + $3,000 Otari credits.

## What it is

Give StudyDesk a topic and a crew of agents researches it for you — live, in your
browser — and hands you a **sourced study pack**: overview, key facts, outline,
flashcards and a scored quiz. Every fact cites the Wikipedia page it came from.

The agents:

| Agent | Job |
|---|---|
| `desk_coordinator` (front agent) | Plans the run, delegates each step, assembles the final pack |
| `scout` | Searches Wikipedia, picks the most relevant pages |
| `reader` | Reads the pages, splits them into passages with sources |
| `synthesizer` | Builds the pack from the passages — by code, not by guessing |
| `critic` | Verifies every answer against the passages; can send a run back for one more round |
| `librarian` | Numbers the citations and assembles the final pack as Markdown |

The whole run is visible: the page shows a live trace of every delegation, tool
call and verdict. If an agent fails, the trace says so instead of hiding it.

**Zero-key by default.** The default run is deterministic and uses no model at
all: facts are extracted from Wikipedia by code, and the critic checks them
against the same passages. A visitor may optionally add their own
OpenAI-compatible key in ⚙ Model settings — it is stored only in their browser
and sent only to the provider they choose, and only to polish the overview
wording. The host pays for nothing.

## How to run it

No build step, no dependencies, no accounts, no keys.

```bash
cd agentic-web
python3 -m http.server 8000
# open http://127.0.0.1:8000/
```

Type a topic (try "Photosynthesis") and press **Research it**. Opening
`index.html` straight from disk works in most browsers, but serving over HTTP
is recommended — `fetch()` of the local `.json` files can be blocked from
`file://` URLs.

## Files

```
index.html                  — the page: ask box, live trace, study pack, library, peers
styles.css                  — plain CSS, no dependencies
app.js                      — page controller (loads + validates the network, renders)
runtime/
  runtime.js                — the browser runtime (validate, delegate, bound, trace)
  agents.js                 — the six agents + extractive/verification helpers
  site-actions.js           — grounded site actions (Wikipedia reads, download, save, peer check)
research_desk.network.json  — the agent network (data-only, per the MVP spec)
agent-manifest.json         — networks, front agent, router, peer policy, actions
links.json                  — peer-network link map (empty for now; see below)
tests/
  test-node.mjs             — Node tests (run: node tests/test-node.mjs)
LICENSE                     — MIT
README.md                   — this file
```

## How it maps to the challenge

An open agentic website, per the challenge, is a public website that contains:

| Requirement | Where it is |
|---|---|
| Public `.json` describing the agent network | `research_desk.network.json` (+ `agent-manifest.json`, `links.json`) |
| A `runtime` that runs the network in the browser | `runtime/runtime.js` + `runtime/agents.js` |
| An interface for users/agents to interact | `index.html` + `app.js` (ask box, live trace, pack, library) |
| An interface to configure LLM/keys | ⚙ Model settings panel (BYOK, stored in-browser only) |

Spec conformance (MVP Profile 0.2/0.3, `worldwide_agentic_web_mvp_spec.md`):

- **§2.1/§2.2** — the network is declarative JSON: agents with name, function
  description, JSON Schema parameters, instructions, and a tools list. No local
  includes or environment substitutions.
- **§3.1** — the runtime validates the network before running (rejects malformed
  networks, duplicate names, dangling references, bad front agent); runs the
  agent loop with delegation and error propagation; validates site-action
  arguments against their schemas; requires visitor confirmation before any
  write; reports outcomes as succeeded / failed / unknown / needs_confirmation
  (a write that errors is reported as unknown, never as succeeded); enforces
  bounds (max steps from the network, max 2 critic rounds, 120 s cap).
- **§3.2** — peer networks are identified by URL and resolved via
  `agent-manifest.json`. This build's peer policy is **closed**: it calls no
  peer site. The page *discovers* peers by reading their public manifests
  (`peer_status` action) and showing reachability — a live, honest form of
  interconnection that never fakes a call.
- **§3.3** — minimum public files are all present: `agent-manifest.json`,
  `research_desk.network.json`, `links.json`. Production hosting must serve the
  public agent files with `Access-Control-Allow-Origin: *` so other sites can
  read them.
- **§4** — pluggable inference: the visitor chooses the provider and key; the
  host pays for nothing. The default run uses no model at all.

## Tests

```bash
node tests/test-node.mjs
```

Covers: JSON validity, manifest↔network consistency, runtime validation
(accepts the real network; rejects dangling refs, duplicate names, bad front
agent), argument validation, extractive helpers, critic approve/revise, a full
pipeline run with mocked Wikipedia responses, and static cross-checks (every
`getElementById` in `app.js` exists in `index.html`, every network agent has an
implementation, every manifest tool exists as a site action).

## What is still needed (not done here)

1. **Public hosting URL.** The site must be reachable at a public HTTPS URL for
   the judges (any static host works — GitHub Pages, Netlify, Cloudflare Pages,
   Vercel). For other agentic sites to read its public files, the host should
   send `Access-Control-Allow-Origin: *` on `agent-manifest.json`,
   `research_desk.network.json` and `links.json`.
2. **Devpost submission.** Register the project at
   https://cognizant-agenticweb.devpost.com/ and submit the public URL, the
   description, screenshots and the demo video before **11 Jan 2027, 23:00 WIB**.
3. **⚠️ Demo video — MUST be recorded by Nabil himself.** The challenge rules
   require a demo video under 2 minutes, public on YouTube, **featuring the
   entrant himself explaining the project (not AI-generated)** and showing the
   project running in the browser. No one else can record this for him — it is
   his step. Suggested script (under 2 minutes): 0:00–0:15 "Hi, I'm Nabil, this
   is StudyDesk"; 0:15–0:45 type a topic and press Research it; 0:45–1:20 point
   at the live agent trace, then the flashcards and quiz; 1:20–1:50 show the
   sources and the downloaded Markdown pack; 1:50–2:00 "It's open source, it
   runs with no key, and every fact cites its source."
4. **Screenshots** for the Devpost submission (take them from the hosted site).
5. **Optional extension — peer calls.** To call a peer desk for real: add the
   peer network URL to the calling agent's `tools` in
   `research_desk.network.json`, add the binding to `links.json`, add the peer
   origin to `allowed_peers` in `agent-manifest.json`, and add a consent card
   in the UI before each cross-origin contact (spec §3.2). The runtime already
   validates peer URL references and fails closed on unavailable peers.

## Limitations (honest)

- Sources are Wikipedia only (English). If Wikipedia is unreachable, the run
  fails openly with the reason — it never invents a pack.
- The agents are deterministic code, not an LLM: the overview is extractive
  (best sentences from the sources), not generated prose. The optional BYOK
  polish only rewords; the critic re-checks the result.
- The critic checks grounding (does each answer appear in the sources?), not
  truth in the world: a wrong Wikipedia passage would still pass. The citations
  let the visitor check for themselves.
- Peer discovery reads public manifests; it does not execute peer networks.
