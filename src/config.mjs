// Settings come from the environment, because that is what MCP clients can set. Nothing here prints a key or a credit.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export class ConfigError extends Error {}
const PAY = ['R0_PRIVATE_KEY_FILE', 'R0_PRIVATE_KEY', 'R0_CODE', 'R0_CREDITS', 'R0_CREDITS_FILE'];
const KNOWN = new Set([...PAY, 'R0_STRICT', 'R0_RECEIPTS_DIR', 'R0_RELAY_URL', 'R0_RPC', 'R0_RPC_BASE', 'R0_API', 'R0_MODEL', 'R0_NETWORK', 'R0_MAX_USD_PER_DAY']);
const home = (p) => (p === '~' || p.startsWith('~/') ? path.join(os.homedir(), p.slice(1)) : p);

/** Reads the settings: `{ client, how, receiptsDir, model, notes }`, where `client` holds the options of `new R0()`. */
export function readConfig(env = process.env) {
  // MCP clients pass a setting that was left blank as an empty text, or as the placeholder itself.
  const get = (k) => { const v = env[k]?.trim(); return v && !/^\$\{.*\}$/.test(v) ? v : undefined; };
  const notes = Object.keys(env).filter((k) => /^R0_/.test(k) && !KNOWN.has(k)).map((k) => `unknown setting ${k} ignored`);
  const keyFile = get('R0_PRIVATE_KEY_FILE'), keyText = get('R0_PRIVATE_KEY'), credits = get('R0_CREDITS'), creditsFile = get('R0_CREDITS_FILE'), code = get('R0_CODE');
  if ([keyFile, keyText, credits, code].filter(Boolean).length > 1) throw new ConfigError('set only one of R0_PRIVATE_KEY_FILE, R0_PRIVATE_KEY, R0_CODE and R0_CREDITS');
  const client = {};
  let how, maxUsd;
  if (keyFile || keyText) {
    let k = keyText;
    if (keyFile) {
      const f = home(keyFile);
      try { k = fs.readFileSync(f, 'utf8').trim(); } catch { throw new ConfigError(`R0_PRIVATE_KEY_FILE: ${f} cannot be read`); }
      if (process.platform !== 'win32' && fs.statSync(f).mode & 0o077) notes.push(`${f} can be read by other users of this computer: chmod 600 it`);
    }
    if (!/^(0x)?[0-9a-fA-F]{64}$/.test(k)) throw new ConfigError('the wallet key must be 64 hex characters, with or without 0x (a Base Sepolia test wallet)');
    client.privateKey = k.startsWith('0x') ? k : '0x' + k;
    // X402-mainnet: real USDC on Base only when named; every tool that can pay then says so in its title and description
    const net = get('R0_NETWORK') ?? 'base-sepolia';
    if (net !== 'base-sepolia' && net !== 'base') throw new ConfigError('R0_NETWORK must be base-sepolia (test USDC, the default) or base (real USDC on Base)');
    if (net === 'base') client.network = 'base';
    // review: a local cap on real USDC the paid tools may spend per UTC day (MCP clients may approve tools by themselves)
    const cap = get('R0_MAX_USD_PER_DAY');
    if (cap !== undefined && !(Number(cap) >= 0 && Number(cap) <= 100)) throw new ConfigError('R0_MAX_USD_PER_DAY must be a number from 0 to 100');
    if (net === 'base') maxUsd = cap === undefined ? 1 : Number(cap);
    how = net === 'base' ? 'credits and paid tools bought with REAL USDC on Base (mainnet) from the wallet set for this server' : 'credits bought with test USDC on Base Sepolia';
  } else if (get('R0_NETWORK') && get('R0_NETWORK') !== 'base-sepolia') {
    throw new ConfigError('R0_NETWORK applies to a wallet key (R0_PRIVATE_KEY_FILE) only');
  } else if (code) {
    if (!/^\s*r0c[-\s]*([a-z2-7][-\s]*){26}$/i.test(code)) throw new ConfigError('R0_CODE must be a credit code from r0: r0c- and 26 letters and digits');
    client.code = code;
    how = 'credits from your code (claimed once, then kept in the credits file)';
  } else if (credits) {
    client.credits = credits.split(/[\s,]+/).filter(Boolean);
    how = 'the credits in R0_CREDITS';
  } else if (creditsFile) {
    client.credits = true;
    how = 'saved credits, never buying more';
  } else {
    client.free = true;
    how = 'the free tier, a few requests a day';
  }
  if (!client.free) client.creditsFile = creditsFile ? home(creditsFile) : path.join(os.homedir(), '.r0', 'mcp-credits.json');
  const strict = get('R0_STRICT');
  if (strict && !/^(1|0|true|false)$/i.test(strict)) throw new ConfigError('R0_STRICT must be 1 or 0');
  if (strict && /^(1|true)$/i.test(strict)) client.strict = true;
  for (const [k, o] of [['R0_RELAY_URL', 'relayUrl'], ['R0_RPC', 'rpc'], ['R0_RPC_BASE', 'rpcBase'], ['R0_API', 'api']]) {
    const v = get(k);
    if (!v) continue;
    let u; try { u = new URL(v); } catch { throw new ConfigError(`${k} is not a web address`); }
    if (u.protocol !== 'https:' && !(u.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname))) throw new ConfigError(`${k} must start with https://`);
    client[o] = v.replace(/\/+$/, '');
  }
  const dir = get('R0_RECEIPTS_DIR');
  return { client, how, notes, model: get('R0_MODEL'), receiptsDir: dir ? home(dir) : undefined, ...(maxUsd !== undefined ? { maxUsd } : {}) };
}
