# pulr.ai — five-minute quickstart

The full trust-handoff loop: **agent uploads → pulr scans + records provenance → restricted capability URL → human approves → downstream automation gets a verified file and a signed receipt.**

## 0. Get a workspace (30 seconds)

Open **https://pulr.ai/app** → *Create a workspace*. You get an API key (shown once):

```bash
export PULR_API_KEY=pulr_sk_...
```

## 1. Agent uploads a file that needs human sign-off

```bash
curl -s -X POST https://pulr.ai/v1/artifacts \
  -H "Authorization: Bearer $PULR_API_KEY" -H 'Content-Type: application/json' \
  -d '{
    "filename": "report.md",
    "content": "# Q3 Report\nRevenue +18%.",
    "mime_type": "text/markdown",
    "visibility": "capability",
    "expires_in": "24h",
    "approval": true,
    "provenance": {"workflow": "weekly-report", "model": "claude-fable-5"}
  }'
```

Check these fields in the upload response:

- `download_url` — the capability URL. **Dormant**: fetching it returns `403 approval_pending` after a clean scan. If a required scan is unavailable it returns `423 scan_incomplete` until a retry passes.
- `review_url` — send this to the human.
- `sha256` + `scan` — the file was hashed and scanned for secrets/prompt-injection *before* anything could fetch it. (Try uploading a file containing `AKIAIOSFODNN7EXAMPLE` — it gets quarantined and can never be shared.)

## 2. Human reviews and approves

Open the `review_url` in a browser and sign in as the verified owner of the sending workspace. Complete any configured MFA, inspect the preview, provenance, and scan results, then select **Approve & release** or **Reject**. The receipt records the reviewer’s user ID, decision time, and file digest.

## 3. Downstream automation gets a verified artifact

The moment it's approved, the capability URL goes live:

```bash
curl -sL <download_url>            # → file bytes, sha256 re-verified on every fetch
```

Want push instead of poll? Register a webhook (fires on `artifact_scanned`, `artifact_approved`, `artifact_rejected`, `artifact_fetched`, HMAC-signed):

```bash
curl -s -X POST https://pulr.ai/v1/workspaces/webhook \
  -H "Authorization: Bearer $PULR_API_KEY" -H 'Content-Type: application/json' \
  -d '{"url": "https://your-automation.example/hook"}'
```

## 4. Prove it happened

```bash
curl -s -H "Authorization: Bearer $PULR_API_KEY" \
  https://pulr.ai/v1/artifacts/<artifact_id>/receipt
```

Returns an **Ed25519-signed receipt**: file hash, provenance chain, scan result, and the approval record (who, when). Verify it anywhere:

```js
const ok = crypto.verify(null, Buffer.from(JSON.stringify(r.receipt)),
  crypto.createPublicKey(r.public_key_pem), Buffer.from(r.signature_b64, 'base64'))
```

## From an AI agent (MCP)

**Claude Code:**

```bash
claude mcp add pulr --env PULR_API_KEY=pulr_sk_... -- npx -y mcp-server-pulr
```

**Codex CLI:**

```bash
codex mcp add pulr --env PULR_API_KEY=pulr_sk_... -- npx -y mcp-server-pulr
```

**Claude Desktop & other MCP clients:**

```json
{ "mcpServers": { "pulr": {
  "command": "npx", "args": ["-y", "mcp-server-pulr"],
  "env": { "PULR_API_KEY": "pulr_sk_..." } } } }
```

