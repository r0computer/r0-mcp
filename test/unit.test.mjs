// No network: a stand-in for the r0 client. The real client is used by test/stdio.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { R0, R0Error } from '@r0computer/sdk';
import { createServer, receiptBook } from '../src/server.mjs';
import { readConfig, ConfigError } from '../src/config.mjs';

const KEY = 'ab'.repeat(32), tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'r0mcp-'));
const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')), entry = JSON.parse(fs.readFileSync(new URL('../server.json', import.meta.url), 'utf8'));

test('settings: free by default, one way to pay, blank and placeholder values are ignored', () => {
  assert.deepEqual(readConfig({ PATH: '/bin' }).client, { free: true });
  assert.deepEqual(readConfig({ R0_PRIVATE_KEY_FILE: '', R0_CREDITS: '${R0_CREDITS}' }).client, { free: true });
  const k = readConfig({ R0_PRIVATE_KEY: KEY, R0_STRICT: '1' }).client;
  assert.equal(k.privateKey, '0x' + KEY); assert.equal(k.strict, true); assert.match(k.creditsFile, /mcp-credits\.json$/);
  assert.deepEqual(readConfig({ R0_CREDITS: 'a, b\nc' }).client.credits, ['a', 'b', 'c']);
  assert.deepEqual(readConfig({ R0_CREDITS_FILE: '~/c.json' }).client, { credits: true, creditsFile: path.join(os.homedir(), 'c.json') });
  assert.throws(() => readConfig({ R0_PRIVATE_KEY: KEY, R0_CREDITS: 'a' }), /only one/);
  for (const bad of [{ R0_API: 'http://example.com' }, { R0_RELAY_URL: 'x' }, { R0_STRICT: 'maybe' }, { R0_PRIVATE_KEY_FILE: '/no/such' }]) assert.throws(() => readConfig(bad), ConfigError);
  assert.deepEqual(readConfig({ R0_STRIKT: '1' }).notes, ['unknown setting R0_STRIKT ignored']);
  for (const c of [{}, { R0_PRIVATE_KEY: KEY }, { R0_CREDITS_FILE: '/tmp/x' }]) new R0(readConfig(c).client); // the client accepts them
});
test('settings: R0_CODE claims a credit code into the credits file; a malformed code is refused without repeating it', () => {
  const c = readConfig({ R0_CODE: 'r0c-ABCDEFGHJKMNPQRSTVWXYZ2345' });
  assert.equal(c.client.code, 'r0c-ABCDEFGHJKMNPQRSTVWXYZ2345'); assert.match(c.client.creditsFile, /mcp-credits\.json$/); assert.match(c.how, /code/);
  new R0(c.client);
  assert.throws(() => readConfig({ R0_CODE: 'r0c-ABCDEFGHJKMNPQRSTVWXYZ2345', R0_PRIVATE_KEY: KEY }), /only one/);
  assert.throws(() => readConfig({ R0_CODE: 'SECRETVALUE' }), (e) => e instanceof ConfigError && !e.message.includes('SECRET'));
});
test('settings: a wrong key is never repeated; an open key file is pointed out', () => {
  assert.throws(() => readConfig({ R0_PRIVATE_KEY: 'SECRETVALUE' }), (e) => e instanceof ConfigError && !e.message.includes('SECRET'));
  const f = path.join(tmp(), 'k'); fs.writeFileSync(f, KEY + '\n'); fs.chmodSync(f, 0o644);
  const c = readConfig({ R0_PRIVATE_KEY_FILE: f });
  assert.equal(c.client.privateKey, '0x' + KEY); assert.match(c.notes[0], /chmod 600/); assert.ok(!JSON.stringify(c.notes).includes(KEY));
});

const receipt = { receiptHash: '0x' + '1f'.repeat(32), core: { kind: 'r0-answer-receipt' }, content: { messages: [], answer: 'Four.' } };
function fake(over = {}) {
  const seen = [];
  return { seen, r0: {
    chat: { completions: { create: async (p, o) => { seen.push({ p, o }); return over.create ? over.create(p, o) : { model: 'm/one', choices: [{ message: { content: 'Four.' }, finish_reason: 'stop' }], r0: { verification: { state: 'verified', provider: 'p' }, receipt } }; } } },
    models: { list: async () => ({ data: [{ id: 'm/one', owned_by: 'p', r0: { credits: 1, context: 32768 } }] }), verify: async () => ({ state: over.state ?? 'verified', provider: 'p', verifiedAt: 'now', checks: [{ label: 'Chip signature', status: over.state === 'failed' ? 'fail' : 'pass', detail: 'x' }] }) },
    receipts: { verify: async (r) => ({ ok: r.receiptHash === receipt.receiptHash, checks: [{ label: 'Hash', status: r.receiptHash === receipt.receiptHash ? 'pass' : 'fail' }] }) },
  } };
}
async function connect(r0, o = {}) {
  const [a, b] = InMemoryTransport.createLinkedPair(), log = [];
  await createServer({ r0, version: '0', log: (l) => log.push(l), ...o }).connect(a);
  const c = new Client({ name: 't', version: '1' }); await c.connect(b);
  return { c, log, call: (name, args = {}, opt) => c.callTool({ name, arguments: args }, opt), text: (r) => r.content.map((x) => x.text).join('\n') };
}

