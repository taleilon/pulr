# Changelog — mcp-server-pulr

## 0.5.0 (2026-08-12, current)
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
