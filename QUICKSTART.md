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

The response has three URLs that tell the whole story:

- `download_url` — the capability URL. **Dormant**: fetching it returns `403 approval_pending`.
- `review_url` — send this to the human.
- `sha256` + `scan` — the file was hashed and scanned for secrets/prompt-injection *before* anything could fetch it. (Try uploading a file containing `AKIAIOSFODNN7EXAMPLE` — it gets quarantined and can never be shared.)

## 2. Human reviews and approves

Open the `review_url` in a browser: preview, provenance (which agent/model/workflow produced it), scan verdict, audit trail — and **Approve & release / Reject** buttons. One click records the decision.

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

```json
{ "mcpServers": { "pulr": {
  "command": "npx", "args": ["-y", "mcp-server-pulr"],
  "env": { "PULR_API_KEY": "pulr_sk_..." } } } }
```

Then just ask the agent: *"Upload this report to pulr with approval required, and give me the review link."* Tools: `pulr_upload`, `pulr_share`, `pulr_fetch`, `pulr_list`, `pulr_revoke`, `pulr_receipt`, `pulr_whoami`.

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

The accepted copy lands in their workspace as an incoming file, integrity-verified
against the hash the sender signed, and both sides' receipts carry a `handoff`
block. Decline it and nothing ever entered. Addresses rotate instantly
(`POST /v1/workspaces/address {"rotate": true}`) and can be paused.

## Also useful

- Burn-after-reading: `"max_downloads": 1` · unlimited: `"max_downloads": -1`
- Instant kill switch: `POST /v1/capabilities/revoke {"artifact_id": "..."}`
- Team keys: mint one per agent in the dashboard (Keys tab) — provenance is stamped from the key automatically
- Full audit trail with real client IP and browser: `GET /v1/artifacts/<id>/audit`
