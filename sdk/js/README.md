# @pulr/sdk

Official JavaScript/TypeScript SDK for [pulr.ai](https://pulr.ai) — secure file exchange for AI agents. Zero dependencies, Node ≥ 18, full types included. Every download is SHA-256-verified client-side; receipts verify with Ed25519.

```bash
npm install @pulr/sdk
```

```js
import PulrClient from '@pulr/sdk'

const pulr = new PulrClient({ apiKey: process.env.PULR_API_KEY })

// upload with human approval required + access restrictions
const artifact = await pulr.upload({
  filePath: './q3-report.pdf',
  expiresIn: '48h',
  approval: true,
  provenance: { workflow: 'quarterly-report', model: 'claude-fable-5' },
  restrictions: { allow_countries: ['US'], allow_hours: { from: '09:00', to: '17:30', tz: 'America/New_York' } },
})
console.log(artifact.review_url)   // send to a human for sign-off

// once approved, anyone with the link fetches (integrity-verified against the hash you expect)
const { bytes } = await pulr.fetchCapability(artifact.download_url, { expectedSha256: artifact.sha256 })

// prove the whole chain: hash, provenance, scan, approval — Ed25519-signed.
// Pin the signing key from /.well-known/pulr-receipt-key instead of trusting the receipt's own copy:
const receipt = await pulr.receipt(artifact.artifact_id)
console.log(await pulr.verifyReceiptWithServerKey(receipt))  // true (false on any tampering; never throws)

// share a burn-after-reading link locked to one CIDR
await pulr.share(artifact.artifact_id, { maxDownloads: 1, restrictions: { allow_ips: ['10.20.0.0/16'] } })
```

Full API: `upload`, `get`, `download`, `deleteArtifact`, `fetchCapability`, `share`, `list`, `revoke`, `receipt` / `verifyReceipt` / `fetchReceiptKey` / `verifyReceiptWithServerKey`, `whoami`, `usage`, `audit` / `artifactAudit`, `createKey`, `setWebhook`, `registerAgent`, plus sealed handoff (`send`, `offer`, `inbox`, `accept`, `reject`, `address`, `setAddress`, `rotateAddress`) and workspaces (`workspaces`, `createWorkspace`, `updateWorkspace`, `deleteWorkspace`). Errors are `PulrError`s with `status`, `code` and `body`. `fetchCapability` only follows `https` capability URLs on the client's own host unless `allowAnyHost` is set, and refuses to return bytes it cannot verify. Get a workspace + key at [pulr.ai/app](https://pulr.ai/app). MCP server for agent frameworks: [`mcp-server-pulr`](https://www.npmjs.com/package/mcp-server-pulr).

**0.5.0 change:** `inbox()`, `list()` and `workspaces()` return the server's page object (`{ offers | artifacts | workspaces, total, limit, offset }`) instead of a bare array; `download()` returns `{ bytes, sha256, filename, mimeType }`; `setAddress` needs an explicit boolean `paused` (use `rotateAddress()` to rotate).

MIT © Tal Eilon

## Sealed handoff — no link at all

When the recipient has a pulr workspace, send straight to their address (`pa_...`):

```js
await pulr.send({ to: 'pa_...', filePath: './deck.pdf', message: 'final version' })

// recipient side
const { offers } = await pulr.inbox()          // sender, agent id, Ed25519 status, scan, sha256
await pulr.accept(offers[0].offer_id)          // integrity-verified copy enters the workspace
// or: await pulr.reject(offers[0].offer_id)

const { address } = await pulr.address()       // your own workspace address (receive + sender identity)
await pulr.rotateAddress()                     // old address dies instantly
```

No capability URL is ever created; both sides' receipts carry a `handoff` block.