test('three tools; ask returns the answer, the state and the receipt hash, and check_receipt takes that hash', async () => {
  const { r0, seen } = fake(), { c, call, text, log } = await connect(r0);
  assert.deepEqual((await c.listTools()).tools.map((t) => t.name), ['ask', 'list_models', 'check_receipt']);
  const r = await call('ask', { prompt: '2+2? PRIVATEWORD', system: 'Be brief.' });
  assert.equal(r.content[0].text, 'Four.'); assert.match(r.content[1].text, /enclave verified at p/); assert.ok(r.content[1].text.includes(receipt.receiptHash)); assert.equal(r.content.length, 2);
  assert.deepEqual(seen[0].p.messages.map((m) => m.role), ['system', 'user']);
  assert.deepEqual(JSON.parse((await call('ask', { prompt: 'x', full_receipt: true })).content[2].text), receipt);
  for (const x of [receipt.receiptHash, JSON.stringify(receipt), receipt]) assert.match(text(await call('check_receipt', { receipt: x })), /^The receipt checks out/);
  for (const x of ['0x' + '00'.repeat(32), '{', { receiptHash: '0x1' }]) assert.equal((await call('check_receipt', { receipt: x })).isError, true);
  assert.ok(!log.join().includes('PRIVATEWORD'));
  assert.match(text(await call('list_models')), /m\/one {2}\(p, 1 credit, 33k context\)/);
  assert.match(text(await call('list_models', { model: 'm/one' })), /PASS {2}Chip signature/);
});
test('a failed check says that nothing was sent; other errors say so plainly; a cut answer is marked', async () => {
  const no = await connect(fake({ state: 'failed', create: async () => { throw new R0Error('not sent: failed checks: Chip signature', 'r0_verification_failed', 503); } }).r0);
  const r = await no.call('ask', { prompt: 'x' }); assert.equal(r.isError, true); assert.match(no.text(r), /^Nothing was sent\. .*Chip signature/);
  const v = await no.call('list_models', { model: 'm' }); assert.equal(v.isError, true); assert.match(no.text(v), /NOT verified[\s\S]*FAIL/);
  const down = await connect(fake({ create: async () => { throw new R0Error('r0 could not be reached', 'r0_error'); } }).r0);
  const d = await down.call('ask', { prompt: 'x' }); assert.equal(d.isError, true); assert.ok(!down.text(d).includes('Nothing was sent'));
  const cut = await connect(fake({ create: async () => ({ model: 'm', choices: [{ message: { content: 'a' }, finish_reason: 'length' }], r0: { verification: { state: 'degraded' } } }) }).r0);
  assert.match(cut.text(await cut.call('ask', { prompt: 'x' })), /partly verified.*cut off.*No receipt/);
});
test('empty prompts are refused and stopping a call stops the request', async () => {
  let stopped = false;
  const { r0, seen } = fake({ create: (_p, o) => new Promise((_, no) => o.signal.addEventListener('abort', () => { stopped = true; no(new Error('stopped')); })) });
  const { call } = await connect(r0);
  for (const a of [{}, { prompt: '  ' }, { prompt: 'x', max_tokens: 0 }]) assert.ok((await call('ask', a).catch(() => ({ isError: true }))).isError);
  assert.equal(seen.length, 0);
  const ac = new AbortController(), p = call('ask', { prompt: 'x' }, { signal: ac.signal }).catch(() => {});
  setTimeout(() => ac.abort(), 50); await p; await new Promise((r) => setTimeout(r, 50));
  assert.equal(stopped, true);
});
test('receipts reach the disk only when a folder is set, privately, and are found again after a restart', async () => {
  const dir = path.join(tmp(), 'r'), a = receiptBook(dir), f = a.put(receipt);
  if (process.platform !== 'win32') assert.equal(fs.statSync(f).mode & 0o777, 0o600);
  assert.deepEqual(receiptBook(dir).get(receipt.receiptHash), receipt);
  assert.equal(receiptBook().put(receipt), undefined); assert.equal(receiptBook().get(receipt.receiptHash), undefined);
  assert.equal(a.put({ receiptHash: '../../x' }), undefined);
});
test('package.json and the registry entry agree', () => {
  assert.equal(entry.name, pkg.mcpName); assert.equal(entry.version, pkg.version); assert.equal(entry.packages[0].version, pkg.version); assert.equal(entry.packages[0].identifier, pkg.name);
  assert.ok(entry.description.length <= 100); for (const v of entry.packages[0].environmentVariables) assert.doesNotThrow(() => readConfig({ [v.name]: '' }));
  for (const v of Object.values(pkg.dependencies)) assert.match(v, /^\d+\.\d+\.\d+$/);
});
