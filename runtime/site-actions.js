/* StudyDesk site actions.
 *
 * The grounded capabilities the runtime offers the agents, each with a name,
 * a purpose, a JSON Schema for its arguments, an effect label and a handler
 * (spec section 3.1: "Handle local site actions").
 *   - read:  wikipedia_search, wikipedia_read, peer_status
 *   - write: download_pack, save_to_library (visitor confirms before they run)
 *
 * Wikipedia is a free public API: no key, CORS-enabled (origin=*).
 * Nothing here sends the visitor's topic or key to any other service.
 */

(function () {
  'use strict';

  var WIKIPEDIA_API = 'https://en.wikipedia.org/w/api.php';
  var FETCH_TIMEOUT_MS = 15000;

  function stripHtml(s) {
    return (s || '').replace(/<[^>]*>/g, '');
  }

  async function fetchJson(fetchImpl, url, timeoutMs) {
    var controller = null;
    var timer = null;
    var options = { headers: { 'Accept': 'application/json' } };
    if (typeof AbortController !== 'undefined') {
      controller = new AbortController();
      options.signal = controller.signal;
      timer = setTimeout(function () { controller.abort(); }, timeoutMs || FETCH_TIMEOUT_MS);
    }
    try {
      var res = await fetchImpl(url, options);
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return await res.json();
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /* In-memory library used when there is no DOM (Node tests). In the browser
   * the handler below uses localStorage instead. */
  var memoryLibrary = [];

  var SITE_ACTIONS = [
    {
      name: 'wikipedia_search',
      description: 'Search Wikipedia for pages matching a query. Returns titles, page ids and snippets.',
      effect: 'read',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Search text.' },
          limit: { type: 'integer', description: 'Max results (1-10).' }
        },
        required: ['query']
      },
      handler: async function (args, ctx) {
        var limit = args.limit || 8;
        if (limit < 1) limit = 1;
        if (limit > 10) limit = 10;
        var url = WIKIPEDIA_API + '?action=query&format=json&list=search' +
          '&srsearch=' + encodeURIComponent(args.query) +
          '&srlimit=' + limit + '&origin=*';
        try {
          var data = await fetchJson(ctx.fetchImpl, url);
          var results = ((data.query && data.query.search) || []).map(function (r) {
            return { title: r.title, pageid: r.pageid, snippet: stripHtml(r.snippet || '') };
          });
          return { status: 'succeeded', results: results };
        } catch (err) {
          return { status: 'failed', reason: 'Wikipedia search failed: ' + (err && err.message ? err.message : err) };
        }
      }
    },
    {
      name: 'wikipedia_read',
      description: 'Read a Wikipedia page: plain-text extract, section headings and canonical URL.',
      effect: 'read',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'Exact Wikipedia page title.' },
          chars: { type: 'integer', description: 'Max characters of extract to return.' }
        },
        required: ['title']
      },
      handler: async function (args, ctx) {
        var maxChars = args.chars || 12000;
        if (maxChars > 40000) maxChars = 40000;
        var url = WIKIPEDIA_API + '?action=query&format=json&prop=extracts|info' +
          '&explaintext=1&exsectionformat=plain&inprop=url' +
          '&titles=' + encodeURIComponent(args.title) + '&origin=*';
        try {
          var data = await fetchJson(ctx.fetchImpl, url);
          var pages = (data.query && data.query.pages) || {};
          var page = null;
          Object.keys(pages).forEach(function (k) { if (!page) page = pages[k]; });
          if (!page || page.missing !== undefined) {
            return { status: 'failed', reason: 'page not found: ' + args.title };
          }
          var extract = page.extract || '';
          if (extract.length > maxChars) {
            var cut = extract.slice(0, maxChars);
            var lastStop = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('.\n'));
            extract = lastStop > maxChars * 0.5 ? cut.slice(0, lastStop + 1) : cut;
          }
          var sections = [];
          var m;
          var re = /^={2,}\s*(.+?)\s*={2,}$/gm;
          while ((m = re.exec(page.extract || '')) !== null) {
            if (sections.indexOf(m[1]) === -1) sections.push(m[1]);
          }
          return { status: 'succeeded', title: page.title, url: page.canonicalurl || page.fullurl || '', extract: extract, sections: sections };
        } catch (err) {
          return { status: 'failed', reason: 'Wikipedia read failed: ' + (err && err.message ? err.message : err) };
        }
      }
    },
    {
      name: 'download_pack',
      description: 'Download the finished study pack as a Markdown file.',
      effect: 'write',
      parameters: {
        type: 'object',
        properties: {
          filename: { type: 'string', description: 'File name, e.g. study-pack-photosynthesis.md' },
          markdown: { type: 'string', description: 'Markdown text of the study pack.' }
        },
        required: ['filename', 'markdown']
      },
      handler: async function (args) {
        if (typeof document === 'undefined') {
          return { status: 'succeeded', filename: args.filename, bytes: args.markdown.length, markdown: args.markdown, note: 'no DOM: markdown returned instead of downloading' };
        }
        var blob = new Blob([args.markdown], { type: 'text/markdown;charset=utf-8' });
        var url = URL.createObjectURL(blob);
        var a = document.createElement('a');
        a.href = url;
        a.download = args.filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
        return { status: 'succeeded', filename: args.filename, bytes: args.markdown.length };
      }
    },
    {
      name: 'save_to_library',
      description: 'Save the finished study pack to the visitor\u2019s in-browser library.',
      effect: 'write',
      parameters: {
        type: 'object',
        properties: {
          pack: { type: 'object', description: 'The study pack object to save.' }
        },
        required: ['pack']
      },
      handler: async function (args) {
        var entry = {
          id: 'pack-' + Date.now().toString(36) + '-' + Math.floor(Math.random() * 1e6).toString(36),
          savedAt: new Date().toISOString(),
          pack: args.pack
        };
        if (typeof localStorage !== 'undefined') {
          var list = [];
          try { list = JSON.parse(localStorage.getItem('studydesk.library.v1') || '[]'); } catch (e) { list = []; }
          list.unshift(entry);
          if (list.length > 20) list = list.slice(0, 20);
          localStorage.setItem('studydesk.library.v1', JSON.stringify(list));
          return { status: 'succeeded', id: entry.id, count: list.length };
        }
        memoryLibrary.unshift(entry);
        return { status: 'succeeded', id: entry.id, count: memoryLibrary.length };
      }
    },
    {
      name: 'peer_status',
      description: 'Read another agentic site\u2019s public agent-manifest.json to show what its network offers and whether it is reachable.',
      effect: 'read',
      parameters: {
        type: 'object',
        properties: {
          manifest_url: { type: 'string', description: 'URL of the peer site\u2019s agent-manifest.json.' }
        },
        required: ['manifest_url']
      },
      handler: async function (args, ctx) {
        try {
          var data = await fetchJson(ctx.fetchImpl, args.manifest_url, 8000);
          var net = (data.networks && data.networks[0]) || {};
          return {
            status: 'succeeded',
            brand: data.brand || net.name || '',
            description: net.description || '',
            front_man: net.front_man || '',
            network: net.name || ''
          };
        } catch (err) {
          return { status: 'failed', reason: 'peer manifest unreachable: ' + (err && err.message ? err.message : err) };
        }
      }
    }
  ];

  function getAction(name) {
    var found = null;
    SITE_ACTIONS.forEach(function (a) { if (a.name === name) found = a; });
    return found;
  }

  var api = { SITE_ACTIONS: SITE_ACTIONS, getAction: getAction, _memoryLibrary: memoryLibrary };
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    globalThis.StudyDeskActions = api;
  }
})();
