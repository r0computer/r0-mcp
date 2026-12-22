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
  : `r0 could not do this: ${e?.message ?? 'unknown error'}`);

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
export function createServer({ r0, version, receipts = receiptBook(), model: preset, log = () => {} }) {
  const server = new McpServer(
    { name: 'r0', title: 'r0: verifiable privacy for AI', version, websiteUrl: 'https://docs.r0.computer/mcp.html' },
    { instructions: 'ask sends a prompt to an open model in sealed hardware that is checked on this computer first; the prompt is encrypted to that hardware. list_models shows the models and can run a fresh check of one. check_receipt checks the signed receipt of an answer.' });
  const tool = (name, config, run) => server.registerTool(name, config, async (args, ctx) => {
    const t0 = Date.now();
    let res;
    try { res = await run(args, ctx?.mcpReq?.signal); } catch (e) { res = failed(why(e)); }
    log(`${name} ${res.isError ? 'failed' : 'ok'} ${Date.now() - t0} ms`); // never the prompt, the answer or an error text
    return res;
  });

  tool('ask', {
    title: 'Ask an open model in verified hardware',
    description: 'Sends a prompt to an open AI model that runs in a hardware enclave (Intel TDX or AMD SEV-SNP with NVIDIA confidential GPUs). This computer first checks the enclave\'s hardware report, then encrypts the prompt to it; r0 and the hardware\'s operator cannot read it. Nothing is sent if a check fails. The model sees only what is in this call: no earlier messages, no files. Returns the answer and the hash of its signed receipt.',
    inputSchema: z.object({
      prompt: z.string().trim().min(1).max(400_000).describe('The full question, with all the context the model needs.'),
      model: z.string().min(1).max(200).optional().describe(`A model id from list_models. Default: ${preset ?? 'the cheapest one'}.`),
      system: z.string().max(100_000).optional().describe('Instructions for the model.'),
      max_tokens: z.number().int().positive().max(1_000_000).optional().describe('Longest answer, in tokens.'),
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
      c.finish_reason === 'length' ? ' The answer was cut off at the length limit.' : '',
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
    description: 'Checks an r0 receipt on this computer: r0\'s signatures (classic and post-quantum), the enclave\'s signature, that the conversation matches, and its record on Base (Base Sepolia for receipts recorded until 2026-12-21). A new receipt is recorded onchain about once an hour, so that one check may still be open.',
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
  return server;
}
