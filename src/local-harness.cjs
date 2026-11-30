'use strict';

const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');
const {digest} = require('./acceptance.cjs');
const temporaryDirectories = require('./temp-dirs.cjs');

function compactSchema(schema) {
  const definitions = {};
  function visit(value) {
    if (Array.isArray(value)) return value.map(visit);
    if (!value || typeof value !== 'object') return value;
    if (Array.isArray(value.enum) && value.enum.length > 1) {
      const id = `choice_${digest([value.type, value.enum])}`;
      definitions[id] = {type: value.type, enum: value.enum};
      const siblings = Object.fromEntries(Object.entries(value).filter(([key]) => !['type', 'enum'].includes(key))
        .map(([key, item]) => [key, visit(item)]));
      // Strict structured-output validators reject any keyword beside a `$ref`, so a described choice
      // wraps its reference in a single-branch `anyOf` that carries the siblings instead.
      const reference = {$ref: `#/$defs/${id}`};
      return Object.keys(siblings).length ? {...siblings, anyOf: [reference]} : reference;
    }
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, visit(item)]));
  }
  const result = visit(schema);
  return Object.keys(definitions).length ? {...result, $defs: definitions} : result;
}

// Keep the last `limit` UTF-16 code units without starting on the low half of a
// surrogate pair, so a diagnostic tail never begins inside a code point.
function boundedTail(text, limit = 2000) {
  const tail = text.slice(-limit);
  return /^[\uDC00-\uDFFF]/.test(tail) ? tail.slice(1) : tail;
}

function invoke(program, args, options) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const child = cp.spawn(program, args, {...options, stdio: ['pipe', 'pipe', 'pipe']});
    let stdout = ''; let stderr = '';
    const timeoutMs = options.timeoutMs || 300000;
    const maxCharacters = options.maxBytes || 3000000;
    const killReasons = new Set();
    const kill = reason => {killReasons.add(reason); child.kill('SIGKILL');};
    const timer = setTimeout(() => kill('native_timeout'), timeoutMs);
    // Decode across stream chunks: a chunk may end within a UTF-8 character.
    child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
    child.stdout.on('data', chunk => {stdout += chunk; if (stdout.length > maxCharacters) kill('native_output_limit');});
    child.stderr.on('data', chunk => {stderr = boundedTail(stderr + chunk);});
    child.on('error', error => {clearTimeout(timer); reject(error);});
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      if (code !== 0) {
        const diagnostic = {program, exit_code: code, signal, stderr, stdout_tail: boundedTail(stdout),
          stdout_characters: stdout.length, stdout_bytes: Buffer.byteLength(stdout), stdout_digest: digest(stdout),
          elapsed_ms: Date.now() - started, controller_kill_reasons: [...killReasons],
          timeout_ms: timeoutMs, max_characters: maxCharacters};
        reject(Object.assign(new Error(`Local harness failed (${code}); diagnostic digest ${digest(diagnostic)}`),
          {harnessDiagnostic: diagnostic}));
      }
      else resolve(stdout);
    });
    child.stdin.on('error', () => {});
    child.stdin.end(options.input);
  });
}

const HARNESSES = ['codex', 'claude'];

// Every entry point validates the harness name with this before it records anything, so a mistyped
// value can never consume a review attempt or leave behind a negative review.
function assertHarness(harness) {
  if (!HARNESSES.includes(harness)) throw new Error(`Unsupported --harness ${JSON.stringify(harness)}. Supported authenticated harnesses: ${HARNESSES.join(', ')}`);
}

async function askHarness({harness, role, phase, schema, prompt, execute = invoke}) {
  assertHarness(harness);
  if (harness === 'codex' && prompt.length > 1048576) throw new Error('Local Codex input exceeds its 1048576-character transport limit; preserve and inspect the complete evidence without truncation');
  const directory = temporaryDirectories.create('clouseau-harness-');
  try {
    const schemaPath = path.join(directory, 'schema.json');
    const resultPath = path.join(directory, 'result.json');
    const outputSchema = compactSchema(schema);
    fs.writeFileSync(schemaPath, JSON.stringify(outputSchema));
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
      !/(?:KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL)/i.test(key)));
    // Authentication remains in the harness's normal account store. No CI
    // provider credential or receipt signing material is passed to its process.
    const args = harness === 'codex' ? ['exec', '--sandbox', 'read-only', '--ephemeral',
      '--skip-git-repo-check', '--ignore-user-config', '--ignore-rules', '--json', '--output-schema', schemaPath,
      '--disable', 'shell_tool', '--disable', 'unified_exec', '--disable', 'apps', '--disable', 'plugins',
      '--disable', 'hooks', '--disable', 'code_mode_host', '--disable', 'computer_use', '--disable', 'browser_use',
      '--disable', 'in_app_browser', '--disable', 'view_image', '--enable', 'skip_host_skill_discovery',
      '-c', 'web_search="disabled"',
      '--output-last-message', resultPath, '-C', directory, '-'] :
      ['-p', '--output-format', 'json', '--json-schema', JSON.stringify(outputSchema), '--tools', '',
        '--no-session-persistence', '--setting-sources', '', '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}'];
    const raw = await execute(harness, args, {cwd: directory, env, input: prompt});
    let value; let session;
    if (harness === 'codex') {
      value = JSON.parse(fs.readFileSync(resultPath, 'utf8'));
      const events = raw.trim().split('\n').map(line => JSON.parse(line));
      if (events.some(event => event.item && !['reasoning', 'agent_message', 'error'].includes(event.item.type))) {
        const types = [...new Set(events.filter(event => event.item).map(event => String(event.item.type).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 80)))];
        throw new Error(`Local reviewer used a tool instead of the immutable evidence protocol (${types.join(', ')})`);
      }
      session = events.find(event => event.type === 'thread.started')?.thread_id;
      if (events.at(-1).type !== 'turn.completed') throw new Error('Harness returned no completed structured result or session identity');
    } else {
      const response = JSON.parse(raw);
      value = response.structured_output;
      session = response.session_id;
    }
    if (!value || typeof session !== 'string' || !session.length) throw new Error('Harness returned no structured result or session identity');
    return {value, provenance: {harness, role, phase, session, request_digest: digest({schema: outputSchema, prompt}),
      response_digest: digest(value), transport_digest: digest(raw)}};
  } finally {temporaryDirectories.dispose(directory);}
}

module.exports = {boundedTail, compactSchema, invoke, HARNESSES, assertHarness, askHarness};