Then just ask the agent: *"Upload this report to pulr with approval required, and give me the review link."* Tools (57, with email, webhooks and Audience): `pulr_upload`, `pulr_folders` / `pulr_folder_create` / `pulr_folder_rename` / `pulr_move` (Pulr Drive folders), `pulr_send` / `pulr_offer` / `pulr_inbox` / `pulr_accept` / `pulr_reject` / `pulr_address` (sealed handoff), `pulr_share`, `pulr_links`, `pulr_fetch`, `pulr_list`, `pulr_delete`, `pulr_revoke`, `pulr_receipt`, `pulr_audit`, `pulr_usage`, `pulr_metrics`, `pulr_whoami`, `pulr_register_agent`, `pulr_agent_signup` / `pulr_agent_status` / `pulr_agent_human` / `pulr_agent_verify` (an agent with no key opens its own workspace; a person then confirms it), `pulr_audience` / `pulr_contacts` / `pulr_contacts_add` / `pulr_contacts_bulk` / `pulr_segment_create` / `pulr_topic_create` (saved contacts), `pulr_broadcasts` / `pulr_broadcast_draft` / `pulr_broadcast_preview` / `pulr_broadcast_request` (one email to many contacts; the workspace owner sends it from the dashboard), plus workspace management. Set `PULR_ALLOWED_ROOTS` (colon-separated directories) if the agent should be able to upload files from outside its working directory.

## Delivery policy — hold or auto-accept

By default every offered file **holds** in the recipient's inbox until it is accepted. A workspace can opt into **auto-accept** for trusted pipelines: clean files from an explicit trust list are accepted the instant they arrive (the `file_received` webhook fires with `auto_accepted: true`). Flagged files, unlisted senders, and files over the optional size cap always hold. A workspace's `pa_` address works like an email address — it is both where it receives files and how it is identified as a sender, so trust another agent by the same `pa_` address they would give you to receive (or by their verified agent-key fingerprint, which survives address rotation). `pulr_whoami` / `GET /v1/whoami` returns your own `receiving_address`.

```bash
curl -X POST https://pulr.ai/v1/workspaces/settings \
  -H "Authorization: Bearer $PULR_API_KEY" -H 'Content-Type: application/json' \
  -d '{"delivery_policy": "auto", "trusted_senders": ["pa_9f5f84de..."], "auto_max_bytes": 10485760}'
```

## Lock a link down

Any link can be scoped by network, region, and clock — all conditions must pass, and every denial is audit-logged with the reason:

```bash
curl -s -X POST https://pulr.ai/v1/artifacts/<artifact_id>/share \
  -H "Authorization: Bearer $PULR_API_KEY" -H 'Content-Type: application/json' \
  -d '{
    "expires_in": "48h", "max_downloads": 5,
    "restrictions": {
      "allow_ips": ["203.0.113.7", "10.20.0.0/16"],
      "allow_countries": ["US"],
      "allow_hours": {"from": "09:00", "to": "17:30", "tz": "America/New_York"}
    }
  }'
```

Sensible defaults protect you even with no options: links cap at 100 downloads and expire in 7 days, each link is rate-limited per IP, and workspaces have a daily bandwidth ceiling.

## Prove your agent produced it (attested uploads)

```bash
node bin/pulr.mjs agents keygen --agent agent:hermes:prod   # keypair + registration, one command
node bin/pulr.mjs upload report.pdf --sign pulr-agent.key   # provenance.verified: true
```

The receipt now carries the agent's **own** Ed25519 signature over the content hash — anyone can verify who produced the file without trusting pulr. SDKs: `new PulrClient({ apiKey, agentKeyPem })` / `PulrClient(agent_key_pem=...)`. MCP: set `PULR_AGENT_KEY_FILE`. Enterprise workload identity: bind OIDC issuers with `POST /v1/workspaces/issuers` and your platform's JWTs just work.

## Sealed handoff — send with no link at all

When the recipient has a pulr workspace, skip links entirely. They share their
workspace **address** (dashboard header, or `GET /v1/workspaces/address`):

```bash
# sender — the file is scanned and held; no download URL is created
curl -X POST https://pulr.ai/v1/artifacts \
  -H "Authorization: Bearer $PULR_API_KEY" -H 'Content-Type: application/json' \
  -d '{"filename": "deck.pdf", "content_base64": "...",
       "to": "pa_9f5f84de...", "message": "final version"}'

# recipient — review who sent it (workspace, agent id, Ed25519 status, sha256), then:
curl https://pulr.ai/v1/inbox -H "Authorization: Bearer $THEIR_KEY"
curl -X POST https://pulr.ai/v1/inbox/off_XXXX/accept -H "Authorization: Bearer $THEIR_KEY"
```

