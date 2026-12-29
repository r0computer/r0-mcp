import os from 'node:os';
// The three tools. Everything that protects the text happens in @r0computer/sdk, in this process: it checks the model's
// enclave and r0's public key log, encrypts the question to the enclave, and sends nothing when a check fails.
import fs from 'node:fs';
import path from 'node:path';
import { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';

const HASH = /^0x[0-9a-f]{64}$/;
const KEEP = 100; // receipts kept in memory
const text = (t) => ({ type: 'text', text: t });
const ok = (...t) => ({ content: t.map(text) });
const failed = (t) => ({ content: [text(t)], isError: true });
const STATE = { verified: 'enclave verified', degraded: 'enclave partly verified', failed: 'NOT verified', demo: 'DEMO, a simulated enclave' };
const MARK = { pass: 'PASS', fail: 'FAIL', warn: 'NOTE', skip: 'SKIPPED' };
const lines = (checks) => checks.map((c) => `${MARK[c.status] ?? c.status}  ${c.label}${c.status !== 'pass' && c.detail ? `: ${c.detail}` : ''}`).join('\n');
const why = (e) => (e?.type === 'r0_verification_failed'
  ? `Nothing was sent. A check did not pass: ${e.message.replace(/^not sent: /, '')}`
  : e?.code === 'model_not_found' ? notListed(e.message)
  : `r0 could not do this: ${e?.status === 429 ? String(e.message).replace(SDK_HINT, '') + FREE_HINT : e?.message ?? 'unknown error'}`);
/** NIGHT-4ah: a model id r0 does not list (the SDK's model_not_found), with the closest listed ids it names. */
export const notListed = (m) => {
  const near = /Did you mean (.+)\?$/.exec(String(m))?.[1];
  return `r0 does not list that model now: it lists only models whose enclave passed its attestation check.${near ? ` Did you mean ${near}?` : ''} list_models shows them all. Nothing was sent.`;
};
const SDK_HINT = / To go on now, pass the `code` option[^]*$/; // the SDK's own words name its options, not this server's settings
/** NIGHT-4a: the free tier's words say "use a code or buy credits"; here is where that goes in an MCP client. */
export const FREE_HINT = ' To go on now, put a credit code (R0_CODE=r0c-...) or a Base Sepolia test wallet key file (R0_PRIVATE_KEY_FILE) in the "env" block of this server in your MCP client\'s settings, then restart the client: https://docs.r0.computer/mcp.html#settings';

/** Receipts of this session, and in a folder if one is set. They hold the conversation, so the folder is opt-in. */
export function receiptBook(dir) {
  const mem = new Map();
  return {
    put(r) {
      if (!HASH.test(r.receiptHash)) return undefined;
      mem.set(r.receiptHash, r);
      if (mem.size > KEEP) mem.delete(mem.keys().next().value);
      if (!dir) return undefined;
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      const f = path.join(dir, `r0-receipt-${r.receiptHash.slice(2)}.json`);
      fs.writeFileSync(f, JSON.stringify(r, null, 1), { mode: 0o600 });
      return f;
    },
    get(hash) {
      const r = mem.get(hash);
      if (r || !dir) return r;
      try { return JSON.parse(fs.readFileSync(path.join(dir, `r0-receipt-${hash.slice(2)}.json`), 'utf8')); } catch { return undefined; }
    },
  };
}

/** An MCP server around an r0 client (`new R0(...)` from @r0computer/sdk). */
/** Review: what the paid tools spent in real USDC today, kept in a small file (mode 600). */
export function spendBook(file = path.join(os.homedir(), '.r0', 'mcp-real-usd.json')) {
  const day = () => new Date().toISOString().slice(0, 10);
  const read = () => { try { const j = JSON.parse(fs.readFileSync(file, 'utf8')); return j.day === day() ? Number(j.usd) || 0 : 0; } catch { return 0; } };
  return { spent: read, add(usd) { const v = Math.round((read() + usd) * 1e6) / 1e6; fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 }); fs.writeFileSync(file, JSON.stringify({ day: day(), usd: v }), { mode: 0o600 }); } };
}
export function createServer({ r0, version, receipts = receiptBook(), model: preset, log = () => {}, paid = false, maxUsd = 1, spend = spendBook() }) {
  const server = new McpServer(
    { name: 'r0', title: 'r0: verifiable privacy for AI', version, websiteUrl: 'https://docs.r0.computer/mcp.html' },
    { instructions: 'ask sends a prompt to an open model in a hardware enclave that is checked on this computer first; the prompt is encrypted to that enclave. list_models shows the models and can run a fresh check of one. check_receipt checks the signed receipt of an answer.' });
  const tool = (name, config, run) => server.registerTool(name, config, async (args, ctx) => {
    const t0 = Date.now();
    let res;
    try { res = await run(args, ctx?.mcpReq?.signal); } catch (e) { res = failed(why(e)); }
    log(`${name} ${res.isError ? 'failed' : 'ok'} ${Date.now() - t0} ms`); // never the prompt, the answer or an error text
    return res;
  });

  // X402-mainnet: with a wallet on Base mainnet, ask buys its credit packs with real USDC; it says so before it is called
  const REAL = paid === 'main' ? ' When the credits run out, it buys a pack with REAL USDC on Base (mainnet) from the wallet set for this server (0.10 USDC for 100 credits): real money.' : '';
  tool('ask', {
    title: paid === 'main' ? 'Ask an open model in verified hardware (pays with real USDC on Base)' : 'Ask an open model in verified hardware',
    description: 'Sends a prompt to an open AI model that runs in a hardware enclave (Intel TDX or AMD SEV-SNP with NVIDIA confidential GPUs). This computer first checks the enclave\'s hardware report, then encrypts the prompt to it; r0 and the hardware\'s operator cannot read it. Nothing is sent if a check fails. The model sees only what is in this call: no earlier messages, no files. Returns the answer and the hash of its signed receipt.' + REAL,
    inputSchema: z.object({
      prompt: z.string().trim().min(1).max(400_000).describe('The full question, with all the context the model needs.'),
      model: z.string().min(1).max(200).optional().describe(`A model id from list_models. Default: ${preset ?? 'the cheapest one'}.`),
      system: z.string().max(100_000).optional().describe('Instructions for the model.'),
      max_tokens: z.number().int().positive().max(1_000_000).optional().describe('Most tokens the model may write, its hidden reasoning included: reasoning models use several hundred before the answer, so under about 1000 can leave no answer. Leave it out unless you need a limit.'),
      full_receipt: z.boolean().optional().describe('Also return the whole receipt as JSON (about 13,000 characters plus the conversation). Usually not needed: check_receipt takes the hash.'),
    }),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  }, async (a, signal) => {
    const res = await r0.chat.completions.create({
      model: a.model ?? preset, max_tokens: a.max_tokens,
      messages: [...(a.system?.trim() ? [{ role: 'system', content: a.system }] : []), { role: 'user', content: a.prompt }],
    }, { signal });
    const { verification: v, receipt } = res.r0;
    const c = res.choices[0], out = [c.message.content?.trim() || '(The model returned no text.)']; // a thinking model's text can start with blank lines
    let saved = '';
    if (receipt) { try { const f = receipts.put(receipt); if (f) saved = ` Saved to ${f}.`; } catch { saved = ' It could not be saved to R0_RECEIPTS_DIR.'; } }
    out.push([
      `r0: ${res.model}, ${STATE[v.state] ?? v.state}${v.provider ? ` at ${v.provider}` : ''}.`,
      c.finish_reason === 'length' ? (c.message.content?.trim() ? ' The answer was cut off at the length limit (max_tokens).' : ' No answer: the model spent max_tokens on its hidden reasoning and was cut off before answering. Ask again without max_tokens, or with 1000 or more.') : '',
      receipt ? ` Receipt ${receipt.receiptHash}.${saved}` : ` ${res.r0.receipt_note ?? 'No receipt came with this answer.'}`,
    ].join(''));
    if (receipt && a.full_receipt) out.push(JSON.stringify(receipt));
    return ok(...out);
  });

  tool('list_models', {
    title: 'List the models and check one',
    description: 'Without a model: lists the open models r0 offers, with price in credits and context size. r0\'s gateway lists a model only after its enclave passed the attestation check; ask checks it again on this computer. With a model: runs a fresh check of that enclave on this computer now and returns every result. Free, sends no text.',
    inputSchema: z.object({ model: z.string().min(1).max(200).optional().describe('A model id: check this one now.') }),
    annotations: { readOnlyHint: true, openWorldHint: true },
  }, async ({ model }) => {
    if (model) {
      const v = await r0.models.verify(model), t = `${model}: ${STATE[v.state] ?? v.state}${v.provider ? ` at ${v.provider}` : ''}, checked on this computer at ${v.verifiedAt}\n${lines(v.checks)}`;
      return v.state === 'failed' ? failed(t) : ok(t);
    }
    const { data } = await r0.models.list();
    if (!data.length) return ok('r0 lists no model right now: none passed its check in the last round.');
    return ok(`${data.length} models. Each passed the attestation check at r0's gateway; ask checks again on this computer before sending.\n`
      + data.map((m) => `${m.id}  (${m.owned_by}, ${m.r0.credits} credit${m.r0.credits === 1 ? '' : 's'}${m.r0.context ? `, ${Math.round(m.r0.context / 1000)}k context` : ''})`).join('\n'));
  });

  tool('check_receipt', {
    title: 'Check a receipt',
    description: 'Checks an r0 receipt on this computer: r0\'s signatures (classic and post-quantum), the enclave\'s signature, that the conversation matches, and its record on Base (Base Sepolia for receipts recorded until 2026-12-21). A new receipt is usually recorded onchain within a minute, so that one check may still be open.',
    inputSchema: z.object({ receipt: z.union([z.string().min(1).max(4_000_000), z.record(z.string(), z.unknown())]).describe('The receipt\'s hash (0x...) if it came from ask, or the whole receipt as JSON.') }),
    annotations: { readOnlyHint: true, openWorldHint: true },
  }, async ({ receipt }) => {
    let r = receipt;
    if (typeof r === 'string') {
      const s = r.trim();
      if (HASH.test(s.toLowerCase())) { r = receipts.get(s.toLowerCase()); if (!r) return failed('No receipt with this hash is known here. Receipts are kept until this server stops, or in R0_RECEIPTS_DIR if that is set. Give the whole receipt as JSON.'); } else {
        try { r = JSON.parse(s); } catch { return failed('Give the receipt\'s hash or its complete JSON.'); }
      }
    }
    const res = await r0.receipts.verify(r);
    const t = `${res.ok ? 'The receipt checks out.' : 'The receipt does NOT check out.'}\n${lines(res.checks)}${res.explorer ? `\n${res.explorer}` : ''}`;
    return res.ok ? ok(t) : failed(t);
  });
  // X402-live: r0's paid jobs, only when this server was given a test wallet key (R0_PRIVATE_KEY_FILE). Each call pays
  // once from that wallet with test USDC on Base Sepolia; the SDK checks the price and r0's address before signing and
  // checks the result after. MCP clients ask the user before each tool call.
  if (paid && r0.paid) {
    const main = paid === 'main', unit = main ? 'real USDC on Base' : 'test USDC';
    // review: in real-USDC mode a local daily cap (R0_MAX_USD_PER_DAY, default 1) refuses before anything is signed
    const budget = async (usd, go) => {
      if (main && spend.spent() + usd > maxUsd + 1e-9) return failed(`Not paid: this server may spend at most ${maxUsd} USD of real USDC per UTC day (R0_MAX_USD_PER_DAY); ${spend.spent()} spent today. Nothing was signed.`);
      const out = await go();
      if (main) try { spend.add(usd); } catch { /* the cap file could not be written */ }
      return out;
    };
    const PAID = main ? ' Paid once from the wallet set for this server, with REAL USDC on Base (mainnet): real money. r0 settles only a finished result; a refused one costs nothing.'
      : ' Paid once from the test wallet set for this server, with test USDC on Base Sepolia (test network). r0 settles only a finished result; a refused one costs nothing.';
    const paidLine = (p) => `Paid ${p.testNetwork ? 'with test USDC on Base Sepolia' : 'with real USDC on Base'}${p.tx ? `, transaction ${p.tx}` : ''}.`;
    tool('buy_check', {
      title: `Buy a signed check of a model's enclave (0.01 ${unit})`,
      description: 'Buys one machine check of an AI model\'s enclave from r0 (x402): every hardware check with its raw evidence, signed by r0, on a nonce made on this computer. Every check is then repeated here, offline, from that evidence.' + PAID,
      inputSchema: z.object({ model: z.string().min(1).max(200).describe('A model id from list_models.'), full: z.boolean().optional().describe('Also return the whole signed check as JSON (large: it holds the raw evidence).') }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    }, async ({ model, full }) => budget(0.01, async () => {
      const r = await r0.paid.check(model), c = r.result.check;
      const t = `${c.input.model} at ${c.input.provider}: ${c.result.state} (${c.result.passed} passed, ${c.result.warnings} warnings, ${c.result.notChecked} not checked, ${c.result.failed} failed), checked by r0 at ${c.checkedAt}.\n`
        + `${r.verdict.ok ? 'r0\'s signature is valid and every check repeated here gives the same outcome.' : `Do NOT rely on it: ${r.verdict.signature ? '' : 'the signature is not valid. '}${r.verdict.mismatches.join('; ')}`}\n${paidLine(r.payment)}`;
      return r.verdict.ok ? ok(t, ...(full ? [JSON.stringify(r.result)] : [])) : failed(t);
    }));
    tool('notarize', {
      title: `Timestamp a hash on Base (0.01 ${unit})`,
      description: 'Buys a timestamp for one 32-byte hash (for example the SHA-256 of a file, made on this side; only the hash is sent). Returns a note signed by r0 at once; the hash goes into r0\'s next batch on Base (usually within a minute), after which r0 verify-notary shows the transaction. It proves the hash existed by that time, not who made the work or that it is good.' + PAID,
      inputSchema: z.object({ hash: z.string().regex(/^0x[0-9a-fA-F]{64}$/).describe('0x and 64 hex characters.') }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    }, async ({ hash }) => budget(0.01, async () => {
      const r = await r0.paid.notary(hash), n = r.result.note;
      const t = `Note for ${n.hash}: received by r0 at ${n.receivedAt} (r0's clock), ${r.status.noteValid ? 'signature valid' : 'signature NOT valid'}; batch on Base due about ${n.batchDue}. Proof later: ${n.proofUrl}\n${paidLine(r.payment)}`;
      return r.status.noteValid ? ok(t, JSON.stringify(r.result)) : failed(t);
    }));
    tool('chain_report', {
      title: `Buy a short report on a Base address (0.05 ${unit})`,
      description: 'Buys a short report on one Base contract, token or account: facts read by code from a public Base node at one block, and a text written from those facts by an open model in verified hardware, with its receipt (checked here). No price, no advice, no "safe" verdict. The receipt proves model, hardware and unchanged text, not that the report is right.' + PAID,
      inputSchema: z.object({ address: z.string().regex(/^0x[0-9a-fA-F]{40}$/).describe('0x and 40 hex characters.') }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    }, async ({ address }) => budget(0.05, async () => {
      const r = await r0.paid.report(address), x = r.result.report;
      let saved = '';
      try { const f = receipts.put(r.result.receipt); if (f) saved = ` Receipt saved to ${f}.`; } catch { saved = ''; }
      const t = `${x.text}\n\nFacts read at block ${x.facts.block} on Base; text by ${x.model} at ${x.provider}. ${r.verdict.ok ? 'The receipt is valid and covers exactly these facts and this text.' : 'The receipt does NOT check out: do not rely on this report.'} Receipt ${r.result.receipt.receiptHash}.${saved}\n${paidLine(r.payment)}`;
      return r.verdict.ok ? ok(t) : failed(t);
    }));
  }
  return server;
}
