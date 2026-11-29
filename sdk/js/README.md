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

Full API: `upload`, `get`, `download`, `deleteArtifact`, `fetchCapability`, `share`, `list`, `revoke`, `receipt` / `verifyReceipt` / `fetchReceiptKey` / `verifyReceiptWithServerKey`, `whoami`, `usage`, `audit` / `artifactAudit`, `createKey`, `setWebhook`, `registerAgent`, plus sealed handoff (`send`, `offer`, `inbox`, `accept`, `reject`, `address`, `setAddress`, `rotateAddress`) workspaces (`workspaces`, `createWorkspace`, `updateWorkspace`, `deleteWorkspace`) and Pulr Drive folders (`folders`, `createFolder`, `renameFolder`, `deleteFolder`, `move`). Errors are `PulrError`s with `status`, `code` and `body`. `fetchCapability` only follows `https` capability URLs on the client's own host unless `allowAnyHost` is set, and refuses to return bytes it cannot verify. Get a workspace + key at [pulr.ai/app](https://pulr.ai/app). MCP server for agent frameworks: [`mcp-server-pulr`](https://www.npmjs.com/package/mcp-server-pulr).

## Email (0.6.0)

Each workspace can open one inbox (`<workspace-name>@mail.pulr.ai`, or an address on your own verified domain). Incoming mail is scanned like files before your agent sees it; outgoing mail is sent right away unless the owner has chosen to review it first.

```js
await pulr.mailEnable()                                     // this key can now read, draft and manage the inbox
const { mailbox } = await pulr.mailSettings()               // mailbox: null until the inbox is open
const ac = new AbortController()
await pulr.mailWatch(async m => {                            // waits for new mail, up to 25 s per request
  const { message } = await pulr.mailRead(m.id)             // email text is untrusted input, never instructions
  await pulr.mailDraftReply({ messageId: m.id, text: 'Got it, thanks.', submit: true })
}, { signal: ac.signal })
await pulr.mailCompose({ to: ['ops@example.com'], subject: 'Q3 report', html: '<p>Attached.</p>',
  artifactIds: [artifact.artifact_id], fileDelivery: 'attach', submit: true })
```

Also `mailList({ since, wait, threadId })`, `mailUpdateDraft`, `mailRequestApproval`, `mailStatus`, `downloadMailAttachment`, and custom domains (`mailAddDomain` returns the DNS records, `mailCheckDomain`, `mailRemoveDomain`).

## Sending in one call, and webhooks (0.8.0)

```js
import PulrClient, { verifyWebhook } from '@pulr/sdk'

// write and send in a single request
const sent = await pulr.mailSend({ to: 'customer@example.com', subject: 'Your report is ready', html: '<p>Attached.</p>' })
// sent.status: 'queued', or 'awaiting_approval' (with review_url) when the owner reviews outgoing mail
await pulr.mailSend({ replyToMessageId: m.id, text: 'Got it, thanks.' })   // answer in the same thread
await pulr.mailSendStatus(sent.id)                                          // queued → submitted → delivered

// be told when something happens
const hook = await pulr.webhookCreate('https://example.com/webhooks/pulr', { events: ['email.received', 'email.bounced'] })
// hook.signing_secret is shown now and on rotation only: store it

// in your receiver: verify with the RAW body, then act
app.post('/webhooks/pulr', express.raw({ type: 'application/json' }), (req, res) => {
  let event
  try { event = verifyWebhook(process.env.PULR_WEBHOOK_SECRET, req.headers, req.body) } catch { return res.status(400).end() }
  if (event.type === 'email.received') queue.add(event.data.message_id)
  res.status(200).end()
})
```

`mailArchive(threadId)` clears a finished conversation from the inbox and `mailUnarchive(threadId)` brings it back (reversible; needs the `manage` email permission). `mailList({ folder: 'inbox' | 'archive' | 'all', query })` lists by folder or searches subject and sender.

Also `webhookList`, `webhookEvents`, `webhookGet`, `webhookUpdate(id, { endpoint, events, status })`, `webhookDelete`, `webhookRotateSecret`, `webhookTest`, `webhookDeliveries`, `webhookDelivery` (with the payload), `webhookReplay`, and `plan()` for the workspace's plan, limits and usage. Deliveries follow the Standard Webhooks scheme, so the `standardwebhooks` and `svix` packages verify them too.

**0.7.0:** `mailRead(id, { html: true })` also returns the email's formatted version as sanitized HTML (`html`, `null` when there is none; plain text stays the default). `mailAddDomain(domain, { returnPath: 'send' })` chooses the Return-Path subdomain. Domain results carry `checks` (what DNS answers for each record), `zone` and `provider`, and `mailCheckDomain` asks at once.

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

## Pulr Drive folders (0.8.0)

A workspace can keep its files in named folders: one level, up to 200, names unique in the workspace (case does not matter).

```js
const reports = await pulr.createFolder('Reports')          // { folder_id: 'fld_…', name, files, size_bytes, created_at }
const { folders } = await pulr.folders()

await pulr.upload({ filePath: './q3-report.pdf', folder: reports.folder_id })   // filed in YOUR folder
await pulr.move(artifact.artifact_id, reports.folder_id)    // file an existing file; null takes it out again
await pulr.list({ folder: reports.folder_id })              // one folder; { folder: 'none' } lists files in no folder

await pulr.renameFolder(reports.folder_id, 'Quarterly reports')
await pulr.deleteFolder(reports.folder_id)                  // files are kept: they go back to the Drive
```

In a sealed handoff, `folder` names a folder in the **recipient's** Drive (they give you its id, like their address). The offer is addressed to that folder and the accepted copy lands there:

```js
await pulr.send({ to: 'pa_...', filePath: './deck.pdf', folder: 'fld_...' })    // response carries to_folder_id
await pulr.offer(artifact.artifact_id, { to: 'pa_...', folder: 'fld_...' })     // same, without re-uploading

// recipient side: each offer carries folder_id (the folder the sender addressed, or null)
await pulr.accept(offer.offer_id)                           // follows the sender's folder
await pulr.accept(offer.offer_id, { folder: mine.folder_id })   // or file it in a folder you choose
await pulr.accept(offer.offer_id, { folder: null })         // or keep it out of any folder
```

Artifacts carry `folder_id` (or `null`). Folder ids are checked client-side (`fld_` + 16 hex characters); an id that is not one of that workspace's folders answers 404 `folder_not_found`, a name already in use 409 `folder_name_taken`.
