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
  // NIGHT-46c: Base mainnet node set apart from the Base Sepolia one
  assert.deepEqual(readConfig({ R0_RPC: 'https://sep.example/', R0_RPC_BASE: 'https://base.example' }).client, { free: true, rpc: 'https://sep.example', rpcBase: 'https://base.example' });
  assert.deepEqual(readConfig({ R0_RPC_BASE: 'https://base.example' }).notes, []);
  assert.throws(() => readConfig({ R0_RPC_BASE: 'http://base.example' }), /R0_RPC_BASE must start with https/);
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
  assert.ok(!down.text(d).includes('R0_CODE'));
  // NIGHT-4a: free credits used up: where a code or a wallet goes in an MCP client.
  const free = await connect(fake({ create: async () => { throw new R0Error("Today's free credits are used up. They reset at 00:00 UTC. You can also use a code or buy credits. Nothing was sent. To go on now, pass the `code` option (a credit code, r0c-...) or a Base Sepolia test `privateKey` instead of `free: true`: https://docs.r0.computer/build.html#options", 'r0_error', 429); } }).r0);
  const ft = free.text(await free.call('ask', { prompt: 'x' })); assert.ok(!ft.includes('privateKey'), ft);
  assert.match(ft, /used up\..*Nothing was sent\. To go on now, put a credit code \(R0_CODE=r0c-.*R0_PRIVATE_KEY_FILE.*"env" block.*mcp\.html#settings$/);
  const cut = await connect(fake({ create: async () => ({ model: 'm', choices: [{ message: { content: 'a' }, finish_reason: 'length' }], r0: { verification: { state: 'degraded' } } }) }).r0);
  assert.match(cut.text(await cut.call('ask', { prompt: 'x' })), /partly verified.*cut off.*No receipt/);
});
test('NIGHT-4ah: a model r0 does not list is named with the closest listed ids, in ask and in list_models', async () => {
  // the SDK's words for it (chat and models.verify alike)
  const gone = (m) => { throw new R0Error(`r0 does not list that model now: r0 lists only models whose enclave passed its attestation check. See GET /v1/models (r0.models.list() in the SDK).${m === 'qwen3.6' ? ' Did you mean Qwen/Qwen3.6-35B-A3B-FP8 or chutes/Qwen/Qwen3.6-27B-TEE?' : ''}`, 'invalid_request_error', 404, 'model_not_found'); };
  const f = fake({ create: async (p) => gone(p.model) }); f.r0.models.verify = async (m) => gone(m);
  const { call, text } = await connect(f.r0);
  for (const r of [await call('ask', { prompt: 'x', model: 'qwen3.6' }), await call('list_models', { model: 'qwen3.6' })]) {
    assert.equal(r.isError, true);
    assert.equal(text(r), 'r0 does not list that model now: it lists only models whose enclave passed its attestation check. Did you mean Qwen/Qwen3.6-35B-A3B-FP8 or chutes/Qwen/Qwen3.6-27B-TEE? list_models shows them all. Nothing was sent.');
  }
  const none = text(await call('list_models', { model: 'claude-opus' })); assert.doesNotMatch(none, /Did you mean|GET \/v1|SDK/); assert.match(none, /^r0 does not list that model now/);
});
test('APP-words: the server instructions name a hardware enclave, not sealed hardware', () => {
  assert.doesNotMatch(fs.readFileSync(new URL('../src/server.mjs', import.meta.url), 'utf8'), /sealed/i);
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
test('NIGHT-4a: the README pins the current version in its example', () => {
  const readme = fs.readFileSync(new URL('../README.md', import.meta.url), 'utf8');
  assert.deepEqual([...readme.matchAll(/@r0computer\/mcp@(\d+\.\d+\.\d+)/g)].map((m) => m[1]), [pkg.version]);
});
test('package.json and the registry entry agree', () => {
  assert.equal(entry.name, pkg.mcpName); assert.equal(entry.version, pkg.version); assert.equal(entry.packages[0].version, pkg.version); assert.equal(entry.packages[0].identifier, pkg.name);
  assert.ok(entry.description.length <= 100); for (const v of entry.packages[0].environmentVariables) assert.doesNotThrow(() => readConfig({ [v.name]: '' }));
  for (const v of Object.values(pkg.dependencies)) assert.match(v, /^\d+\.\d+\.\d+$/);
});

test('X402-live: paid tools only with a test wallet key; each says what it paid and what was checked', async () => {
  const pay = { network: 'eip155:84532', testNetwork: true, tx: '0x' + 'aa'.repeat(32) };
  const calls = [];
  const { r0 } = fake();
  r0.paid = {
    check: async (m) => { calls.push(['check', m]); return { result: { check: { input: { model: m, provider: 'p' }, result: { state: 'verified', passed: 12, warnings: 0, notChecked: 4, failed: 0 }, checkedAt: 'now' } }, verdict: { ok: true, signature: true, mismatches: [] }, payment: pay }; },
    notary: async (h) => { calls.push(['notary', h]); return { result: { note: { hash: h, receivedAt: 't', batchDue: 'soon', proofUrl: 'https://app.r0.computer/api/notary/proof?hash=' + h }, signature: {} }, status: { noteValid: true }, payment: pay }; },
    report: async (a) => { calls.push(['report', a]); return { result: { report: { text: 'A token.', facts: { block: 7 }, model: 'm', provider: 'p' }, receipt }, verdict: { ok: false }, payment: pay }; },
  };
  const free = await connect(r0);
  assert.deepEqual((await free.c.listTools()).tools.map((t) => t.name), ['ask', 'list_models', 'check_receipt']);
  const { c, call, text } = await connect(r0, { paid: true });
  const tools = (await c.listTools()).tools;
  assert.deepEqual(tools.map((t) => t.name), ['ask', 'list_models', 'check_receipt', 'buy_check', 'notarize', 'chain_report']);
  for (const t of tools.slice(3)) { assert.match(t.description, /test USDC on Base Sepolia/); assert.equal(t.annotations.readOnlyHint, false); }
  assert.match(text(await call('buy_check', { model: 'm/one' })), /verified \(12 passed[^]*same outcome[^]*transaction 0xaa/);
  const h = '0x' + 'cd'.repeat(32);
  assert.match(text(await call('notarize', { hash: h })), /signature valid; batch on Base due about soon/);
  assert.equal((await call('notarize', { hash: '0x12' })).isError, true);
  const rep = await call('chain_report', { address: '0x' + '22'.repeat(20) });
  assert.equal(rep.isError, true); assert.match(text(rep), /does NOT check out/);
  assert.deepEqual(calls.map((x) => x[0]), ['check', 'notary', 'report']);
});

test('X402-mainnet: R0_NETWORK=base only with a wallet key; then ask and every paid tool say real USDC on Base before they are called', async () => {
  assert.equal(readConfig({ R0_PRIVATE_KEY: KEY }).client.network, undefined);
  assert.equal(readConfig({ R0_PRIVATE_KEY: KEY, R0_NETWORK: 'base-sepolia' }).client.network, undefined);
  const m = readConfig({ R0_PRIVATE_KEY: KEY, R0_NETWORK: 'base' });
  assert.equal(m.client.network, 'base'); assert.match(m.how, /REAL USDC on Base \(mainnet\)/); assert.deepEqual(m.notes, []);
  new R0(m.client); // the client accepts it
  for (const bad of [{ R0_PRIVATE_KEY: KEY, R0_NETWORK: 'mainnet' }, { R0_NETWORK: 'base' }, { R0_CODE: 'r0c-ABCDEFGHJKMNPQRSTVWXYZ2345', R0_NETWORK: 'base' }]) assert.throws(() => readConfig(bad), ConfigError);
  const { r0 } = fake();
  const pay = { network: 'eip155:8453', testNetwork: false, tx: '0x' + 'bb'.repeat(32) };
  r0.paid = { notary: async (h) => ({ result: { note: { hash: h, receivedAt: 't', batchDue: 'soon', proofUrl: 'u' }, signature: {} }, status: { noteValid: true }, payment: pay }), check: async () => { throw new Error('x'); }, report: async () => { throw new Error('x'); } };
  let spent = 0; const spend = { spent: () => spent, add: (u) => { spent += u; } };
  const { c, call, text } = await connect(r0, { paid: 'main', spend, maxUsd: 0.015 });
  const tools = (await c.listTools()).tools;
  const ask = tools.find((t) => t.name === 'ask');
  assert.match(ask.title, /real USDC on Base/); assert.match(ask.description, /REAL USDC on Base \(mainnet\)[^]*real money/);
  for (const t of tools.slice(3)) { assert.match(t.title, /real USDC on Base\)$/); assert.match(t.description, /REAL USDC on Base \(mainnet\): real money/); assert.doesNotMatch(t.title + t.description, /test USDC/); }
  assert.match(text(await call('notarize', { hash: '0x' + 'cd'.repeat(32) })), /Paid with real USDC on Base, transaction 0xbb/);
  // the local daily cap: 0.01 spent, the next 0.01 would pass 0.015, so it is refused before anything is signed
  let paidCalls = 0; const n0 = r0.paid.notary; r0.paid.notary = async (h) => { paidCalls++; return n0(h); };
  const over = await call('notarize', { hash: '0x' + 'ce'.repeat(32) });
  assert.equal(over.isError, true); assert.match(text(over), /at most 0\.015 USD of real USDC per UTC day[^]*Nothing was signed/);
  assert.equal(paidCalls, 0); assert.equal(spent, 0.01);
  assert.equal(readConfig({ R0_PRIVATE_KEY: KEY, R0_NETWORK: 'base' }).maxUsd, 1);
  assert.equal(readConfig({ R0_PRIVATE_KEY: KEY, R0_NETWORK: 'base', R0_MAX_USD_PER_DAY: '0.2' }).maxUsd, 0.2);
  assert.throws(() => readConfig({ R0_PRIVATE_KEY: KEY, R0_NETWORK: 'base', R0_MAX_USD_PER_DAY: 'lots' }), ConfigError);
  // test mode keeps its labels, and ask says nothing about real money there
  const t = await connect(r0, { paid: 'test', spend: { spent: () => 99, add: () => { throw new Error('test mode must not count'); } } });
  const tt = (await t.c.listTools()).tools;
  assert.doesNotMatch(tt.find((x) => x.name === 'ask').description, /REAL/);
  for (const x of tt.slice(3)) assert.match(x.title, /test USDC\)$/);
});
test('NIGHT-4ai: max_tokens says the reasoning counts; an empty answer cut at the limit says why and what to do', async () => {
  const { r0 } = fake({ create: () => ({ model: 'm/one', choices: [{ message: { content: '' }, finish_reason: 'length' }], r0: { verification: { state: 'verified', provider: 'p' }, receipt } }) });
  const { c, call, text } = await connect(r0);
  const ask = (await c.listTools()).tools.find((t) => t.name === 'ask');
  assert.match(ask.inputSchema.properties.max_tokens.description, /reasoning/);
  const t = text(await call('ask', { prompt: 'hi', max_tokens: 30 }));
  assert.match(t, /no answer/i); assert.match(t, /hidden reasoning/); assert.match(t, /without max_tokens, or with 1000 or more/);
});
