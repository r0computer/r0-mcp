// The program as an MCP client starts it, with the real r0 client, against an r0 gateway in demo mode:
//   R0_TEST_API=http://127.0.0.1:14175/api node --test test/*.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';

const api = process.env.R0_TEST_API, bin = fileURLToPath(new URL('../bin/r0-mcp.mjs', import.meta.url));
async function start(ctx, env, opts) {
  const t = new StdioClientTransport({ command: process.execPath, args: [bin], env: { PATH: process.env.PATH, HOME: process.env.HOME, ...env }, stderr: 'pipe' });
  let err = ''; t.stderr.on('data', (d) => { err += d; });
  const c = new Client({ name: 'test', version: '1' }, opts); ctx.after(() => c.close()); await c.connect(t);
  return { c, err: () => err, call: async (name, args = {}) => { const r = await c.callTool({ name, arguments: args }); return { ...r, text: r.content.map((x) => x.text).join('\n') }; } };
}
test('starts, answers, and its receipt checks out', { skip: !api, timeout: 60_000 }, async (ctx) => {
  const s = await start(ctx, { R0_API: api });
  assert.equal(s.c.getServerVersion().name, 'r0');
  const models = await s.call('list_models'); assert.ok(!models.isError, models.text);
  const id = models.text.split('\n')[1].split(' ')[0];
  const v = await s.call('list_models', { model: id }); assert.match(v.text, /PASS/);
  const a = await s.call('ask', { prompt: 'Say hello', model: id }); assert.ok(!a.isError, a.text);
  const hash = a.text.match(/Receipt (0x[0-9a-f]{64})/)[1], r = await s.call('check_receipt', { receipt: hash });
  assert.match(r.text, /PASS/); assert.ok(!/FAIL/.test(r.text), r.text);
  console.log(v.text + '\n---\n' + a.text + '\n---\n' + r.text + '\n---\n' + s.err());
  const bad = await s.call('ask', { prompt: 'x', model: 'no/such' }); assert.equal(bad.isError, true); console.log(bad.text);
});
// R0_TEST_CODE: a credit code made for this run (tools/make-code.sh on the r0 server); claimed once into a new file
test('a credit code pays (R0_CODE)', { skip: !api || !process.env.R0_TEST_CODE, timeout: 60_000 }, async (ctx) => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'r0-mcp-code-')), 'credits.json');
  const s = await start(ctx, { R0_API: api, R0_CODE: process.env.R0_TEST_CODE, R0_CREDITS_FILE: file });
  const a = await s.call('ask', { prompt: 'Say hello' }); assert.ok(!a.isError, a.text + s.err());
  assert.ok(JSON.stringify(JSON.parse(fs.readFileSync(file, 'utf8'))).length > 50, 'the rest of the credits are kept in the file');
  assert.ok(!s.err().includes(process.env.R0_TEST_CODE.slice(4, 12)), 'the code is never printed');
});
test('r0 not reachable: the server starts and each tool says so', { timeout: 30_000 }, async (ctx) => {
  const s = await start(ctx, { R0_API: 'http://127.0.0.1:9' });
  for (const [n, a] of [['list_models', {}], ['ask', { prompt: 'x' }]]) { const r = await s.call(n, a); assert.equal(r.isError, true); assert.match(r.text, /r0 could not/); }
});
