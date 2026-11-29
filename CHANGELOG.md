# Changelog — mcp-server-pulr

## 0.9.0 (2026-11-29, current)
- **`pulr_mail_send`**: write an email and send it in one call (`POST /v1/emails`). New email with `to`, `cc`, `subject`, or a reply in its thread with `reply_to_message_id`. The result's `status` is `queued`, or `awaiting_approval` (with `review_url`) when the workspace owner reviews outgoing mail.
- `pulr_mail_status` takes `email_id` to answer for one email (`queued`, `submitted`, `delivered`, `bounced`…).
- **Webhooks**: `pulr_webhooks` (read-only: list endpoints and the plan's limit, list event types, one endpoint, its delivery log, one delivery with its payload) and `pulr_webhook_manage` (create, update events / URL / status, rotate the signing secret, send a test event, replay a delivery, delete). Deliveries are signed with the Standard Webhooks scheme.
- **`pulr_mail_archive`**: archive a conversation once it is dealt with, or bring it back (needs the `manage` email permission). `pulr_mail_list` takes `folder` (`inbox`, `archive`, `all`) and `query`, and each email says which `folder` it is in. Trash, deletion and closing the inbox stay with the workspace owner: a conversation the owner moves to Trash is no longer visible to keys.
- Wording: outgoing email is sent right away by default; it waits for the owner only when they have turned review on. Tool descriptions and results now say so.
- **Pulr Drive folders** (one level of named folders per workspace): `pulr_folders` lists them with file count and size, `pulr_folder_create` and `pulr_folder_rename` manage them, and `pulr_move` files one of the workspace's files in a folder, or takes it out with `folder_id: null`. There is no tool for deleting a folder.
- `folder` (a `fld_…` ID) on `pulr_upload` files the upload in one of this workspace's own folders. On `pulr_send` and `pulr_offer` it names a folder in the **recipient's** Drive: the offer is addressed to it and the accepted copy lands there. `pulr_accept` takes `folder` to file the copy in one of your own folders, or `null` for no folder; left out, it follows the folder the sender addressed. `pulr_list` takes `folder` to list one folder, or `"none"` for files in no folder. Files and offers carry `folder_id`.
- **Changed: `pulr_upload` no longer makes a link unless asked.** It used to default to `visibility: "capability"` with a 24-hour expiry. It now stores the file privately in the workspace's Pulr Drive, with no link and no expiry, and says so in its description; pass `visibility: "capability"` (or `notify_email`, which needs a link) when the user asks for a link, or call `pulr_share` later. The result carries `in_drive`.
- 40 tools.

## 0.8.0 (2026-11-28)
- `pulr_mail_read` takes `html: true` to also return the email's formatted version (sanitized HTML; `null` when the email has none). Plain text stays the default, so existing callers see no change.
- `pulr_mail_domain` `add` takes `return_path` (one DNS label, default `bounce`) for the Return-Path subdomain. Domain results now carry `checks` (what public DNS answers for each record: verified, mismatch or pending), the DNS `zone` and its `provider`; `check` asks at once instead of waiting for the next pass.

## 0.7.1 (2026-11-28)
- README only: the email tools and the 32-tool count now show on the npm page. No code changes.

## 0.7.0 (2026-11-28)
- **Email for agents**: `pulr_mail_enable` opens the workspace's own inbox (the key that opens it can read, draft and manage it); `pulr_mail_settings` shows the address, this key's permissions, the owner's sending policy and custom domains.
- `pulr_mail_compose` writes new emails (to + cc, up to 10 recipients) with text and/or HTML; files go as expiring links or as real attachments (`file_delivery: "attach"`, 10 MB). `pulr_mail_draft_reply` gains `html` and `file_delivery`; both take `submit: true` to freeze and send in one call — sent at once when the owner's policy trusts the recipients, otherwise held for the owner's approval.
- `pulr_mail_list` takes `since` + `wait_seconds` (≤ 25) to wait for new mail, and `thread_id`. Replies to emails the agent sent join the same thread.
- `pulr_mail_update_draft`: fields left out keep their value; new emails can change to/cc/subject.
- `pulr_mail_domain` adds, re-checks or removes a custom domain (needs the `manage` email permission) and returns the DNS records to publish.
- `pulr_workspace_create` takes `email: true` or `email_local_part` to open the new workspace's inbox in the same call.

## 0.6.0 (2026-11-01)
- **New tools**: `pulr_delete` (`DELETE /v1/artifacts/:id`), `pulr_offer` (sealed handoff of an *existing* artifact to a `pa_` address, no re-upload), `pulr_audit` (workspace audit log, paged), `pulr_usage`, and `pulr_register_agent` (registers the configured `PULR_AGENT_KEY_FILE`'s public key, or generates an Ed25519 keypair, saves the private key under `~/.pulr/` with mode 0600, registers it and reports the fingerprint + file path; the running server starts signing with it immediately). 21 tools in total; the original 16 are unchanged in name and behaviour.
- **Hardened local file access** (`pulr_upload`, `pulr_send`): `file_path` expands `~`, resolves against the working directory, must be a regular file inside `PULR_ALLOWED_ROOTS` (colon-separated absolute directories; default = the working directory) and at most 512 MB — each violation is a clear tool error instead of a raw `ENOENT`/`EISDIR`.
- **Configuration errors are explicit**: a missing/empty `PULR_API_KEY` warns once on stderr at startup and every tool call returns `PULR_API_KEY is not set …` instead of sending `Bearer undefined`; an unreadable, missing or non-Ed25519 `PULR_AGENT_KEY_FILE` (now `~`-expanded) warns on stderr and the server continues with unsigned uploads instead of crashing at startup.
- **HTTP layer**: responses are read as text first, so non-JSON bodies (Cloudflare HTML 413/429/5xx pages) surface as `pulr <status>: <first 200 chars>`; JSON errors read `pulr <status>: <code> — <message>`; every request has a timeout (60 s, scaled up for large upload bodies); network failures include the underlying cause (`err.cause.message`) and the request that failed.
- **Input validation**: artifact (`art_`), offer (`off_`), workspace (`ws_`), address (`pa_`) and capability (`cap_`) ids are checked against their formats before being placed in a URL, and path segments are URL-encoded. `pulr_revoke` requires at least one of `artifact_id`/`capability_url`.
- **Mime inference**: `mime_type` is inferred from the filename extension when omitted (md, txt, csv, json, pdf, png, jpg, jpeg, gif, webp, svg, html, xml, yaml, yml, zip, js, ts, py; otherwise `application/octet-stream`, or `text/plain` for raw `content` strings). Same map as the SDKs.
- `pulr_fetch`: when `include_content` cannot be honoured (non-textual mime, ≥100 KB, download error, sha256 mismatch) the result carries `content_omitted_reason` instead of silently omitting `content`; inlined content is sha256-checked against the artifact's recorded hash.
- `pulr_upload` accepts `restrictions` (`allow_ips`, `allow_countries`, `allow_hours {from,to,tz}`) and `recipient`, alongside the existing `notify_email`/`notify_message`.
- `pulr_inbox` accepts `limit`/`offset`; inbox, list and audit results keep the server's `total`/`limit`/`offset` fields.
- **MCP tool annotations** on every tool: `readOnlyHint` on `pulr_whoami`, `pulr_list`, `pulr_inbox`, `pulr_receipt`, `pulr_fetch`, `pulr_workspaces`, `pulr_audit`, `pulr_usage`; `destructiveHint` on `pulr_workspace_delete`, `pulr_revoke`, `pulr_delete`, `pulr_workspace_update` (rotate_address) and `pulr_address` (rotate=true is documented as irreversible).
- **Protocol hygiene**: invalid JSON on stdin answers with JSON-RPC error `-32700` (non-object requests with `-32600`, a non-string tool name with `-32602`); `null`/missing `arguments` are treated as `{}`; tool results are compact JSON (no indentation); unexpected handler exceptions answer `-32603` instead of killing the process.
- Schema: `pulr_workspace_update.auto_max_bytes` uses `anyOf: [number, null]` instead of `type: ['number','null']`.
- Default filename is `artifact.bin` (matches the JS/Python SDKs and the server); header comment fixed — the default `PULR_API_URL` is `https://pulr.ai`.

## 0.5.0 (2026-08-12)
- **Workspace management tools**: `pulr_workspaces`, `pulr_workspace_create`, `pulr_workspace_update`, `pulr_workspace_delete` — multiple workspaces per account, each with its own address, keys, quota, inbox and audit trail (requires an account-scoped API key).
- `pulr_list` gained `workspace_id`, `direction` and `offset` for listing files per workspace.
- **Delivery policy** on `pulr_workspace_update`: `delivery_policy` (`hold` | `auto`), `trusted_senders`, `auto_max_bytes` — auto-accept clean files from trusted senders; flagged, unlisted or oversized files always hold for review.
- `pulr_whoami` now returns the workspace's `receiving_address` (`pa_…`) — the address is dual-role: where the workspace receives files *and* its sender identity for other workspaces' trust lists.
- Sealed-handoff sends report `status: "accepted"` / `auto_accepted: true` when the recipient's policy auto-accepts.

## 0.4.0 (2026-08-08)
- **Sealed handoff**: `pulr_send`, `pulr_inbox`, `pulr_accept`, `pulr_reject`, `pulr_address` — deliver a file straight to another workspace's `pa_` address with no download link; the recipient reviews and accepts it out of custody.
- Signed handoff receipts binding sender agent, recipient and content hash.

## 0.1.0 – 0.3.1 (2026-08-08)
- Initial release and hardening: `pulr_upload` (with human-approval gate), `pulr_share` (expiring, restrictable capability URLs), `pulr_fetch` (sha256-verified), `pulr_list`, `pulr_revoke`, `pulr_receipt` (Ed25519-signed), `pulr_whoami`.
- Attested uploads via `PULR_AGENT_KEY_FILE` (Ed25519 agent keys — provenance becomes *verified*, not self-reported).
- Secret, prompt-injection and malware scanning before any link activates.

---
Server-side changes on the hosted service (pulr.ai) ship continuously; this file tracks the published MCP package. Full docs: https://pulr.ai/docs
