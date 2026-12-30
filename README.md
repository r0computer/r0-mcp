# @r0computer/mcp

An MCP server that lets Claude Desktop, Cursor, VS Code and other MCP clients ask open models in verified hardware. It
runs on your computer. Before a prompt leaves, it checks the hardware report of the model's enclave and r0's public key
log, and encrypts the prompt to that enclave. If a check fails, nothing is sent. Answers come with a signed receipt.

Status: payment uses test USDC on Base Sepolia (the default; it has no value), or real USDC on Base with `R0_NETWORK=base` (r0 sells for real USDC on Base since 26 December 2026).

**What it does not hide.** Your MCP client's own AI writes the prompt and reads the answer, so the company behind that
AI sees both. r0 and the operator of the model's hardware do not. If nobody else may see a conversation, use
[the r0 app](https://app.r0.computer) or [the SDK](https://www.npmjs.com/package/@r0computer/sdk) instead.

## Set it up

You need Node.js 22 or newer. Without any settings the server uses the free tier: a few requests a day, no account.

**Claude Desktop.** Settings, Developer, Edit Config opens `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "r0": { "command": "npx", "args": ["-y", "@r0computer/mcp"] }
  }
}
```

Restart Claude Desktop. If it cannot find `npx` on Windows, use `"command": "cmd"` and
`"args": ["/c", "npx", "-y", "@r0computer/mcp"]`.

**Cursor.** The same block in `~/.cursor/mcp.json`, or in `.cursor/mcp.json` for one project.

**VS Code.** In `.vscode/mcp.json`, or with the command "MCP: Open User Configuration":

```json
{
  "servers": {
    "r0": { "type": "stdio", "command": "npx", "args": ["-y", "@r0computer/mcp"] }
  }
}
```

**Claude Code.** `claude mcp add r0 -- npx -y @r0computer/mcp`

`npx` takes the newest version each time it has none stored. To stay on one version, write it after the name, as in `@r0computer/mcp@0.1.21`. An old version can refuse models that r0 lists later.

## Tools

| Tool | What it does |
|---|---|
| `ask` | Sends `prompt` (and `system`, if given) to a `model`; the cheapest one if left out. Returns the answer, the state of the enclave check and the receipt's hash. `full_receipt: true` returns the whole receipt too. |
| `list_models` | The models r0 offers, with price and context size. With `model`: a fresh check of that enclave on your computer, every result listed. Free, sends no text. |
| `check_receipt` | Checks a receipt, by its hash or its JSON: signatures, conversation, and the record on Base (Base Sepolia for receipts anchored until 2026-12-21). |

The model sees only what is in the call: no earlier messages and no files.

With `R0_PRIVATE_KEY_FILE` set, three paid tools appear. Each pays once from that wallet: test USDC on Base
Sepolia by default, real USDC on Base with `R0_NETWORK=base`; r0 settles only a finished result, and the SDK checks the price and r0's address before
signing and the result after. Your MCP client asks you before each call.

| Tool | What it does |
|---|---|
| `buy_check` | 0.01: a machine check of a model's enclave signed by r0, every check repeated here from its evidence. |
| `notarize` | 0.01: a timestamp on Base for one 32-byte `hash` made on your side; the note at once, the proof after the next batch (usually within a minute). |
| `chain_report` | 0.05: a short report on one Base `address`: facts at one block, text by a verified open model, its receipt checked here. |

## Settings

Environment variables, in an `"env": { ... }` block next to `"args"`:

| Variable | Meaning |
|---|---|
| `R0_PRIVATE_KEY_FILE` | A file with the private key of a Base Sepolia **test** wallet that holds test USDC. It buys 100 credits when they run out. |
| `R0_PRIVATE_KEY` | The key itself. The file is better: client settings are often synced or shared. |
| `R0_CREDITS` | Credits you already have, separated by commas. Each is taken in once. Nothing is ever bought. |
| `R0_CODE` | A credit code from r0 (`r0c-...`), claimed once into `R0_CREDITS_FILE`; the credits are ordinary blind credits r0 cannot link to the code. |
| `R0_CREDITS_FILE` | Where unspent credits are kept (default `~/.r0/mcp-credits.json`). Without a wallet key, only these are spent. |
| `R0_MODEL` | The model `ask` uses when none is named. |
| `R0_NETWORK` | With a wallet key only. `base-sepolia` (default): test USDC. `base`: **real USDC on Base** (sold since 26 December 2026); every tool that can pay then says so in its title and description. |
| `R0_MAX_USD_PER_DAY` | With `R0_NETWORK=base`: the most real USDC the paid tools may spend per UTC day on this computer (default `1`); a tool call over it is refused before anything is signed. Credit packs bought by `ask` stay under r0's own limits. |
| `R0_STRICT` | `1`: refuse when a check only warns, too. |
| `R0_RECEIPTS_DIR` | Save every receipt in this folder. Receipts contain the conversation, so they are otherwise kept in memory until the server stops. |
| `R0_RELAY_URL` | Send through someone else's relay. |
| `R0_RPC` | Another Base Sepolia node (test payments, receipts anchored until 2026-12-21). |
| `R0_RPC_BASE` | Another Base node (payments with `R0_NETWORK=base`, receipts anchored since 2026-12-21, and the public second source r0's answers about the enclave relay are compared with; default mainnet.base.org). |

With a wallet key, the AI in your client can spend your credits by calling `ask`, and new packs are then bought without
asking you. Use a test wallet that holds only what you want to spend, and keep your client's confirmation for tool calls
on. The server signs USDC authorizations for credit packs on Base Sepolia (or on Base with `R0_NETWORK=base`) and nothing else.

## Limits

- Text only: no images, files or streaming.
- A hardware check shows which code and chip run the model. It does not make the answer correct.
- r0 runs both its relay and its gateway today. Neither can read a prompt, but you trust r0 not to combine what they
  record about your address and your use. `R0_RELAY_URL` avoids that.
- A new receipt is recorded onchain in the next batch, usually within a minute.
- Starting it with `npx` means trusting the package registry for this code. The SHA-256 of the SDK files inside is in
  r0's public key log: see [the SDK](https://www.npmjs.com/package/@r0computer/sdk).

## Tests

`npm install`, then `node --test test/*.test.mjs`. Against an r0 gateway: `R0_TEST_API=<address>/api node --test test/*.test.mjs`.

Full guide: https://docs.r0.computer/mcp.html

## Licence

Apache-2.0
