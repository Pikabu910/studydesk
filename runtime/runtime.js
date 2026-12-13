/* StudyDesk runtime.
 *
 * A small, dependency-free browser runtime for the Open Agentic Web MVP spec
 * (worldwide_agentic_web_mvp_spec.md, Profile 0.2/0.3), written for this site.
 * It implements the minimum runtime behavior of spec section 3.1:
 *   - parse and validate a network before running anything (fail closed),
 *   - run the agent loop with delegation, error propagation and bounded history,
 *   - support grounded site actions (name, purpose, JSON Schema, effect, handler),
 *     validating arguments and requiring visitor confirmation before a write,
 *   - report outcomes accurately (succeeded / failed / unknown / needs_confirmation),
 *   - bound execution (max steps, max rounds, elapsed-time cap, concurrency 1).
 *
 * The agents themselves are deterministic code (see runtime/agents.js), so the
 * default run needs no LLM and no key. An optional visitor-provided
 * OpenAI-compatible key only polishes wording; facts always come from tools.
 */

(function () {
  'use strict';

  var RUNTIME_MAX_STEPS = 50;
  var DEFAULT_MAX_MS = 120000;
  var DEFAULT_ACTION_TIMEOUT_MS = 20000;

  function isPlainObject(v) {
    return v !== null && typeof v === 'object' && !Array.isArray(v);
  }

  function isHttpUrl(s) {
    return typeof s === 'string' && /^https?:\/\//.test(s);
  }

  /* Minimal JSON Schema validation for action/agent arguments:
   * required fields, primitive types, enums, arrays and nested objects. */
  function validateArgs(schema, args) {
    var errors = [];
    if (!isPlainObject(schema)) return { ok: true, errors: errors };
    if (!isPlainObject(args)) return { ok: false, errors: ['arguments must be an object'] };
    var props = schema.properties || {};
    (schema.required || []).forEach(function (name) {
      if (args[name] === undefined || args[name] === null) {
        errors.push('missing required argument: ' + name);
      }
    });
    Object.keys(args).forEach(function (name) {
      var def = props[name];
      if (!def) return; // unknown extra arguments are ignored, not rejected
      var v = args[name];
      if (v === undefined || v === null) return;
      if (def.enum && def.enum.indexOf(v) === -1) {
        errors.push('argument ' + name + ' must be one of: ' + def.enum.join(', '));
      }
      if (def.type === 'string' && typeof v !== 'string') errors.push('argument ' + name + ' must be a string');
      if (def.type === 'number' && typeof v !== 'number') errors.push('argument ' + name + ' must be a number');
      if (def.type === 'integer' && (typeof v !== 'number' || v % 1 !== 0)) errors.push('argument ' + name + ' must be an integer');
      if (def.type === 'boolean' && typeof v !== 'boolean') errors.push('argument ' + name + ' must be a boolean');
      if (def.type === 'array' && !Array.isArray(v)) errors.push('argument ' + name + ' must be an array');
      if (def.type === 'object' && !isPlainObject(v)) errors.push('argument ' + name + ' must be an object');
      if (def.type === 'array' && Array.isArray(v) && def.items && def.items.type === 'string') {
        v.forEach(function (item, i) {
          if (typeof item !== 'string') errors.push('argument ' + name + '[' + i + '] must be a string');
        });
      }
    });
    return { ok: errors.length === 0, errors: errors };
  }

  /* Validate a network definition before anything runs. Fail closed:
   * malformed networks, duplicate agent names, dangling tool references and
   * an invalid front agent are all rejected (spec section 3.1). */
  function validateNetwork(network, actionNames) {
    var errors = [];
    actionNames = actionNames || [];
    if (!isPlainObject(network)) return { ok: false, errors: ['network must be a JSON object'] };
    if (!Array.isArray(network.tools) || network.tools.length === 0) {
      return { ok: false, errors: ['network.tools must be a non-empty array of agents'] };
    }
    var names = {};
    network.tools.forEach(function (agent, i) {
      if (!isPlainObject(agent)) { errors.push('agent at index ' + i + ' is not an object'); return; }
      if (typeof agent.name !== 'string' || !agent.name) {
        errors.push('agent at index ' + i + ' has no name');
      } else if (names[agent.name]) {
        errors.push('duplicate agent name: ' + agent.name);
      } else {
        names[agent.name] = true;
      }
      if (!agent.function || typeof agent.function.description !== 'string' || !agent.function.description) {
        errors.push('agent ' + (agent.name || i) + ' is missing function.description');
      }
      if (!agent.function || !isPlainObject(agent.function.parameters) || agent.function.parameters.type !== 'object') {
        errors.push('agent ' + (agent.name || i) + ' is missing function.parameters (JSON Schema object)');
      }
      if (typeof agent.instructions !== 'string' || !agent.instructions) {
        errors.push('agent ' + (agent.name || i) + ' is missing instructions');
      }
      if (!Array.isArray(agent.tools)) {
        errors.push('agent ' + (agent.name || i) + ' is missing its tools list');
      }
    });
    network.tools.forEach(function (agent) {
      if (!Array.isArray(agent.tools)) return;
      agent.tools.forEach(function (ref) {
        if (typeof ref !== 'string') { errors.push('agent ' + agent.name + ' has a non-string tool reference'); return; }
        if (names[ref]) return; // another agent in this network
        if (isHttpUrl(ref)) return; // peer network URL (consent-gated, not executed here)
        if (actionNames.indexOf(ref) !== -1) return; // registered site action
        if (ref.indexOf('website_') === 0) return; // site action, by runtime convention
        errors.push('agent ' + agent.name + ' references unknown tool/agent: ' + ref);
      });
    });
    var frontMan = network.metadata && network.metadata.front_man;
    if (typeof frontMan !== 'string' || !names[frontMan]) {
      errors.push('metadata.front_man is missing or does not name an agent in this network');
    }
    if (network.max_steps !== undefined) {
      if (typeof network.max_steps !== 'number' || network.max_steps % 1 !== 0 || network.max_steps < 1) {
        errors.push('max_steps must be a positive integer');
      } else if (network.max_steps > RUNTIME_MAX_STEPS) {
        errors.push('max_steps exceeds the runtime maximum of ' + RUNTIME_MAX_STEPS);
      }
    }
    return { ok: errors.length === 0, errors: errors };
  }

  function StudyDeskRuntime(options) {
    options = options || {};
    this.network = options.network || null;
    this.agents = options.agents || {};
    this.actions = options.actions || [];
    this.fetchImpl = options.fetchImpl || (typeof fetch !== 'undefined' ? fetch.bind(globalThis) : null);
    this.settings = options.settings || { llm: { enabled: false, baseUrl: '', model: '', apiKey: '' } };
    this.maxMs = options.maxMs || DEFAULT_MAX_MS;
    this.maxRounds = options.maxRounds || 2;
    this.trace = [];
    this.steps = 0;
    this.startedAt = Date.now();
  }

  StudyDeskRuntime.prototype.actionNames = function () {
    return this.actions.map(function (a) { return a.name; });
  };

  StudyDeskRuntime.prototype.getAgentDef = function (name) {
    var found = null;
    (this.network.tools || []).forEach(function (a) { if (a.name === name) found = a; });
    return found;
  };

  StudyDeskRuntime.prototype.emit = function (event) {
    event.seq = this.trace.length + 1;
    event.at = Date.now() - this.startedAt;
    this.trace.push(event);
    if (this.onEvent) this.onEvent(event);
  };

  StudyDeskRuntime.prototype.checkBudget = function () {
    var maxSteps = (this.network && this.network.max_steps) || 12;
    if (this.steps >= maxSteps) return 'step limit reached (' + maxSteps + ')';
    if (Date.now() - this.startedAt > this.maxMs) return 'time limit reached (' + Math.round(this.maxMs / 1000) + 's)';
    return null;
  };

  /* Delegate from one agent to another. The callee must be listed in the
   * caller's tools in the network definition; anything else fails closed. */
  StudyDeskRuntime.prototype.delegate = async function (caller, callee, args) {
    var callerDef = this.getAgentDef(caller);
    var calleeDef = this.getAgentDef(callee);
    if (!callerDef) return { status: 'failed', reason: 'unknown calling agent: ' + caller };
    if (!calleeDef) return { status: 'failed', reason: 'unknown agent: ' + callee };
    if ((callerDef.tools || []).indexOf(callee) === -1) {
      return { status: 'failed', reason: caller + ' may not call ' + callee + ' (not in its tools list)' };
    }
    var budget = this.checkBudget();
    if (budget) return { status: 'failed', reason: budget };
    var argCheck = validateArgs(calleeDef.function.parameters, args || {});
    if (!argCheck.ok) {
      return { status: 'failed', reason: 'invalid arguments for ' + callee + ': ' + argCheck.errors.join('; ') };
    }
    var fn = this.agents[callee];
    if (typeof fn !== 'function') {
      return { status: 'failed', reason: 'agent ' + callee + ' has no implementation in this runtime' };
    }
    this.steps += 1;
    this.emit({ agent: caller, kind: 'delegate', message: caller + ' calls ' + callee });
    try {
      var result = await fn(args || {}, this.makeCtx(callee));
      if (!isPlainObject(result)) return { status: 'failed', reason: 'agent ' + callee + ' returned no result object' };
      if (result.status && result.status !== 'succeeded' && result.status !== 'done') {
        this.emit({ agent: callee, kind: 'result', message: callee + ' returned ' + result.status + (result.reason ? ': ' + result.reason : '') });
        return result;
      }
      this.emit({ agent: callee, kind: 'result', message: callee + ' finished' });
      return Object.assign({ status: 'succeeded' }, result);
    } catch (err) {
      this.emit({ agent: callee, kind: 'error', message: callee + ' failed: ' + (err && err.message ? err.message : err) });
      return { status: 'failed', reason: String(err && err.message ? err.message : err) };
    }
  };

  /* Call a registered site action. Arguments are validated against its JSON
   * Schema. A write (or irreversible) action never runs without the visitor
   * having confirmed it: without confirmed=true it returns needs_confirmation
   * and nothing happens. A write that starts and then errors reports its
   * outcome as unknown, never as succeeded (spec section 3.1). */
  StudyDeskRuntime.prototype.callAction = async function (name, args, opts) {
    opts = opts || {};
    var action = null;
    this.actions.forEach(function (a) { if (a.name === name) action = a; });
    if (!action) return { status: 'failed', reason: 'unknown site action: ' + name };
    var argCheck = validateArgs(action.parameters, args || {});
    if (!argCheck.ok) {
      return { status: 'failed', reason: 'invalid arguments for ' + name + ': ' + argCheck.errors.join('; ') };
    }
    if ((action.effect === 'write' || action.effect === 'irreversible') && !opts.confirmed) {
      return { status: 'needs_confirmation', action: name, args: args || {}, effect: action.effect };
    }
    var budget = this.checkBudget();
    if (budget) return { status: 'failed', reason: budget };
    this.steps += 1;
    this.emit({ agent: 'runtime', kind: 'action', message: 'site action: ' + name + ' (' + action.effect + ')' });
    var writeStarted = false;
    try {
      if (typeof action.onStart === 'function') action.onStart();
      writeStarted = true;
      var result = await action.handler(args || {}, { fetchImpl: this.fetchImpl, settings: this.settings });
      if (!isPlainObject(result)) return { status: 'failed', reason: 'action ' + name + ' returned no result object' };
      if (!result.status) result.status = 'succeeded';
      return result;
    } catch (err) {
      if (action.effect === 'write' || action.effect === 'irreversible') {
        return { status: 'unknown', reason: 'the write may or may not have happened: ' + (err && err.message ? err.message : err) };
      }
      return { status: 'failed', reason: String(err && err.message ? err.message : err) };
    } finally {
      void writeStarted;
    }
  };

  StudyDeskRuntime.prototype.makeCtx = function (agentName) {
    var self = this;
    return {
      agent: agentName,
      settings: this.settings,
      fetchImpl: this.fetchImpl,
      blackboard: this.blackboard,
      trace: function (kind, message, data) {
        self.emit({ agent: agentName, kind: kind, message: message, data: data || null });
      },
      delegate: function (callee, args) { return self.delegate(agentName, callee, args); },
      callAction: function (name, args, opts) { return self.callAction(name, args, opts); }
    };
  };

  /* Run the network from its front agent. Returns the final outcome plus the
   * full trace, so the page can show exactly what each agent did. */
  StudyDeskRuntime.prototype.run = async function (input, onEvent) {
    this.onEvent = onEvent || null;
    this.trace = [];
    this.steps = 0;
    this.startedAt = Date.now();
    this.blackboard = { rounds: 0 };
    var check = validateNetwork(this.network, this.actionNames());
    if (!check.ok) {
      var err = 'network failed validation: ' + check.errors.join('; ');
      this.emit({ agent: 'runtime', kind: 'error', message: err });
      return { status: 'failed', reason: err, trace: this.trace, steps: 0 };
    }
    var frontMan = this.network.metadata.front_man;
    var frontDef = this.getAgentDef(frontMan);
    var argCheck = validateArgs(frontDef.function.parameters, input || {});
    if (!argCheck.ok) {
      var argErr = 'invalid input for ' + frontMan + ': ' + argCheck.errors.join('; ');
      this.emit({ agent: 'runtime', kind: 'error', message: argErr });
      return { status: 'failed', reason: argErr, trace: this.trace, steps: 0 };
    }
    var frontFn = this.agents[frontMan];
    if (typeof frontFn !== 'function') {
      var noFn = 'front agent ' + frontMan + ' has no implementation in this runtime';
      this.emit({ agent: 'runtime', kind: 'error', message: noFn });
      return { status: 'failed', reason: noFn, trace: this.trace, steps: 0 };
    }
    this.steps += 1;
    this.emit({ agent: 'visitor', kind: 'run', message: 'Run started: "' + (input.topic || '') + '"' });
    try {
      var result = await frontFn(input || {}, this.makeCtx(frontMan));
      if (!isPlainObject(result)) {
        return { status: 'failed', reason: 'front agent returned no result object', trace: this.trace, steps: this.steps };
      }
      var status = result.status === 'done' ? 'done' : (result.status || 'done');
      this.emit({ agent: frontMan, kind: 'done', message: 'Run finished: ' + status });
      return Object.assign({ trace: this.trace, steps: this.steps, elapsedMs: Date.now() - this.startedAt }, result);
    } catch (err) {
      this.emit({ agent: frontMan, kind: 'error', message: 'Run failed: ' + (err && err.message ? err.message : err) });
      return { status: 'failed', reason: String(err && err.message ? err.message : err), trace: this.trace, steps: this.steps };
    }
  };

  var api = { validateNetwork: validateNetwork, validateArgs: validateArgs, StudyDeskRuntime: StudyDeskRuntime };
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    globalThis.StudyDeskRuntime = StudyDeskRuntime;
    globalThis.StudyDeskValidate = api;
  }
})();
