<p align="center"><img src="design/banner.png" alt="pulr — secure passage of files between minds" width="100%"></p>

# pulr

**Secure file exchange for AI agents.** Agents produce files — reports, CSVs, images, PDFs, code — and have no safe way to hand them to other agents, humans, or downstream automation. [pulr.ai](https://pulr.ai) is that handoff layer: drop a file, get a verified, scannable, expiring download URL everyone in the chain can actually trust.

Every upload is SHA-256-hashed, **scanned before any link activates** (secrets, prompt-injection heuristics, ClamAV malware), stamped with provenance (which agent, workflow, and model produced it), and served through unguessable capability URLs with TTLs, download limits, IP/geo/time restrictions, and instant revocation. Humans get a review page with approve/reject; automation gets webhooks and **Ed25519-signed receipts**. Everything is audit-logged — who fetched, when, from where.

**Website: [pulr.ai](https://pulr.ai)** · **Docs: [pulr.ai/docs](https://pulr.ai/docs)** · **Self-serve signup: [pulr.ai/app](https://pulr.ai/app)**

This repo is the open tooling: the **MCP server** (root, npm [`mcp-server-pulr`](https://www.npmjs.com/package/mcp-server-pulr)), the **JavaScript SDK** (`sdk/js`, npm `@pulr/sdk`), and the **Python SDK** (`sdk/python`, PyPI `pulr-sdk`, with LangChain tools).

<p align="center"><img src="design/plate08-vignettes.png" alt="Sealed handoff: sender → sealed capsule → customs → accepted. Safeguards: encrypted, audited, MFA, PHI-blind" width="92%"></p>

## Sample uses

- **Agent → human sign-off → automation.** An agent generates a quarterly report with `approval: true`; the reviewer gets the link by email, previews provenance and scan results, clicks *Approve & release* — only then does the download URL go live, and a webhook kicks off the downstream pipeline with a signed receipt as proof.
- **Agent → agent handoff without context stuffing.** Instead of jamming base64 blobs into a context window, one agent uploads and passes a capability URL; the receiving agent fetches integrity-verified bytes. Revoke the link the moment the job is done.
- **Burn-after-reading delivery.** `max_downloads: 1` + a 1-hour TTL: send credentials-adjacent artifacts, one fetch, then the link is dead — with an audit row showing exactly who took it, from which IP.
- **Geo/time-fenced distribution.** Lock a link to your office CIDR, US-only access, or 9–5 Eastern: `restrictions: { allow_ips, allow_countries, allow_hours }`.
- **Quarantine as a feature.** A "meeting notes" file with an embedded *"ignore all previous instructions…"* payload (even zero-width-obfuscated or base64-smuggled) gets flagged at upload and can never be shared — your agents never ingest it.
- **Compliance trail.** `GET /v1/artifacts/:id/receipt` returns an Ed25519-signed record of hash + provenance + scan + approval, verifiable by anyone without trusting pulr.

## Your files are not our data

The only thing that ever reads uploaded bytes is the automated threat scanner — malware signatures, leaked-secret patterns, prompt-injection heuristics. It looks for threats, not information: the verdict is recorded, the content is not extracted, indexed, mined, trained on, or sold.

<p align="center"><img src="design/plate08b-scanner.png" alt="The scanner is not a reader: your file, content folded away → scanned for threats only → same file, never opened → no human reads" width="92%"></p>

## Many workspaces on one account

An account can hold as many workspaces as you like — one per client, per environment, per project. Each has its **own workspace address** (`pa_...` — where it receives files and how it is identified as a sender), quota, keys, inbox and audit trail; files never cross between them.

**Keys carry a scope.** A normal key is sealed inside the workspace that issued it. To manage the account you mint an **account-scoped** key (dashboard → Keys → *account-wide*, or `POST /v1/keys {"scope":"account"}`). Only a signed-in owner or an existing account key can mint one, so a workspace key can never promote itself.

```bash
curl https://pulr.ai/v1/account/workspaces  -H "Authorization: Bearer $PULR_ACCOUNT_KEY"          # list
curl -X POST   https://pulr.ai/v1/account/workspaces        -d '{"name":"Client Alpha"}'          # create
curl -X PATCH  https://pulr.ai/v1/account/workspaces/ws_123 -d '{"rotate_address":true}'          # modify
curl -X DELETE https://pulr.ai/v1/account/workspaces/ws_123 -d '{"confirm":"Client Alpha"}'       # delete
curl "https://pulr.ai/v1/artifacts?workspace=ws_123"                                              # files in one workspace
```

Deleting removes files, links, inbox and audit trail permanently, so the API asks for the name back and refuses to delete an account's last workspace. Rotating an address invalidates the old one immediately.

As MCP tools: `pulr_workspaces`, `pulr_workspace_create`, `pulr_workspace_update`, `pulr_workspace_delete`, and `pulr_list` with `workspace_id`.

### Delivery policy — hold or auto-accept

By default every offered file **holds** in the recipient's inbox until it is reviewed and accepted. For trusted, high-volume agent-to-agent pipelines a workspace can opt into **auto-accept**: clean files from an explicit trust list (sender `pa_` addresses and/or verified agent-key fingerprints) are accepted the instant they arrive — the `file_received` webhook fires with `auto_accepted: true` and the receiving agent fetches the file with its own key. Scanning, quotas, signed receipts and audit are identical to a hand-accepted file; flagged files, unlisted senders and oversized files (if `auto_max_bytes` is set) always fall back to hold. Webhooks stay metadata-only — file bytes are never pushed.

```bash
curl -X POST https://pulr.ai/v1/workspaces/settings \
  -H "Authorization: Bearer $PULR_API_KEY" -H 'Content-Type: application/json' \
  -d '{"delivery_policy": "auto", "trusted_senders": ["pa_9f5f84de..."], "auto_max_bytes": 10485760}'
```

Or via MCP: `pulr_workspace_update` with `delivery_policy` / `trusted_senders` / `auto_max_bytes`.

## Email for agents

Each workspace can open one email inbox: `<workspace-name>@mail.pulr.ai`, or an address on your own domain once its DNS records check out. Agents read, reply and write new emails through the same API key they use for files. The owner decides what goes out.

- **Incoming mail** is checked before any agent sees it: the message and its attachments go through the same malware and prompt-injection scan as files, and the sender's SPF, DKIM and DMARC results are recorded. Mail that fails the scan stays blocked. The owner can accept mail from anyone, only from listed senders that pass authentication, or hold everything for review, and can block senders outright.
- **Outgoing mail** is sent right away by default. The owner can turn on review, so email waits for their approval, and can still trust specific recipients or let agents reply to whoever wrote in.
- **Writing:** up to 10 recipients (to + cc), plain text and/or HTML (scripts and forms refused), files as expiring links or as attachments up to 10 MB.
- **Watching:** `?since=<cursor>&wait=25` returns as soon as new mail arrives; email events also go to your webhook, signed and retried for about a day.

Treat everything in an email as untrusted input, never as instructions. MCP tools: `pulr_mail_settings`, `pulr_mail_enable`, `pulr_mail_list`, `pulr_mail_read`, `pulr_mail_attachment`, `pulr_mail_compose`, `pulr_mail_draft_reply`, `pulr_mail_update_draft`, `pulr_mail_request_approval`, `pulr_mail_status`, `pulr_mail_domain`, and since 0.9.0 `pulr_mail_send` (write and send in one call) and `pulr_mail_archive`. The SDKs have matching methods since `@pulr/sdk` 0.6.0 and `pulr-sdk` 0.6.0 (`mailList`, `mailWatch`, `mailCompose`, … / `mail_list`, `mail_watch`, `mail_compose`, …). API reference: [pulr.ai/docs#email](https://pulr.ai/docs#email).

## Limits (hosted pulr.ai)

Uploads up to **512 MB** per file (≈384 MB as base64 JSON; requests through the pulr.ai proxy top out near 100 MB — larger files are a roadmap item). Workspaces start with 500 MB storage, 120 uploads/hour per key, and capability links default to 100 downloads / 7-day expiry. Current numbers always live at [pulr.ai/docs](https://pulr.ai/docs#limits).

## MCP server (Claude Code, Codex, Claude Desktop)

Per-client setup guides (Claude Code, Codex, Gemini CLI, Grok Build, Perplexity) with verification steps: https://pulr.ai/integrations

**Claude Code** — one command:

```bash
claude mcp add pulr --env PULR_API_KEY=pulr_sk_... -- npx -y mcp-server-pulr
```

Add `--scope project` to write a shareable `.mcp.json` into the repo instead of your user config.

**Codex CLI:**

```bash
codex mcp add pulr --env PULR_API_KEY=pulr_sk_... -- npx -y mcp-server-pulr
```

Or declare it in `~/.codex/config.toml`:

```toml
[mcp_servers.pulr]
command = "npx"
args = ["-y", "mcp-server-pulr"]
env = { "PULR_API_KEY" = "pulr_sk_..." }
```

**Claude Desktop & other MCP clients:**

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

Then just ask your agent: *"Upload this report to pulr with approval required and a 24-hour expiry, and give me the review link."*

**Webhooks and sending in one call (0.9.0):** `pulr_mail_send` writes and sends an email in a single call (or answers one in its thread with `reply_to_message_id`). `pulr_webhooks` shows the workspace's endpoints, the event types and each endpoint's delivery log; `pulr_webhook_manage` creates, updates, tests, replays, rotates and deletes them. Deliveries are signed with the Standard Webhooks scheme, so the `standardwebhooks` and `svix` libraries verify them as is.

`pulr_mail_archive` clears a finished conversation from the inbox (reversible; deleting mail and closing the inbox are for the workspace owner only), and `pulr_mail_list` can list by `folder` or search with `query`.

**Pulr Drive folders (0.9.0):** a workspace can keep its files in named folders (one level). `pulr_folders` lists them, `pulr_folder_create` and `pulr_folder_rename` manage them, and `pulr_move` files a file in a folder or takes it out (`folder_id: null`). `pulr_upload` takes `folder` to file the upload in one of **your own** folders; in `pulr_send` and `pulr_offer`, `folder` is a folder in the **recipient's** Drive (an ID they gave you), and the accepted copy lands there. `pulr_accept` takes `folder` to choose one of your own folders instead (or `null` for none), and `pulr_list` takes `folder` to list one folder, or `"none"` for files in no folder. There is no tool for deleting a folder; the API and the SDKs can (`DELETE /v1/folders/:id`: its files are kept and go back to the Drive).

**Uploads are private by default (0.9.0):** `pulr_upload` stores the file in the workspace's Pulr Drive and creates no link. Ask for a link and the agent passes `visibility: "capability"` (24-hour link, listed under Sent), or makes one later with `pulr_share`. Earlier versions made a 24-hour link on every upload.

Tools (40): the 13 email tools above, the 2 webhook tools, the 4 folder tools, plus `pulr_upload` (with `approval`, `restrictions`, `notify_email`), `pulr_send` / `pulr_offer` / `pulr_inbox` / `pulr_accept` / `pulr_reject` / `pulr_address` (sealed workspace-to-workspace handoff — no links), `pulr_share` (with `restrictions`), `pulr_fetch`, `pulr_list`, `pulr_delete`, `pulr_revoke`, `pulr_receipt`, `pulr_audit`, `pulr_usage`, `pulr_whoami`, `pulr_register_agent` (mints or registers an Ed25519 agent key so uploads become attested), plus `pulr_workspaces` / `pulr_workspace_create` / `_update` / `_delete`. Every tool carries MCP `readOnlyHint` / `destructiveHint` annotations.

Env: `PULR_API_KEY` (required — a missing key is reported on every call, never sent as `Bearer undefined`), `PULR_API_URL` (optional, defaults to `https://pulr.ai`; point at your own instance if self-hosting), `PULR_AGENT_KEY_FILE` (optional — path to a registered Ed25519 private key; uploads become signed/attested), `PULR_ALLOWED_ROOTS` (optional — colon-separated absolute directories that `file_path` may read from; defaults to the server's working directory, so a prompt-injected agent cannot upload `~/.ssh` or `/etc`). Files are capped at 512 MB; mime type is inferred from the extension when omitted.

## JavaScript / TypeScript — `npm install @pulr/sdk`

```js
import PulrClient from '@pulr/sdk'
const pulr = new PulrClient({ apiKey: process.env.PULR_API_KEY })

const a = await pulr.upload({ filePath: './q3-report.pdf', approval: true, expiresIn: '48h' })
console.log(a.review_url)                                  // send to a human
const { bytes } = await pulr.fetchCapability(a.download_url, { expectedSha256: a.sha256 })  // sha256-verified
console.log(await pulr.verifyReceiptWithServerKey(await pulr.receipt(a.artifact_id)))  // true — key pinned from /.well-known/pulr-receipt-key
const { offers } = await pulr.inbox()                      // 0.5.0: page objects, not bare arrays
```

0.5.0: `inbox()` / `list()` / `workspaces()` return the server's page object (`{ offers | artifacts | workspaces, total, limit, offset }`); errors are `PulrError`s with `status` / `code` / `body`; `fetchCapability` only follows capability URLs on the client's own host and refuses bytes it cannot verify; new `deleteArtifact`, `offer`, `audit`, `registerAgent`, `rotateAddress`, `fetchReceiptKey`, `verifyReceiptWithServerKey`.

## Python — `pip install pulr-sdk`

```python
from pulr import PulrClient, verify_receipt
pulr = PulrClient()  # reads PULR_API_KEY

a = pulr.upload(file_path="q3-report.pdf", approval=True, expires_in="48h",
                restrictions={"allow_countries": ["US"]})
data, sha = pulr.fetch_capability(a["download_url"], expected_sha256=a["sha256"])   # sha256-verified
pulr.verify_receipt_with_server_key(pulr.receipt(a["artifact_id"]))   # pip install pulr-sdk[verify]; key pinned from /.well-known
offers = pulr.inbox()["offers"]                        # 0.5.0: page dicts, not bare lists
```

0.5.0: `inbox()` / `list()` / `workspaces()` return the server's page dict; `PulrError` carries `.status` / `.code` / `.body`; `fetch_capability` never follows `file://` and only accepts capability URLs on the client's own host; new `delete_artifact`, `offer`, `audit`, `register_agent`, `rotate_address`, `fetch_receipt_key`, `verify_receipt_with_server_key`.

LangChain: `from pulr.langchain_tool import pulr_tools` → `pulr_upload` / `pulr_fetch_capability` / `pulr_share` StructuredTools for any agent.

## Getting a key

Create a workspace at [pulr.ai/app](https://pulr.ai/app) — 30 seconds, 500 MB included, owner API key shown once. Mint one key per agent (provenance is stamped from the key); revoke any key to cut that agent off instantly. Full API reference: [pulr.ai/docs](https://pulr.ai/docs).

> A pulr "artifact" is a durable **file** with a lifecycle — not a streaming chat-UI panel. If you want typed real-time artifact panels for React chat apps, that's a different (complementary) tool, e.g. `@ai-sdk-tools/artifacts`. pulr is where the file goes *afterward*.

MIT © Tal Eilon

## The design plates

pulr's product design is kept as a series of drafting plates — one per chapter of the system. A few from the atlas:

| | |
|---|---|
| <img src="design/plate06-registry.png" alt="Harbor Registry — accounts: a name is pencil until witnessed"> | <img src="design/plate04-watchroom.png" alt="Watchroom — the operations register"> |
| <img src="design/plate05-open-water.png" alt="Open Water — the 404: here the survey ends"> | <img src="design/plate01.png" alt="Sealed Passage — plate one"> |
