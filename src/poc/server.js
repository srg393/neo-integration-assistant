#!/usr/bin/env node
'use strict';
/**
 * POC dashboard server.
 *
 *   ANTHROPIC_API_KEY=... node src/poc/server.js        -> http://127.0.0.1:4300
 *
 * Listens on 127.0.0.1 only. Secrets entered in the dashboard live in this
 * process's memory and are gone when it stops; the project file and the
 * library file hold no secret values.
 */
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { Project } = require('./project');
const { Library } = require('./library');
const { Agent } = require('./agent');
const { setSecret, clearSecrets } = require('../http');
const { runTool, toolDefinitions } = require('./tools');
const { connectSystem } = require('./connect');

/** Tools the built-in chat mode allows as plain buttons (kept for older pages). */
const DIRECT_TOOLS = new Set(['test_connection', 'fetch_sample', 'dry_run']);
/** What the developer's forms and buttons may run, in both modes. */
const FORM_TOOLS = new Set(['set_route', 'auto_map', 'update_mapping', 'build_route_from_plan', 'apply_template', 'set_connector', 'test_connection', 'set_incoming', 'fetch_sample', 'set_transformers', 'set_outgoing', 'test_transformers', 'dry_run']);

/** The developer's thoughts on the mapping, as a request to Claude. */
function refinePrompt(thoughts) {
  return `My thoughts on the field mapping on the Plan tab:\n${thoughts.trim()}\n\nCorrect the mapping to match them with update_mapping. Change only the rows my thoughts are about and keep the rest. Use source paths from the record and target fields from the target's field list. Then tell me in two or three short lines what you changed, and what you could not do.`;
}

/** What the activity log says when the developer saves something in a form. */
function formEvent(name, input, out) {
  if (out && out.error) return null;
  switch (name) {
    case 'apply_template': return `You set up ${out.connections.map((c) => `${c.name} (${c.system})`).join(' and ')} from the library.` + (out.secretsRequested.length ? ` Enter ${out.secretsRequested.join(', ')} in the secure boxes.` : '') + (out.fillIn.length ? ` Still to fill in: ${out.fillIn.join('; ')}.` : '');
    case 'set_connector': return `You saved the ${input.role} connection ${out.name}.`;
    case 'set_incoming': return `You saved the incoming configuration ${out.name}.`;
    case 'set_transformers': return `You saved the route: ${out.steps} transformer step${out.steps === 1 ? '' : 's'}.`;
    case 'set_outgoing': return `You saved the outgoing configuration ${out.name}.`;
    case 'build_route_from_plan': return `You built the route from the mapping: ${out.lookups} lookup${out.lookups === 1 ? '' : 's'} and ${out.fields} fields in Set values.` + (out.notAutomatic.length ? ` Still to do by hand: ${out.notAutomatic.join('; ')}.` : '');
    case 'auto_map': return `You mapped the fields again from ${out.from === 'read' ? 'the record read from the source' : out.from === 'sample' ? 'the sample record' : 'the library\'s example record'}: ${out.mapped} mapped, ${out.check} to check, ${out.noSource} without a source` + (out.kept ? `; your ${out.kept} own change${out.kept === 1 ? '' : 's'} kept.` : '.');
    case 'update_mapping': return (input.changes || []).length === 1 ? `You changed the mapping of ${input.changes[0].target}.` : (input.changes || []).length ? `You changed ${input.changes.length} rows of the mapping.` : 'You changed the language of the mapping.';
    case 'dry_run': return out.summary ? `You ran a dry run: ${out.summary.ready} ready, ${out.summary.failed} failed, ${out.summary.skipped} skipped.` : null;
    default: return null;
  }
}

/**
 * Two modes:
 *   chat     ANTHROPIC_API_KEY is set (or a brain is passed): the built-in chat calls Claude.
 *   browser  no API key: Claude in Chrome (or any agent driving the page) is the assistant and
 *            calls the tools through window.poc.tool(...) on the page. Secrets and the real send
 *            stay manual: masked boxes and the Approve button, which only a person uses.
 */
