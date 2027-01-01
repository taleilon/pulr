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

Full API: `upload`, `get`, `download`, `deleteArtifact`, `fetchCapability`, `share`, `list`, `revoke`, `receipt` / `verifyReceipt` / `fetchReceiptKey` / `verifyReceiptWithServerKey`, `whoami`, `usage`, `audit` / `artifactAudit`, `createKey`, `setWebhook`, `registerAgent`, plus sealed handoff (`send`, `offer`, `inbox`, `accept`, `reject`, `address`, `setAddress`, `rotateAddress`) workspaces (`workspaces`, `createWorkspace`, `updateWorkspace`, `deleteWorkspace`) Pulr Drive folders (`folders`, `createFolder`, `renameFolder`, `deleteFolder`, `move`), a file's links (`links`), `metrics`, and Audience (contacts, segments, topics and broadcasts, below). Errors are `PulrError`s with `status`, `code` and `body`. `fetchCapability` only follows `https` capability URLs on the client's own host unless `allowAnyHost` is set, and refuses to return bytes it cannot verify. Get a workspace + key at [pulr.ai/app](https://pulr.ai/app). MCP server for agent frameworks: [`mcp-server-pulr`](https://www.npmjs.com/package/mcp-server-pulr).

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

// a receiver that wants its own key (Grok and Cursor automations do): pulr sends it as the Authorization header
await pulr.webhookUpdate(hook.id, { authorization: 'Bearer THE-RECEIVERS-KEY' })   // null removes it; never returned, see authorization_set

// in your receiver: verify with the RAW body, then act
app.post('/webhooks/pulr', express.raw({ type: 'application/json' }), (req, res) => {
  let event
  try { event = verifyWebhook(process.env.PULR_WEBHOOK_SECRET, req.headers, req.body) } catch { return res.status(400).end() }
  if (event.type === 'email.received') queue.add(event.data.message_id)
  res.status(200).end()
})
```

`mailArchive(threadId)` clears a finished conversation from the inbox and `mailUnarchive(threadId)` brings it back (reversible; needs the `manage` email permission). `mailList({ folder: 'inbox' | 'archive' | 'all', query })` lists by folder or searches subject and sender.

Also `webhookList`, `webhookEvents`, `webhookGet`, `webhookUpdate(id, { endpoint, events, status, authorization })`, `webhookDelete`, `webhookRotateSecret`, `webhookTest`, `webhookDeliveries`, `webhookDelivery` (with the payload), `webhookReplay`, and `plan()` for the workspace's plan, limits and usage. Deliveries follow the Standard Webhooks scheme, so the `standardwebhooks` and `svix` packages verify them too.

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

## Workspaces per account (0.11.1)

An account holds as many workspaces as the highest plan among them allows: 1 on Free, 10 on Pro, 50 on Growth, and a number agreed on Enterprise. One workspace on Pro lets the account hold 10.

```js
// needs an account-scoped key
const { workspaces, limit, limit_plan } = await pulr.workspaces()   // limit: 3, 10, 50, or null for no cap
if (limit == null || workspaces.length < limit) await pulr.createWorkspace('client-acme')
```

At the limit `createWorkspace` throws a `PulrError` 403 `workspace_limit`: `err.body` has `workspaces`, `limit`, `plan` and a `message` saying what makes room (a higher plan on one workspace, or, on a paid plan, deleting one that is no longer used). `agentVerify` answers the same when the human's account is full; the code stays good, so call it again once there is room. Here `limit` is the account's number of workspaces, not a page size.

`plan()` shows the same count as `usage.workspaces` and `usage.workspaces_limit` (with `usage.workspaces_plan`, the plan that sets it), and each plan's number as `plans[].workspaces_per_account`. Each workspace has one inbox (`inboxes_per_workspace: 1`): a second `mailEnable` answers 409 `mailbox_exists`. Moving down a plan never deletes a workspace: new ones wait until there is room.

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

## Links on a file, and metrics (0.9.0)

```js
// every link a file has, working or ended, newest first
const { links, approval } = await pulr.links(artifact.artifact_id)
// links[0]: { capability_url, status: 'active' | 'expired' | 'used_up' | 'revoked', created_at, expires_at,
//             max_downloads, downloads, downloads_left, recipient, restrictions, revoked }

// a link that stays closed until the workspace owner approves the file
const held = await pulr.share(artifact.artifact_id, { approval: true })   // held.approval: 'pending'

// how the workspace's email is doing
const m = await pulr.metrics({ period: '30d' })             // '24h', '7d' (default), '15d', '30d' or '90d'
m.email.totals.sent                                         // also delivered, bounced, complained…
m.email.rates.bounce                                        // percent of emails sent; null when nothing was sent
if (m.email.reputation.over.length) { /* a bounce or complaint rate is past the review line: stop and look */ }
```

`share()` answers with `approval` (`'pending'`, `'approved'`, `'rejected'`, or `null` when the file is not held). A file that was already approved or rejected keeps its decision.

`metrics()` also takes `{ from, to }` as dates like `'2026-11-29'` instead of `period` (a single day is counted by the hour), `domain` for one sending domain, and `event` for one count (`sent`, `delivered`, `delayed`, `bounced`, `complained`, `rejected`, `failed`, `received`, `opened`, `clicked`). How far back a workspace can look comes from its plan (`history_days`); a longer period is cut to that and `period.clamped` says so. `email.reputation` gives the bounce and complaint rates of the last 7 days whatever period you asked for. The `files` part counts uploads, link downloads, API requests and bytes out per UTC day. Opens and clicks are counted only where the workspace owner switched tracking on: `rates` then also has `open` and `click`, in percent of the emails that were tracked. Opens are an estimate.

## Audience: contacts, segments, topics and broadcasts (0.9.0)

A workspace's saved contacts, the segments they are grouped in, the topics they can opt out of one by one, and broadcasts: one email written once and sent to many of them. For single emails: from a pulr.ai address an inbox can start conversations with 10 different people in any 24 hours; over that the answer is 429 `custom_domain_required` and the email stays a draft.

```js
const { segment } = await pulr.createSegment('Customers')
await pulr.addContacts({
  contacts: [{ email: 'dana@example.com', first_name: 'Dana', properties: { company: 'Acme' } }],
  segmentId: segment.segment_id,
  source: 'import', consent: 'Signed up through the form on our site',
})
const { contacts, total } = await pulr.contacts({ q: 'dana', segment: segment.segment_id })

const { broadcast } = await pulr.createBroadcast({
  subject: 'News for {{first_name|you}}',
  body: 'Hi {{first_name|there}},\n\nHere is the news.',
  target: { kind: 'segment', segment_id: segment.segment_id },   // or { kind: 'all' }, { kind: 'topic', topic_id }
})
const preview = await pulr.previewBroadcast(broadcast.broadcast_id)   // what one recipient gets; preview.problems
const asked = await pulr.requestBroadcast(broadcast.broadcast_id)     // asked.status: 'awaiting_approval'
```

**An API key cannot send a broadcast.** `requestBroadcast()` puts it in `awaiting_approval`; the workspace owner sends it from the dashboard (now, or at a time), after confirming the list asked to hear from them. `requestBroadcast(id, { scheduledAt })` passes on the time you ask for. Broadcasts leave only from an address on the workspace's own domain, never a pulr.ai one. A broadcast that is not ready (no inbox, no address on an own domain, no postal address in the footer, no subject, no message, or nobody to receive it) answers 409 `broadcast_not_ready`; `problems` on the draft and on the preview lists what is missing beforehand. Test sends, cancelling and the footer's postal address are for the owner, in the dashboard.

**Where a list came from.** A list brought in from elsewhere (`source: 'import'`, or more than 25 contacts in one call) needs `consent`: a sentence saying where the addresses came from and how they agreed to hear from you. Without it the call answers 400 `consent_required`. Adding someone who is already on the list updates their name and properties and never undoes an unsubscribe. `over_limit` in the answer says how many were left out because the plan's contact limit was reached.

All of it: `audience()` (counts, segments, topics, sender), `contacts({ q, segment, status, limit, offset })`, `addContacts({ contacts, emails, segmentId, source, consent })`, `getContact`, `updateContact(id, { first_name, last_name, properties, subscribed })`, `deleteContact`, `bulkContacts({ action, contactIds, segmentId, topicId })` (`add_to_segment`, `remove_from_segment`, `subscribe_topic`, `unsubscribe_topic`, `subscribe`, `unsubscribe`, `delete`), `segments`, `createSegment(name)`, `renameSegment(id, name)`, `deleteSegment`, `topics`, `createTopic({ name, description })`, `updateTopic(id, patch)`, `deleteTopic`, `broadcasts`, `getBroadcast` (with `totals` and the addresses that bounced or complained), `createBroadcast({ name, subject, body, html, fromName, target })`, `updateBroadcast(id, patch)`, `deleteBroadcast`, `previewBroadcast`, `requestBroadcast`. Ids are checked client-side (`con_`, `seg_`, `top_`, `bc_` + 16 hex characters). `plan()` now also carries `metrics_days` and `audience_contacts`.

## An agent signs itself up (0.10.0)

```js
// no account and no key: a static call
const made = await PulrClient.signUp({ username: 'research-bot', humanEmail: 'you@example.com' })
// made.api_key is shown once: store it. made.inbox is research-bot@mail.pulr.ai
const pulr = new PulrClient({ apiKey: made.api_key })

await pulr.agent()                 // { status: 'awaiting_code', limits: { may_email: ['you@example.com'], file_links: false }, claim_url, ... }
await pulr.agentVerify('123456')   // the six digits you@example.com was emailed -> { verified: true, status: 'verified', warmup }
```

Until a person stands behind it the workspace is receive-only: it reads email, writes drafts and keeps private files, but sends nothing and makes no file links (403 `human_required`). `humanEmail` can be left out and given later with `agentHuman(email)`; the person named is emailed a six-digit code, good for 24 hours and ten tries, and until it comes back the agent may email only them. Instead of a code, the person can paste the key at `made.claim_url` while signed in. Either way the workspace becomes theirs on the Free plan.

`agent()` answers `receive_only`, `awaiting_code` or `verified` (also for a workspace a person created, with `self_signup: false`). For a week after verification `warmup` shows `recipients_allowed` and `recipients_used`: 3 different new recipients in the first hour, 5 in the first day, 10 in the first week. A send over that answers 429 `warmup_limit` and the email stays a draft.

Errors: 400 `invalid_username`, 400 `username_reserved`, 409 `username_taken`, 429 `rate_limited` or `signups_paused`; `agentVerify`: 400 `bad_code` (with `attempts_left` on `err.body`), 400 `code_expired`, 429 `too_many_attempts`, 403 `workspace_limit` (the human's account is full; the code stays good); `agentHuman`: 403 `human_change_limit` after the person has been changed twice, 409 `already_verified`.

## Scheduled send, cancel and idempotency keys (0.9.0)

```js
// send later: a Date, or an ISO 8601 string with a zone, in the future and at most 30 days ahead
const later = await pulr.mailSend({ to: 'customer@example.com', subject: 'Reminder', text: 'See you tomorrow.',
  sendAt: new Date(Date.now() + 60 * 60 * 1000) })
// later.status: 'scheduled' with later.send_at, or 'awaiting_approval' when the owner reviews outgoing mail
await pulr.mailCancelSend(later.id)                         // not sent: it is a draft again

// safe to retry: the same key with the same email returns the email already made
await pulr.mailSend({ to: 'customer@example.com', subject: 'Receipt 1042', text: 'Thank you.', idempotencyKey: 'receipt-1042' })
```

`sendAt` also works on `mailCompose`, `mailDraftReply` and `mailUpdateDraft` (`sendAt: null` clears it; left out, the draft keeps its time). `mailRequestApproval(draftId, revision, { sendAt })` sets or clears it as the draft is sent. A string must name its zone: `'2026-12-01T09:30:00Z'` or `'2026-12-01T09:30:00-05:00'`. `mailSendStatus(id)` answers `scheduled` with `send_at` until the time comes.

`mailCancelSend(emailId)` takes back an email that has not left yet and resolves to `{ id, status: 'cancelled', thread_id }`. When nothing is queued it answers 409 `email_not_queued`.

`idempotencyKey` is 1 to 256 printable ASCII characters with no spaces. A key is kept for 24 hours and belongs to the API key that used it. The same key with a different email answers 409 `idempotency_key_reused`.

Errors: 400 `invalid_send_at` (no zone, or not in the future), 400 `send_at_too_late` (more than 30 days ahead, or after the email being answered stops being kept), 400 `invalid_idempotency_key`.
