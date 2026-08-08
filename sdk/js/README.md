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

// once approved, anyone with the link fetches (integrity-verified)
const { bytes } = await pulr.fetchCapability(artifact.download_url)

// prove the whole chain: hash, provenance, scan, approval — Ed25519-signed
const receipt = await pulr.receipt(artifact.artifact_id)
console.log(PulrClient.verifyReceipt(receipt))  // true

// share a burn-after-reading link locked to one CIDR
await pulr.share(artifact.artifact_id, { maxDownloads: 1, restrictions: { allow_ips: ['10.20.0.0/16'] } })
```

Full API: `upload`, `get`, `download`, `fetchCapability`, `share`, `list`, `revoke`, `receipt` / `verifyReceipt`, `whoami`, `usage`, `audit`, `createKey`, `setWebhook`. Get a workspace + key at [pulr.ai/app](https://pulr.ai/app). MCP server for agent frameworks: [`mcp-server-pulr`](https://www.npmjs.com/package/mcp-server-pulr).

MIT © Tal Eilon

## Sealed handoff — no link at all

When the recipient has a pulr workspace, send straight to their address (`pa_...`):

```js
await pulr.send({ to: 'pa_...', filePath: './deck.pdf', message: 'final version' })

// recipient side
const offers = await pulr.inbox()              // sender, agent id, Ed25519 status, scan, sha256
await pulr.accept(offers[0].offer_id)          // integrity-verified copy enters the workspace
// or: await pulr.reject(offers[0].offer_id)

const { address } = await pulr.address()       // your own receiving address
await pulr.setAddress({ rotate: true })        // old address dies instantly
```

No capability URL is ever created; both sides' receipts carry a `handoff` block.
