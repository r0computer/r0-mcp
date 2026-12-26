#!/usr/bin/env node
// Started by an MCP client. Standard output carries the protocol only; messages for people go to standard error.
import fs from 'node:fs';
const { version } = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const say = (l) => process.stderr.write(`r0: ${l}\n`);
const arg = process.argv[2];
if (arg === '--version' || arg === '-v') { console.log(version); process.exit(0); }
if (arg) { console.log('r0-mcp is an MCP server for standard input and output. Your MCP client starts it.\nSettings are environment variables: https://docs.r0.computer/mcp.html'); process.exit(arg === '--help' || arg === '-h' ? 0 : 2); }
if (Number(process.versions.node.split('.')[0]) < 22) { say(`Node.js 22 or newer is needed, this is ${process.versions.node}`); process.exit(1); }
const [{ R0 }, { serveStdio }, { createServer, receiptBook }, { readConfig, ConfigError }] = await Promise.all([
  import('@r0computer/sdk'), import('@modelcontextprotocol/server/stdio'), import('../src/server.mjs'), import('../src/config.mjs')]);
try {
  const { client, how, notes, receiptsDir, model, maxUsd } = readConfig();
  const r0 = new R0(client), receipts = receiptBook(receiptsDir);
  for (const n of notes) say(n);
  serveStdio(() => createServer({ r0, version, receipts, model, log: say, paid: client.privateKey ? (client.network === 'base' ? 'main' : 'test') : false, maxUsd }), { onerror: (e) => say(`protocol: ${e.message}`) });
  say(`ready (${how})`);
} catch (e) {
  say(e instanceof ConfigError ? e.message : `could not start: ${e.message}`);
  process.exit(1);
}