function createServer({ projectFile = path.join(process.cwd(), 'poc-project.json'), libraryFile, brain, mode } = {}) {
  mode = mode || (brain || process.env.ANTHROPIC_API_KEY ? 'chat' : 'browser');
  const library = new Library(libraryFile || path.join(path.dirname(projectFile), 'poc-library.json'));
  const project = new Project(projectFile, { library });
  const agent = new Agent(project, brain ? { brain } : undefined);
  const page = path.join(__dirname, 'dashboard.html');

  const state = () => ({ ...project.publicState(), chat: agent.log, busy: agent.busy, mode, libraryVersion: library.version });

  /** What Claude in Chrome reads first: the working order, the route, the docs of both systems, the skills and the tools. */
  function brief() {
    const r = project.state.route;
    return {
      mode,
      steps: [
        'Work in order, like the dashboard tabs:',
        '1 Plan: every route already has a mapping, filled in automatically from the library (state().plan). Improve it with update_mapping (or auto_map after the sample changed); write a whole new plan with save_plan only when asked (set_route changes the systems).',
        '2 Connections: building the mapping needs no token. After the developer confirms the mapping (state().planConfirmed), ask them to click Connect for each system on the Integrate tab: a popup takes the base URI and the token and finds how the sign-in works. Only if they prefer: apply_template, request_secret, set_connector with the completed base URI, then test_connection.',
        '3 Incoming: set_incoming if the template needs changes, then fetch_sample and read the field paths.',
        '4 Route and Outgoing: build_route_from_plan turns the confirmed mapping into lookups and a Set values step; then refine with set_transformers (per-language texts, filters) and set_outgoing; check every required target field (state().required).',
        '5 Test: test_transformers on the sample, then dry_run until no record fails.',
        '6 request_send_approval for 1 product and ask the developer to click Approve. Then tell them the happy flow on the Runs tab is unlocked.',
        'Never type a secret yourself and never click Approve. Only reading calls in tests and lookups. Never invent field names: use the docs, the sample or a test call. Show short progress messages with window.poc.note(text).'
      ].join('\n'),
      route: {
        source: { id: r.source, name: library.connector(r.source) && library.connector(r.source).name },
        target: { id: r.target, name: library.connector(r.target) && library.connector(r.target).name },
        entity: r.entity, platform: library.platform(r.platform).name, requirement: r.requirement, sample: r.sample
      },
      skillsOn: library.skills().filter((s) => r.skills.includes(s.id)).map((s) => ({ name: s.name, text: s.text })),
      docs: { source: library.describe(r.source, r.entity), target: library.describe(r.target, r.entity) },
      library: library.index(),
      more: 'await window.poc.docs() returns the documentation of every connector and every skill; await window.poc.docs("shopify") returns one system.',
      tools: toolDefinitions
    };
  }

  async function handle(req, res) {
    const url = new URL(req.url, 'http://localhost');
    const json = (status, body) => { res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(body)); };
    const read = () => new Promise((resolve, reject) => {
      let raw = '';
      req.on('data', (c) => { raw += c; if (raw.length > 2e6) reject(new Error('Request too large')); });
      req.on('end', () => { try { resolve(raw ? JSON.parse(raw) : {}); } catch { reject(new Error('Invalid JSON')); } });
    });
    const tell = (text) => { if (!text) return; if (mode === 'chat') agent.note(text); else agent.log.push({ role: 'event', text }); };

    // Only same-origin requests may change anything.
    if (req.method === 'POST') {
      const origin = req.headers.origin;
      if (origin && origin !== `http://${req.headers.host}`) return json(403, { error: 'Cross-origin request refused' });
      if (!/application\/json/.test(req.headers['content-type'] || '')) return json(415, { error: 'Send JSON' });
    }

    try {
      if (req.method === 'GET' && url.pathname === '/') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; script-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:" });
        return res.end(fs.readFileSync(page));
      }
      if (req.method === 'GET' && url.pathname === '/api/state') return json(200, state());
      if (req.method === 'GET' && url.pathname === '/api/library') return json(200, library.publicView());
      if (req.method === 'GET' && url.pathname === '/api/brief') return json(200, brief());
      if (req.method === 'GET' && url.pathname === '/api/docs') {
        const id = url.searchParams.get('system');
        if (!id) return json(200, { text: library.knowledgeText() });
        const text = library.describe(id, project.state.route.entity);
        return text ? json(200, { text }) : json(404, { error: `Unknown system ${id}` });
      }
      if (req.method === 'GET' && url.pathname === '/api/flow') {
        res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Disposition': 'attachment; filename="product-flow.json"' });
        return res.end(JSON.stringify(project.flow(), null, 2));
      }
      if (req.method === 'GET' && url.pathname === '/api/tools') return json(200, { mode, tools: toolDefinitions });
      if (req.method === 'POST' && url.pathname === '/api/note') {
        if (mode !== 'browser') return json(400, { error: 'Notes are for browser assistant mode' });
        const { text } = await read();
        if (!text || typeof text !== 'string') return json(400, { error: 'Write a note' });
        agent.log.push({ role: 'assistant', text: text.slice(0, 4000) });
        return json(200, state());
      }
      if (req.method === 'POST' && url.pathname === '/api/chat') {
        if (mode === 'browser') return json(400, { error: 'No ANTHROPIC_API_KEY is set, so the built-in chat is off. Use Claude in Chrome on this page instead.' });
        const { message } = await read();
        if (!message || typeof message !== 'string') return json(400, { error: 'Write a message' });
        await agent.send(message.slice(0, 8000));
        return json(200, state());
      }
      if (req.method === 'POST' && url.pathname === '/api/mapping/refine') {
        if (mode === 'browser') return json(400, { error: 'Calling Claude needs an Anthropic API key: start the server with ANTHROPIC_API_KEY set. Without it, paste the request in Claude in Chrome on this page.' });
        const { thoughts } = await read();
        if (!thoughts || typeof thoughts !== 'string' || !thoughts.trim()) return json(400, { error: 'Write your thoughts on the mapping first.' });
        await agent.send(refinePrompt(thoughts.slice(0, 4000)));
        return json(200, state());
      }
      if (req.method === 'POST' && url.pathname === '/api/secret') {
        const { name, value } = await read();
        setSecret(name, value);
        agent.note(`The developer entered the secret ${name}.`);
        return json(200, state());
      }
      if (req.method === 'POST' && url.pathname === '/api/plan/confirm') {
        const r = project.confirmPlan();
        tell(`You confirmed the mapping (${r.rows} rows). The Integrate tab is open.`);
        return json(200, state());
      }
      if (req.method === 'POST' && url.pathname === '/api/connect') {
        // The developer's Connect popup: the credential values arrive here and go to the in-memory secret store only.
        const body = await read();
        const r = await connectSystem(project, body);
        tell(r.ok ? `You connected ${r.name} (${r.system || body.role}): ${r.method} works.` : `Connecting ${r.name || body.role} did not work yet: ${r.message}`);
        return json(200, { ...state(), connect: r });
      }
      if (req.method === 'POST' && url.pathname === '/api/create-one') {
        // One click from the dashboard: build, read, test and send one record. Not a tool: the assistant cannot send.
        const body = await read();
        const r = await project.createOne({ from: body.from === 'sample' ? 'sample' : 'source' });
        const one = ({ products: 'product', customers: 'customer', orders: 'order', invoices: 'invoice', stock: 'stock record', prices: 'price' })[r.entity] || 'record';
        tell(r.outcome === 'sent' ? `You created one ${one} in ${r.target}: ${r.record} (${r.request.method} ${r.request.path} answered ${r.answer && r.answer.status}).`
          : r.outcome === 'failed' ? `${r.target} refused ${one} ${r.record}: ${r.error.message}${r.answer && r.answer.body ? ' ' + JSON.stringify(r.answer.body).slice(0, 300) : ''}`
          : `Nothing was sent: none of the first ${r.tried.length} records passed the test. First reason: ${r.tried[0] ? r.tried[0].reason : 'none'}`);
        return json(200, { ...state(), created: r });
      }
      if (req.method === 'POST' && url.pathname === '/api/request-send') {
        const { records } = await read();
        project.requestSendApproval({ records: Number(records) || 1, note: 'Requested by the developer from the Outgoing tab.' });
        return json(200, state());
      }
      if (req.method === 'POST' && url.pathname === '/api/approve') {
        const { approve } = await read();
        const r = await project.approveSend(Boolean(approve));
        if (r.declined) agent.note('The developer declined the send.');
        else agent.note(`The developer approved the send. Result: ${r.summary.sent} sent, ${r.summary.failed} failed.` + (r.results.find((x) => x.error) ? ` First error: ${r.results.find((x) => x.error).error.message} ${JSON.stringify(r.results.find((x) => x.error).error.details || '').slice(0, 400)}` : ''));
        return json(200, state());
      }
      if (req.method === 'POST' && url.pathname === '/api/happy') {
        const { records } = await read();
        const r = await project.runHappy(records);
        agent.note(`The developer ran the happy flow on ${r.summary.records} records: ${r.summary.sent} sent, ${r.summary.failed} failed, ${r.summary.skipped} skipped.`);
        return json(200, state());
      }
      if (req.method === 'POST' && url.pathname.startsWith('/api/library/')) {
        const body = await read();
        const what = url.pathname.slice('/api/library/'.length);
        if (what === 'connector') { const c = library.addConnector(body); tell(`You added ${c.name} to the connector library.`); }
        else if (what === 'mapping') { project.saveTeamMapping(); tell('You saved this mapping as the team\'s mapping for the route. It is used every time this route is chosen.'); }
        else if (what === 'mapping/remove') { project.removeTeamMapping(); tell('You removed the team\'s mapping for this route; the library\'s automatic mapping is back.'); }
        else if (what === 'connector/remove') library.removeConnector(body.id);
        else if (what === 'skill') {
          const s = library.addSkill(body);
          project.setRoute({ skills: project.state.route.skills.concat(s.id) });
          tell(`You added the skill "${s.name}" and switched it on.`);
        } else if (what === 'skill/remove') library.removeSkill(body.id);
        else return json(404, { error: 'Not found' });
        return json(200, { ...state(), library: library.publicView() });
      }
      if (req.method === 'POST' && url.pathname === '/api/tool') {
        const { name, input, origin } = await read();
        const fromForm = origin === 'form';
        const allowed = fromForm ? FORM_TOOLS.has(name) : mode === 'browser' ? toolDefinitions.some((t) => t.name === name) : DIRECT_TOOLS.has(name);
        if (!allowed) return json(400, { error: mode === 'browser' && !fromForm ? `Unknown tool ${name}` : 'This action is not available as a button' });
        const out = await runTool(project, name, input);
        if (fromForm) tell(formEvent(name, input || {}, out));
        else if (mode === 'browser') agent.log.push({ role: 'tool', text: out && out.error ? `${name} failed: ${out.error}` : `${name} done`, tools: [name] });
        if (out && out.error) return json(200, { ...state(), toolError: out.error, toolResult: out });
        return json(200, { ...state(), toolResult: out });
      }
      if (req.method === 'POST' && url.pathname === '/api/reset') {
        project.reset(); agent.reset(); clearSecrets();
        return json(200, state());
      }
      json(404, { error: 'Not found' });
    } catch (e) {
      json(400, { error: e.message });
    }
  }

  return { server: http.createServer((req, res) => { handle(req, res); }), project, agent, library };
}

if (require.main === module) {
  const port = Number(process.env.PORT) || 4300;
  const { server } = createServer();
  server.listen(port, '127.0.0.1', () => {
    console.log(`NEO Integration Assistant: http://127.0.0.1:${port}`);
    if (!process.env.ANTHROPIC_API_KEY) console.log('Browser assistant mode: no ANTHROPIC_API_KEY, so open this page in Chrome and let Claude in Chrome be the assistant.');
  });
}

module.exports = { createServer };