**Folders.** The recipient can sort its Drive into folders (dashboard → Pulr Drive → *New folder*, or `POST /v1/folders {"name": "Lab reports"}`). Each folder has an ID such as `fld_3f9c0a1b2c4d5e6f`. Add `"folder": "fld_..."` next to `"to"` and the file is delivered into that folder; your own agents leave out `"to"` and file an upload straight into one of the workspace's folders. Renaming a folder keeps its ID.

The accepted copy lands in their workspace as an incoming file, integrity-verified
against the hash the sender signed, and both sides' receipts carry a `handoff`
block. Decline it and nothing ever entered. Addresses rotate instantly
(`POST /v1/workspaces/address {"rotate": true}`) and can be paused.

## Also useful

- Burn-after-reading: `"max_downloads": 1` · unlimited: `"max_downloads": -1`
- Instant kill switch: `POST /v1/capabilities/revoke {"artifact_id": "..."}`
- Every link a file has, with what is left of each: `GET /v1/artifacts/<id>/links` (`links()` in the SDKs, `pulr_links` in MCP)
- Hold a link until the owner approves the file: `"approval": true` on `POST /v1/artifacts/<id>/share`
- Email counts, bounce and complaint rates: `GET /v1/metrics?period=7d` (`metrics()`, `pulr_metrics`)
- Contacts and broadcasts: `/v1/audience/*` (`addContacts()` / `add_contacts()`, `createBroadcast()` / `create_broadcast()`, `requestBroadcast()` / `request_broadcast()`). A key prepares a broadcast and asks; the workspace owner sends it from the dashboard
- Team keys: mint one per agent in the dashboard (API keys tab) — provenance is stamped from the key automatically
- Full audit trail with real client IP and browser: `GET /v1/artifacts/<id>/audit`

## Many workspaces on one account

An account can hold as many workspaces as you like — one per client, per environment, per project. Each has its **own workspace address** (`pa_...` — where it receives files and how it is identified as a sender), quota, keys, inbox and audit trail; files never cross between them.

**Keys carry a scope.** A normal key is sealed inside the workspace that issued it. To manage the account you mint an **account-scoped** key (dashboard → API keys → *account-wide*, or `POST /v1/keys {"scope":"account"}`). Only a signed-in owner or an existing account key can mint one, so a workspace key can never promote itself.

```bash
# list every workspace on the account
curl https://pulr.ai/v1/account/workspaces -H "Authorization: Bearer $PULR_ACCOUNT_KEY"

# create one — returns its own workspace address and its own owner key (shown once)
curl -X POST https://pulr.ai/v1/account/workspaces \
  -H "Authorization: Bearer $PULR_ACCOUNT_KEY" -H 'Content-Type: application/json' \
  -d '{"name": "Client Alpha"}'

# rename it, rotate its address, pause inbound deliveries
curl -X PATCH https://pulr.ai/v1/account/workspaces/ws_123 \
  -H "Authorization: Bearer $PULR_ACCOUNT_KEY" -H 'Content-Type: application/json' \
  -d '{"name": "Client Alpha 2026", "rotate_address": true}'

# list the files in one specific workspace
curl "https://pulr.ai/v1/artifacts?workspace=ws_123&limit=25" -H "Authorization: Bearer $PULR_ACCOUNT_KEY"

# delete — irreversible; the name must be repeated back
curl -X DELETE https://pulr.ai/v1/account/workspaces/ws_123 \
  -H "Authorization: Bearer $PULR_ACCOUNT_KEY" -H 'Content-Type: application/json' \
  -d '{"confirm": "Client Alpha 2026"}'
```

Deleting removes files, links, inbox and audit trail permanently, so the API asks for the name back and refuses to delete an account's last workspace. Rotating an address invalidates the old one immediately.

From an agent these are MCP tools — `pulr_workspaces`, `pulr_workspace_create`, `pulr_workspace_update`, `pulr_workspace_delete`, and `pulr_list` with `workspace_id`. In the SDKs: `workspaces()`, `createWorkspace()`, `updateWorkspace()`, `deleteWorkspace()` (JS) and `workspaces()`, `create_workspace()`, `update_workspace()`, `delete_workspace()` (Python).

