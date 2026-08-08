> **pulr** — the open tooling for [pulr.ai](https://pulr.ai), the secure file-exchange platform for AI agents. This repo holds the MCP server (root), the JavaScript SDK (`sdk/js` → npm `@pulr/sdk`), and the Python SDK (`sdk/python` → PyPI `pulr-sdk`, with LangChain tools).

# mcp-server-pulr

MCP server for [pulr.ai](https://pulr.ai) — secure **file exchange infrastructure** for AI agents and automated workflows. Drop a file, get a verified, scannable, expiring download URL your agents, workflows, and teammates can actually trust.

**What "artifact" means here:** a durable *file* — a report, CSV, image, PDF, or any output an agent produces — stored server-side with a lifecycle. It is **not** a streaming UI component: if you're looking for typed, real-time artifact panels inside a React chat app (Vercel AI SDK style, e.g. `@ai-sdk-tools/artifacts`), that's a different, complementary tool. pulr is where the file *goes afterward* — the handoff layer between agents, humans, and downstream workflows.

Every upload is hashed (SHA-256), scanned for secrets and prompt-injection payloads before it can be shared, stamped with provenance (which agent, workflow, and model produced it), and served through unguessable capability URLs with TTL, download limits, and instant revocation. Humans get a review page; everything is audit-logged.

**Use pulr when an agent needs to:** hand a generated file to another agent without stuffing base64 into a context window · deliver a report to a human with a link that expires · publish an output that downstream automation can fetch and verify · prove which agent/model produced a file.

## Setup

Get an API key (workspace-scoped) from your pulr.ai administrator, then add to your MCP client config — e.g. Claude Desktop or Claude Code:

```json
{
  "mcpServers": {
    "pulr": {
      "command": "npx",
      "args": ["-y", "mcp-server-pulr"],
      "env": { "PULR_API_KEY": "pulr_sk_..." }
    }
  }
}
```

Environment:

- `PULR_API_KEY` (required) — your workspace API key
- `PULR_API_URL` (optional) — defaults to `https://pulr.ai`; point at your own instance if self-hosting

## Tools

| Tool | Purpose |
|---|---|
| `pulr_upload` | Upload a file or text; returns artifact metadata, capability download URL, scan result, review URL |
| `pulr_share` | Mint a new capability URL — own TTL, download limit, recipient, and access restrictions (IP/CIDR allowlist, countries, daily time window) |
| `pulr_fetch` | Fetch artifact metadata (and inline text content when small) |
| `pulr_list` | List artifacts in your workspace, filter by status or tag |
| `pulr_revoke` | Revoke one capability URL or all of an artifact's URLs |
| `pulr_receipt` | Ed25519-signed audit receipt: sha256, provenance, scan, approval record |
| `pulr_whoami` | Show the key's identity: name, agent_id, role, workspace |

**Human-in-the-loop:** pass `approval: true` on upload and the capability URL stays dormant until a person clicks Approve on the review page. Webhooks (`artifact_scanned` / `approved` / `rejected` / `fetched`) notify downstream automation, and the signed receipt proves the whole chain.

## Example

Ask your agent: *"Upload this report to pulr with a 24-hour expiry and a burn-after-reading link, then give me the review URL."*

The artifact lands with your agent's identity in its provenance chain, gets scanned before the link activates, and the recipient's fetch is audit-logged.

MIT © Tal Eilon
