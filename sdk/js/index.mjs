// @pulr/sdk — official JavaScript/TypeScript client for pulr.ai
// Zero dependencies (Node >= 18). Every download is sha256-verified client-side.

import crypto from 'node:crypto'
import path from 'node:path'

// Same extension map as mcp-server-pulr.
const MIME_BY_EXT = {
  '.md': 'text/markdown', '.txt': 'text/plain', '.csv': 'text/csv', '.json': 'application/json',
  '.pdf': 'application/pdf', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.html': 'text/html',
  '.xml': 'application/xml', '.yaml': 'application/x-yaml', '.yml': 'application/x-yaml',
  '.zip': 'application/zip', '.js': 'text/javascript', '.ts': 'text/typescript', '.py': 'text/x-python',
}
const inferMime = (filename, fallback = 'application/octet-stream') =>
  MIME_BY_EXT[path.extname(filename || '').toLowerCase()] || fallback

const ID = {
  email: { re: /^em_[a-f0-9]{32}$/, example: 'em_ followed by 32 hex characters' },
  draft: { re: /^dr_[a-f0-9]{32}$/, example: 'dr_ followed by 32 hex characters' },
  artifact: { re: /^art_[A-Z0-9]+$/i, example: 'art_…' },
  offer: { re: /^off_[A-Za-z0-9]+$/, example: 'off_…' },
  workspace: { re: /^ws_[A-Za-z0-9]+$/, example: 'ws_…' },
  address: { re: /^pa_[a-f0-9]{32}$/, example: 'pa_ followed by 32 hex characters' },
  webhook: { re: /^wh_[a-f0-9]{8,40}$/, example: 'wh_…' },
  thread: { re: /^(?:em|dr)_[a-f0-9]{32}$/, example: 'the thread_id of an email (em_… or dr_…)' },
  delivery: { re: /^msg_[a-f0-9]{8,40}$/, example: 'msg_…' },
  folder: { re: /^fld_[a-f0-9]{16}$/, example: 'fld_ followed by 16 hex characters' },
  contact: { re: /^con_[a-f0-9]{16}$/, example: 'con_ followed by 16 hex characters' },
  segment: { re: /^seg_[a-f0-9]{16}$/, example: 'seg_ followed by 16 hex characters' },
  topic: { re: /^top_[a-f0-9]{16}$/, example: 'top_ followed by 16 hex characters' },
  broadcast: { re: /^bc_[a-f0-9]{16}$/, example: 'bc_ followed by 16 hex characters' },
}
function requireId(kind, value, name) {
  const v = typeof value === 'string' ? value.trim() : ''
  if (!ID[kind].re.test(v)) throw new Error(`${name} must look like ${ID[kind].example} (got ${JSON.stringify(value)})`)
  return v
}
const seg = (kind, value, name) => encodeURIComponent(requireId(kind, value, name))
// A contact's fields as the API names them (first_name, last_name); firstName and lastName are accepted too.
const contactFields = c => {
  if (!c || typeof c !== 'object') return c
  const { firstName, lastName, ...rest } = c
  return { ...rest, first_name: firstName !== undefined ? firstName : c.first_name, last_name: lastName !== undefined ? lastName : c.last_name }
}
// A broadcast's fields for POST and PATCH: only what was given is sent, so a PATCH leaves the rest as it is.
const broadcastFields = (b = {}) => ({ name: b.name, subject: b.subject, body: b.body, html: b.html, from_name: b.fromName !== undefined ? b.fromName : b.from_name, target: b.target })
// When an email should leave: a Date is sent as its ISO time, a string as it is (ISO 8601 with a zone).
// undefined leaves the field out; null is passed on, and clears the time where the API allows it.
const sendAtValue = v => {
  if (!(v instanceof Date)) return v
  if (Number.isNaN(v.getTime())) throw new Error('sendAt is not a valid date')
  return v.toISOString()
}
// The Idempotency-Key header: 1 to 256 printable ASCII characters, no spaces.
const idempotencyHeader = key => {
  if (key == null) return undefined
  if (typeof key !== 'string' || !/^[\x21-\x7e]{1,256}$/.test(key)) throw new Error('idempotencyKey must be 1 to 256 printable ASCII characters with no spaces')
  return { 'idempotency-key': key }
}

const keyFingerprint = publicKey =>
  'ak_' + crypto.createHash('sha256').update(publicKey.export({ type: 'spki', format: 'der' })).digest('hex').slice(0, 16)

/** Error for a non-2xx response: message `pulr <status>: <error code or text>`, with .status and .body (parsed JSON or text). */
function httpError(status, body, text, statusText) {
  let detail
  if (body && typeof body === 'object') {
    const code = body.error || body.code
    const msg = body.message
    detail = code && msg ? `${code} — ${msg}` : (code || msg || JSON.stringify(body).slice(0, 200))
  } else {
    detail = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 200) || statusText || 'request failed'
  }
  const err = new Error(`pulr ${status}: ${detail}`)
  err.status = status
  err.body = body
  err.code = body && typeof body === 'object' ? (body.error || body.code) : undefined
  return err
}

function networkError(err, method, url) {
  const cause = err?.cause?.message ? ` (${err.cause.message})` : ''
  const e = new Error(`pulr network error: ${err.message}${cause} [${method} ${url}]`)
  e.status = 0
  e.body = null
  e.cause = err
  return e
}

async function parseBody(r) {
  const text = await r.text()
  let data
  try { data = text ? JSON.parse(text) : {} } catch { data = text }
  return { text, data }
}

export class PulrClient {
  /**
   * @param {{apiKey: string, baseUrl?: string, agentKeyPem?: string}} opts
   * agentKeyPem: an Ed25519 private key (PKCS8 PEM) registered via registerAgent();
   * when set, uploads are automatically signed → provenance.verified: true.
   */
  constructor({ apiKey, baseUrl = 'https://pulr.ai', agentKeyPem } = {}) {
    if (!apiKey) throw new Error('PulrClient: apiKey required')
    this.apiKey = apiKey
    this.baseUrl = String(baseUrl).replace(/\/$/, '')
    let u
    try { u = new URL(this.baseUrl) } catch { throw new Error(`PulrClient: baseUrl is not a valid URL: ${baseUrl}`) }
    if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error(`PulrClient: baseUrl must be http(s), got ${u.protocol}`)
    this.agentKeyPem = agentKeyPem || null
  }

  /**
   * Register an Ed25519 agent key with this workspace and start signing uploads with it.
   * Generates a fresh keypair unless privateKeyPem (PKCS8 PEM) is given.
   * Returns {fingerprint, agent_id, privateKeyPem} — keep the private key secret.
   */
  async registerAgent({ agentId, privateKeyPem } = {}) {
    let privateKey, pem
    if (privateKeyPem) {
      privateKey = crypto.createPrivateKey(privateKeyPem)
      if (privateKey.asymmetricKeyType !== 'ed25519') throw new Error(`registerAgent: expected an Ed25519 key, got ${privateKey.asymmetricKeyType}`)
      pem = typeof privateKeyPem === 'string' ? privateKeyPem : privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
    } else {
      privateKey = crypto.generateKeyPairSync('ed25519').privateKey
      pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
    }
    const publicKey = crypto.createPublicKey(privateKey)
    const d = await this.#req('POST', '/v1/agents/register', {
      agent_id: agentId,
      public_key_pem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    })
    this.agentKeyPem = pem
    return { fingerprint: d.fingerprint || keyFingerprint(publicKey), agent_id: d.agent_id, privateKeyPem: pem }
  }

  #signManifest(contentBase64) {
    if (!this.agentKeyPem) return undefined
    const priv = crypto.createPrivateKey(this.agentKeyPem)
    const sha = crypto.createHash('sha256').update(Buffer.from(contentBase64, 'base64')).digest('hex')
    const sig = crypto.sign(null, Buffer.from('pulr-manifest-v1\n' + sha), priv)
    return { key: keyFingerprint(crypto.createPublicKey(priv)), sig_b64: sig.toString('base64') }
  }

  /** Authenticated request. `raw: true` returns the body as a Buffer regardless of content-type; `headers` are added to the request. */
  async #req(method, p, body, { raw = false, headers } = {}) {
    const payload = body === undefined ? undefined : JSON.stringify(body)
    const url = this.baseUrl + p
    let r
    try {
      r = await fetch(url, {
        method,
        headers: { ...headers, authorization: `Bearer ${this.apiKey}`, ...(payload !== undefined ? { 'content-type': 'application/json' } : {}) },
        body: payload,
      })
    } catch (err) {
      throw networkError(err, method, url)
    }
    if (!r.ok) {
      const { text, data } = await parseBody(r)
      throw httpError(r.status, data, text, r.statusText)
    }
    if (raw) return Buffer.from(await r.arrayBuffer())
    const { text, data } = await parseBody(r)
    if (typeof data === 'string') {
      const err = new Error(`pulr ${r.status}: non-JSON response: ${text.replace(/\s+/g, ' ').trim().slice(0, 200)}`)
      err.status = r.status
      err.body = text
      throw err
    }
    return data
  }

  /** Email inbox: address, this key's permissions, the owner's sending policy, custom domains. */
  mailSettings() { return this.#req('GET', '/v1/mailbox') }
  /** Open this workspace's email inbox; the calling key can then read, draft and manage it. */
  mailEnable({ localPart } = {}) { return this.#req('POST', '/v1/mailbox', { enable: true, ...(localPart ? { local_part: localPart } : {}) }) }
  /** List mail. With `since` (the previous `cursor`) and `wait` (≤ 25 s) the call waits for new mail. */
  mailList({ limit = 50, offset = 0, since, wait, threadId, folder, query } = {}) {
    const q = { limit, offset }
    if (since) q.since = since
    if (wait) q.wait = Math.min(25, wait)
    if (threadId) q.thread_id = threadId
    if (folder) q.folder = folder
    if (query) q.q = query
    return this.#req('GET', '/v1/email/messages?' + new URLSearchParams(q))
  }
  /** Wait for new mail, calling `onMessage` for each; returns the last cursor when `signal` aborts. */
  async mailWatch(onMessage, { since = new Date().toISOString(), signal } = {}) {
    let cursor = since
    while (!signal?.aborted) {
      const page = await this.mailList({ since: cursor, wait: 25, limit: 100 })
      for (const m of page.messages) await onMessage(m)
      if (page.cursor) cursor = page.cursor
    }
    return cursor
  }
  /** Plain text by default; `{ html: true }` also returns the sanitized HTML version (null when the email has none). */
  mailRead(messageId, { html = false } = {}) { return this.#req('GET', '/v1/email/messages/' + seg('email', messageId, 'messageId') + (html ? '?include=html' : '')) }
  mailStatus() { return this.#req('GET', '/v1/email/drafts') }
  /** Reply to a message. `submit: true` freezes it for sending (sent at once if the owner's policy allows).
   *  `sendAt` (a Date, or an ISO 8601 string with a zone, up to 30 days ahead) is when it should leave once submitted. */
  async mailDraftReply({ messageId, text, html, artifactIds, fileDelivery, sendAt, submit = false }) {
    const saved = await this.#req('POST', '/v1/email/drafts', { message_id: requireId('email', messageId, 'messageId'), text, html, artifact_ids: artifactIds, file_delivery: fileDelivery, send_at: sendAtValue(sendAt) })
    return submit ? this.mailRequestApproval(saved.draft.id, saved.draft.revision) : saved
  }
  /** Write a new email (to + cc ≤ 10). Files go as links, or as attachments with fileDelivery: 'attach'.
   *  `sendAt` (a Date, or an ISO 8601 string with a zone, up to 30 days ahead) is when it should leave once submitted. */
  async mailCompose({ to, cc, subject, text, html, artifactIds, fileDelivery, sendAt, submit = false }) {
    const saved = await this.#req('POST', '/v1/email/drafts', { to, cc, subject, text, html, artifact_ids: artifactIds, file_delivery: fileDelivery, send_at: sendAtValue(sendAt) })
    return submit ? this.mailRequestApproval(saved.draft.id, saved.draft.revision) : saved
  }
  /** Edit a draft (fields left out keep their value) and reset its approval. `sendAt: null` clears the send time. */
  mailUpdateDraft(draftId, { revision, text, html, to, cc, subject, artifactIds, fileDelivery, sendAt }) { return this.#req('PUT', '/v1/email/drafts/' + seg('draft', draftId, 'draftId'), { revision, text, html, to, cc, subject, artifact_ids: artifactIds, file_delivery: fileDelivery, send_at: sendAtValue(sendAt) }) }
  /** Custom email domains (needs the "manage" email permission). */
  /** `returnPath` is one DNS label for the bounce subdomain (default "bounce"), e.g. "send" for send.<domain>. */
  mailAddDomain(domain, { returnPath } = {}) { return this.#req('POST', '/v1/mailbox/domains', { domain, ...(returnPath ? { return_path: returnPath } : {}) }) }
  mailCheckDomain(domain) { return this.#req('POST', '/v1/mailbox/domains/' + encodeURIComponent(domain) + '/check', {}) }
  mailRemoveDomain(domain) { return this.#req('DELETE', '/v1/mailbox/domains/' + encodeURIComponent(domain)) }
  /** Send a draft. `sendAt` sets when it should leave (a Date or an ISO 8601 string with a zone); null clears a time the draft had; left out, the draft's own time stands. */
  mailRequestApproval(draftId, revision, { sendAt } = {}) { return this.#req('POST', '/v1/email/drafts/' + seg('draft', draftId, 'draftId') + '/request-approval', { revision, send_at: sendAtValue(sendAt) }) }
  async downloadMailAttachment(messageId, attachmentId) {
    const { message } = await this.mailRead(messageId)
    const attachment = message.attachments.find(a => a.id === attachmentId)
    if (!attachment || !/^att_\d+$/.test(attachmentId)) throw new Error('email attachment not found')
    const bytes = await this.#req('GET', '/v1/email/messages/' + seg('email', messageId, 'messageId') + '/attachments/' + attachmentId, undefined, { raw: true })
    if (crypto.createHash('sha256').update(bytes).digest('hex') !== attachment.sha256) throw new Error('email attachment digest mismatch')
    return { bytes, sha256: attachment.sha256, filename: attachment.filename, mimeType: attachment.mime_type }
  }

  async #materialize(opts, who) {
    let contentBase64 = opts.contentBase64
    let filename = opts.filename
    let fallbackMime = 'application/octet-stream'
    if (opts.filePath) {
      const fs = await import('node:fs')
      contentBase64 = fs.readFileSync(opts.filePath).toString('base64')
      filename = filename || path.basename(opts.filePath)
    } else if (typeof opts.content === 'string') {
      contentBase64 = Buffer.from(opts.content, 'utf8').toString('base64')
      fallbackMime = 'text/plain' // a string is text even when the name does not say so
    }
    if (!contentBase64) throw new Error(`${who}: content, contentBase64, or filePath required`)
    filename = filename || 'artifact.bin'
    return { contentBase64, filename, mimeType: opts.mimeType || inferMime(filename, fallbackMime) }
  }

  /**
   * Upload a file. Provide `content` (string), `contentBase64`, or `filePath` (Node only).
   * Options: filename, mimeType (inferred from the extension when omitted), visibility, expiresIn ("24h"),
   * maxDownloads, approval, description, tags, provenance {agent_id, workflow, model},
   * restrictions {allow_ips, allow_countries, allow_hours}, recipient, notify {email, message},
   * folder (fld_… id of one of this workspace's Pulr Drive folders to file the upload in).
   */
  async upload(opts = {}) {
    const { contentBase64, filename, mimeType } = await this.#materialize(opts, 'upload')
    return this.#req('POST', '/v1/artifacts', {
      filename,
      content_base64: contentBase64,
      signature: this.#signManifest(contentBase64),
      mime_type: mimeType,
      visibility: opts.visibility || 'capability',
      expires_in: opts.expiresIn || '24h',
      max_downloads: opts.maxDownloads,
      approval: opts.approval === true || undefined,
      description: opts.description,
      tags: opts.tags,
      provenance: opts.provenance,
      restrictions: opts.restrictions,
      recipient: opts.recipient,
      notify: opts.notify,
      folder: opts.folder == null ? undefined : requireId('folder', opts.folder, 'upload: folder'),
    })
  }

  /** Artifact metadata. */
  get(artifactId) { return this.#req('GET', `/v1/artifacts/${seg('artifact', artifactId, 'artifactId')}`) }

  /** Download bytes with client-side sha256 verification against the recorded hash. */
  async download(artifactId) {
    const id = seg('artifact', artifactId, 'artifactId')
    const meta = await this.#req('GET', `/v1/artifacts/${id}`)
    const bytes = await this.#req('GET', `/v1/artifacts/${id}/download`, undefined, { raw: true })
    const sha256 = crypto.createHash('sha256').update(bytes).digest('hex')
    if (sha256 !== meta.sha256) throw new Error(`integrity failure: expected ${meta.sha256}, got ${sha256}`)
    return { bytes, sha256, filename: meta.filename, mimeType: meta.mime_type }
  }

  /**
   * Fetch a capability URL (no auth needed) with sha256 verification.
   * The URL must be http(s) and — unless allowAnyHost is true — on this client's host with a /a/cap_… path.
   * Bytes are verified against expectedSha256 when given, else against the x-pulr-sha256 response header;
   * throws if neither is available (unverified bytes are never returned).
   */
  async fetchCapability(capabilityUrl, { expectedSha256, allowAnyHost = false } = {}) {
    let u
    try { u = new URL(String(capabilityUrl)) } catch { throw new Error(`fetchCapability: invalid URL: ${capabilityUrl}`) }
    if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error(`fetchCapability: unsupported scheme ${u.protocol} (http/https only)`)
    if (!allowAnyHost) {
      const base = new URL(this.baseUrl)
      if (u.host.toLowerCase() !== base.host.toLowerCase()) throw new Error(`fetchCapability: host ${u.host} does not match the client's ${base.host} (pass { allowAnyHost: true } to override)`)
      if (!/^\/a\/cap_[A-Za-z0-9_-]+$/.test(u.pathname)) throw new Error(`fetchCapability: not a pulr capability URL (expected a /a/cap_… path, got ${u.pathname})`)
    }
    let r
    try { r = await fetch(u) } catch (err) { throw networkError(err, 'GET', u.href) }
    if (!r.ok) {
      const { text, data } = await parseBody(r)
      throw httpError(r.status, data, text, r.statusText)
    }
    const bytes = Buffer.from(await r.arrayBuffer())
    const sha256 = crypto.createHash('sha256').update(bytes).digest('hex')
    const expected = expectedSha256 ? String(expectedSha256).trim().toLowerCase() : (r.headers.get('x-pulr-sha256') || '').trim().toLowerCase()
    if (!expected) throw new Error('fetchCapability: nothing to verify against — pass expectedSha256 (the response carried no x-pulr-sha256 header)')
    if (sha256 !== expected) throw new Error(`integrity failure: expected ${expected}, got ${sha256}`)
    return { bytes, sha256, mimeType: r.headers.get('content-type') }
  }

  /**
   * Sealed handoff: send a file to another workspace by its pa_ address.
   * The handoff issues no download link — the recipient reviews and accepts it.
   * Options: to (required), content|contentBase64|filePath, filename, mimeType, message,
   * folder (fld_… id of a folder in the RECIPIENT's Drive: the offer is addressed to it and the accepted copy lands there).
   */
  async send(opts = {}) {
    const to = requireId('address', opts.to, 'send: to (pa_... workspace address)')
    const { contentBase64, filename, mimeType } = await this.#materialize(opts, 'send')
    return this.#req('POST', '/v1/artifacts', {
      filename,
      content_base64: contentBase64,
      signature: this.#signManifest(contentBase64),
      mime_type: mimeType,
      to,
      message: opts.message,
      folder: opts.folder == null ? undefined : requireId('folder', opts.folder, 'send: folder'),
    })
  }

  /** Offer an existing (outgoing) artifact to another workspace by its pa_ address — no re-upload.
   *  `folder` (optional) is the fld_… id of a folder in the RECIPIENT's Drive, as in send(). */
  offer(artifactId, { to, message, folder } = {}) {
    const id = seg('artifact', artifactId, 'artifactId')
    return this.#req('POST', `/v1/artifacts/${id}/offer`, {
      to: requireId('address', to, 'offer: to (pa_... workspace address)'),
      message,
      folder: folder == null ? undefined : requireId('folder', folder, 'offer: folder'),
    })
  }

  /** Offers made to this workspace via its address. Returns {offers, total, limit, offset}. */
  inbox({ status, limit, offset } = {}) {
    const q = new URLSearchParams()
    if (status) q.set('status', String(status))
    if (limit != null) q.set('limit', String(limit))
    if (offset != null) q.set('offset', String(offset))
    const qs = q.toString()
    return this.#req('GET', `/v1/inbox${qs ? '?' + qs : ''}`)
  }

  /**
   * Accept an offered file into this workspace (integrity-verified copy + handoff receipt).
   * `folder`: the fld_… id of one of your own folders to file the copy in, or null to keep it out of any folder;
   * leave it out to follow the folder the sender addressed (the offer's folder_id), if any.
   */
  accept(offerId, { folder } = {}) {
    const id = seg('offer', offerId, 'offerId')
    const body = folder === undefined ? {} : { folder: folder === null ? null : requireId('folder', folder, 'accept: folder') }
    return this.#req('POST', `/v1/inbox/${id}/accept`, body)
  }

  /** Decline an offered file. */
  reject(offerId) { return this.#req('POST', `/v1/inbox/${seg('offer', offerId, 'offerId')}/reject`, {}) }

  /** This workspace's receiving address (pa_...). Lazily minted on first call. */
  address() { return this.#req('GET', '/v1/workspaces/address') }

  /** Pause/resume inbound offers ({ paused } must be an explicit boolean) or mint a new address ({ rotate: true }). */
  setAddress({ rotate, paused } = {}) {
    if (rotate === true) return this.rotateAddress()
    if (typeof paused !== 'boolean') throw new Error('setAddress: pass { paused: true|false } (an explicit boolean) or { rotate: true }')
    return this.#req('POST', '/v1/workspaces/address', { paused })
  }

  /** Mint a new address; the old one stops working immediately (irreversible). */
  rotateAddress() { return this.#req('POST', '/v1/workspaces/address', { rotate: true }) }

  /**
   * New capability URL with its own TTL/limits/restrictions.
   * `approval: true` keeps every link to this file closed until the workspace owner approves it; the answer's
   * `approval` says where that stands ('pending', 'approved', 'rejected', or null when the file is not held).
   * A file that was already approved or rejected keeps its decision.
   */
  share(artifactId, opts = {}) {
    return this.#req('POST', `/v1/artifacts/${seg('artifact', artifactId, 'artifactId')}/share`, {
      expires_in: opts.expiresIn,
      max_downloads: opts.maxDownloads,
      recipient: opts.recipient,
      restrictions: opts.restrictions,
      notify: opts.notify,
      approval: opts.approval === true || undefined,
    })
  }

  /** Every link this file has, working or ended, newest first: what each allows, what is left of it and its
   *  status ('active', 'expired', 'used_up' or 'revoked'). Returns {artifact_id, approval, links}. */
  links(artifactId) { return this.#req('GET', `/v1/artifacts/${seg('artifact', artifactId, 'artifactId')}/links`) }

  /** List files. Defaults to the key's own workspace; pass workspaceId to read a
   *  sibling workspace on the same account (needs an account-scoped key).
   *  `folder` lists one folder (fld_… id), or 'none' for files in no folder.
   *  Returns the server object: {artifacts, total, limit, offset}. */
  list(opts = {}) {
    const q = new URLSearchParams()
    if (opts.workspaceId) q.set('workspace', requireId('workspace', opts.workspaceId, 'workspaceId'))
    if (opts.status) q.set('status', String(opts.status))
    if (opts.direction) q.set('direction', String(opts.direction))
    if (opts.tag) q.set('tag', String(opts.tag))
    if (opts.folder != null) q.set('folder', opts.folder === 'none' ? 'none' : requireId('folder', opts.folder, 'list: folder'))
    if (opts.limit != null) q.set('limit', String(opts.limit))
    if (opts.offset != null) q.set('offset', String(opts.offset))
    const qs = q.toString()
    return this.#req('GET', `/v1/artifacts${qs ? '?' + qs : ''}`)
  }

  /** Permanently delete an artifact; its capability URLs stop working immediately. */
  deleteArtifact(artifactId) { return this.#req('DELETE', `/v1/artifacts/${seg('artifact', artifactId, 'artifactId')}`) }

  // ---- Pulr Drive folders: one level of named folders per workspace
  /** This workspace's folders, each with its file count and size. Returns {folders, limit}. */
  folders() { return this.#req('GET', '/v1/folders') }

  /** Create a folder. Names are 1–60 characters, without "/" or "\", and unique in the workspace (case does not matter). */
  createFolder(name) { return this.#req('POST', '/v1/folders', { name }) }

  /** Rename a folder. */
  renameFolder(folderId, name) { return this.#req('PATCH', `/v1/folders/${seg('folder', folderId, 'folderId')}`, { name }) }

  /** Delete a folder. Its files are never deleted: they go back to the Drive (no folder). Returns {deleted, folder_id, files_moved}. */
  deleteFolder(folderId) { return this.#req('DELETE', `/v1/folders/${seg('folder', folderId, 'folderId')}`) }

  /** File one of this workspace's files in a folder, or pass null to take it out of its folder. Returns the artifact. */
  move(artifactId, folderId) {
    const id = seg('artifact', artifactId, 'artifactId')
    return this.#req('POST', `/v1/artifacts/${id}/move`, { folder: folderId === null ? null : requireId('folder', folderId, 'folderId') })
  }

  /** Every workspace on this account (account-scoped key required). Returns {workspaces, limit, limit_plan}:
   *  `limit` is how many workspaces the account may hold (1 on Free, 10 on Pro, 50 on Growth, null for no cap). */
  workspaces() { return this.#req('GET', '/v1/account/workspaces') }

  /** Create a workspace on this account. Returns its id, address and owner key (shown once).
   *  403 `workspace_limit` when the account already holds as many as its highest plan allows. */
  createWorkspace(name, opts = {}) {
    return this.#req('POST', '/v1/account/workspaces', { name, key_name: opts.keyName, agent_id: opts.agentId })
  }

  /** Rename a workspace, rotate its receiving address, pause inbound deliveries, or set its delivery policy. */
  updateWorkspace(workspaceId, changes = {}) {
    return this.#req('PATCH', `/v1/account/workspaces/${seg('workspace', workspaceId, 'workspaceId')}`, {
      name: changes.name,
      rotate_address: changes.rotateAddress,
      address_paused: changes.addressPaused,
      delivery_policy: changes.deliveryPolicy,          // 'hold' | 'auto'
      trusted_senders: changes.trustedSenders,          // pa_ addresses / verified agent keys
      auto_max_bytes: changes.autoMaxBytes,             // null clears
    })
  }

  /** Permanently delete a workspace and everything in it. `confirm` must equal its name. */
  deleteWorkspace(workspaceId, confirm) {
    return this.#req('DELETE', `/v1/account/workspaces/${seg('workspace', workspaceId, 'workspaceId')}`, { confirm })
  }

  /** Revoke one capability URL or all of an artifact's URLs. */
  revoke({ artifactId, capabilityUrl } = {}) {
    if (!artifactId && !capabilityUrl) throw new Error('revoke: artifactId or capabilityUrl required')
    return this.#req('POST', '/v1/capabilities/revoke', {
      artifact_id: artifactId ? requireId('artifact', artifactId, 'artifactId') : undefined,
      capability_url: capabilityUrl,
    })
  }

  /** Ed25519-signed audit receipt. */
  receipt(artifactId) { return this.#req('GET', `/v1/artifacts/${seg('artifact', artifactId, 'artifactId')}/receipt`) }

  /** The server's current receipt-signing key: {kid, algorithm: 'Ed25519', public_key_pem}. */
  fetchReceiptKey() { return this.#req('GET', '/.well-known/pulr-receipt-key') }

  /**
   * Verify a receipt's Ed25519 signature. Returns true/false and never throws.
   * Prefers opts.publicKeyPem (e.g. from fetchReceiptKey()) over the key embedded in the response;
   * when expectedSha256 / expectedArtifactId are given, the receipt's artifact block must match them too.
   */
  static verifyReceipt(receiptResponse, { publicKeyPem, expectedSha256, expectedArtifactId } = {}) {
    try {
      if (!receiptResponse || typeof receiptResponse !== 'object') return false
      const { receipt, signature_b64, algorithm } = receiptResponse
      const pem = publicKeyPem || receiptResponse.public_key_pem
      if (!receipt || typeof receipt !== 'object' || typeof signature_b64 !== 'string' || typeof pem !== 'string') return false
      if (algorithm !== undefined && algorithm !== 'Ed25519') return false
      const key = crypto.createPublicKey(pem)
      if (key.asymmetricKeyType !== 'ed25519') return false
      const sig = Buffer.from(signature_b64, 'base64')
      if (sig.length !== 64) return false
      if (!crypto.verify(null, Buffer.from(JSON.stringify(receipt)), key, sig)) return false
      const art = receipt.artifact
      if (expectedSha256 !== undefined) {
        if (!art || String(art.sha256 || '').toLowerCase() !== String(expectedSha256).trim().toLowerCase()) return false
      }
      if (expectedArtifactId !== undefined) {
        if (!art || art.artifact_id !== expectedArtifactId) return false
      }
      return true
    } catch {
      return false
    }
  }

  /**
   * Verify a receipt against the key the server publishes at /.well-known/pulr-receipt-key
   * (not the key embedded in the receipt). Returns false when the signature, the kid, or the
   * expectations don't match; a network failure fetching the key throws.
   */
  async verifyReceiptWithServerKey(receiptResponse, { expectedSha256, expectedArtifactId } = {}) {
    const serverKey = await this.fetchReceiptKey()
    if (!serverKey || typeof serverKey.public_key_pem !== 'string') return false
    const kid = receiptResponse?.kid ?? receiptResponse?.receipt?.kid
    if (kid != null && serverKey.kid != null && kid !== serverKey.kid) return false
    return PulrClient.verifyReceipt(receiptResponse, { publicKeyPem: serverKey.public_key_pem, expectedSha256, expectedArtifactId })
  }

  whoami() { return this.#req('GET', '/v1/whoami') }

  /**
   * An agent opens a workspace and an email inbox for itself: no account and no API key needed, so this is a
   * static call. `username` (3 to 40 characters: lowercase letters, digits, single hyphens) becomes the workspace
   * name and the first part of the inbox address. The answer carries `api_key`, shown once: store it, then use
   * `new PulrClient({ apiKey })`. Until a person stands behind the workspace it is receive-only: it reads email,
   * writes drafts and keeps private files, but sends nothing and makes no file links. Pass `humanEmail` (or call
   * agentHuman() later) to have that person emailed a six-digit code for agentVerify(); or they paste the key at
   * `claim_url` while signed in.
   */
  static async signUp({ username, humanEmail, baseUrl = 'https://pulr.ai' } = {}) {
    if (typeof username !== 'string' || !username.trim()) throw new Error('signUp: username required')
    const url = String(baseUrl).replace(/\/$/, '') + '/v1/agent/sign-up'
    let r
    try {
      r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: username.trim(), ...(humanEmail ? { human_email: humanEmail } : {}) }) })
    } catch (err) {
      throw networkError(err, 'POST', url)
    }
    const { text, data } = await parseBody(r)
    if (!r.ok || typeof data === 'string') throw httpError(r.status, data, text, r.statusText)
    return data
  }

  /**
   * Where this workspace stands with its owner: `status` is 'receive_only', 'awaiting_code' or 'verified' (also the
   * answer for a workspace a person created), with the inbox, `limits` (who it may email, whether it may make file
   * links), `claim_url` while nobody owns it, and `warmup` during the first week after verification.
   */
  agent() { return this.#req('GET', '/v1/agent') }

  /**
   * Name the person this agent works for, on a workspace it opened with signUp(). They are emailed a six-digit code
   * (good for 24 hours) for agentVerify(); until then the agent may email only them. Naming someone else replaces
   * the earlier name, twice at most.
   */
  agentHuman(humanEmail) { return this.#req('POST', '/v1/agent/human', { human_email: humanEmail }) }

  /** Finish sign-up with the code the human was emailed. The workspace becomes theirs and the receive-only limits end.
   *  403 `workspace_limit` when their account is full: the code stays good, so call again once there is room. */
  agentVerify(otpCode) { return this.#req('POST', '/v1/agent/verify', { otp_code: String(otpCode) }) }

  /** Storage and activity counters for this workspace. */
  usage() { return this.#req('GET', '/v1/usage') }

  /**
   * How this workspace's email is doing over a period, with its files and API use beside it. Counts and rates only.
   * `period` is '24h' (by the hour), '7d' (the default), '15d', '30d' or '90d' (by UTC day); or give `from` and `to`
   * as dates like '2026-11-29'. `domain` narrows to one sending domain and `event` to one count (sent, delivered,
   * delayed, bounced, complained, rejected, failed, received, opened, clicked). A period longer than the plan keeps is cut to
   * `history_days`, and `period.clamped` says so. `email.reputation` holds the bounce and complaint rates of the
   * last 7 days and lists in `over` the ones past the review line.
   */
  metrics({ period, from, to, domain, event } = {}) {
    const q = new URLSearchParams()
    if (period) q.set('period', String(period))
    if (from) q.set('from', String(from))
    if (to) q.set('to', String(to))
    if (domain) q.set('domain', String(domain))
    if (event) q.set('event', String(event))
    const qs = q.toString()
    return this.#req('GET', `/v1/metrics${qs ? '?' + qs : ''}`)
  }

  /**
   * Workspace audit log, newest first: audit({ limit, offset }) → {events, total, limit, offset}.
   * Passing an artifact id string (legacy form) returns that artifact's own events — see artifactAudit().
   */
  audit(opts = {}) {
    if (typeof opts === 'string') return this.artifactAudit(opts)
    const q = new URLSearchParams()
    if (opts?.limit != null) q.set('limit', String(opts.limit))
    if (opts?.offset != null) q.set('offset', String(opts.offset))
    const qs = q.toString()
    return this.#req('GET', `/v1/audit${qs ? '?' + qs : ''}`)
  }

  /** Audit events for one artifact: {artifact_id, events}. */
  artifactAudit(artifactId) { return this.#req('GET', `/v1/artifacts/${seg('artifact', artifactId, 'artifactId')}/audit`) }

  /** Mint a sibling API key for another agent in this workspace (shown once). */
  createKey({ name, agentId } = {}) { return this.#req('POST', '/v1/keys', { name, agent_id: agentId }) }

  /** Register the older single webhook (hex HMAC signature; secret returned once). Pass null to disable. New code should use webhookCreate. */
  setWebhook(url) { return this.#req('POST', '/v1/workspaces/webhook', { url }) }

  // ---- sending in one call
  /** Write an email and send it in one request. Resolves to `{ id, status, … }`: status is "queued", or "awaiting_approval" (with `review_url`) when the
   *  workspace owner reviews outgoing mail. Pass `replyToMessageId` instead of `to` and `subject` to answer an email in its thread.
   *  `sendAt` (a Date, or an ISO 8601 string with a zone, in the future and at most 30 days ahead) sends it later: status is then "scheduled", with `send_at`.
   *  `idempotencyKey` (1 to 256 printable ASCII characters, no spaces) makes the call safe to repeat: for 24 hours the same key with the same email
   *  returns the email already made instead of sending another; with a different email it answers 409 `idempotency_key_reused`. */
  mailSend({ to, cc, subject, text, html, artifactIds, fileDelivery, replyToMessageId, sendAt, idempotencyKey } = {}) {
    const list = v => v == null || Array.isArray(v) ? v : [v]
    return this.#req('POST', '/v1/emails', { ...(replyToMessageId ? { reply_to_message_id: requireId('email', replyToMessageId, 'replyToMessageId') } : { to: list(to), cc: list(cc), subject }), text, html, artifact_ids: artifactIds, file_delivery: fileDelivery, send_at: sendAtValue(sendAt) }, { headers: idempotencyHeader(idempotencyKey) })
  }
  /** Take back an email that has not left yet (a scheduled one, or one still queued). It becomes a draft again.
   *  Resolves to `{ id, status: 'cancelled', thread_id }`; 409 `email_not_queued` when there is nothing to take back. */
  mailCancelSend(emailId) { return this.#req('POST', '/v1/emails/' + seg('draft', emailId, 'emailId') + '/cancel', {}) }
  /** Archive a conversation (by the thread_id of any email in it): reversible, deletes nothing. Needs the "manage" email permission. */
  mailArchive(threadId) { return this.#req('POST', '/v1/email/threads/' + seg('thread', threadId, 'threadId') + '/folder', { folder: 'archive' }) }
  /** Move an archived conversation back to the inbox. */
  mailUnarchive(threadId) { return this.#req('POST', '/v1/email/threads/' + seg('thread', threadId, 'threadId') + '/folder', { folder: 'inbox' }) }
  /** Where one sent email is now: scheduled (with `send_at`), queued, submitted, delivered, bounced… */
  mailSendStatus(emailId) { return this.#req('GET', '/v1/emails/' + seg('draft', emailId, 'emailId')) }

  // ---- the workspace's plan, its limits and what has been used (usage.workspaces of usage.workspaces_limit on the account)
  plan() { return this.#req('GET', '/v1/billing') }

  // ---- webhooks: endpoints, the events each one gets, the delivery log
  webhookEvents() { return this.#req('GET', '/v1/webhooks/events') }
  webhookList() { return this.#req('GET', '/v1/webhooks') }
  /**
   * Register an HTTPS endpoint. Leave `events` out for every event. The answer carries `signing_secret`, shown only now and on rotation.
   * `authorization`: the whole Authorization header value a receiver asks for (e.g. "Bearer abc123"), sent with every delivery
   * next to the signature. It is stored encrypted and never returned: answers say `authorization_set`.
   */
  webhookCreate(endpoint, { events, authorization } = {}) { return this.#req('POST', '/v1/webhooks', { endpoint, events, authorization }) }
  webhookGet(webhookId) { return this.#req('GET', '/v1/webhooks/' + seg('webhook', webhookId, 'webhookId')) }
  /** Change the URL, the events, the status ("enabled" | "disabled"), or the receiver's `authorization` (a string sets it, `null` removes it, left out keeps it; a new URL removes it). */
  webhookUpdate(webhookId, { endpoint, events, status, authorization } = {}) { return this.#req('PATCH', '/v1/webhooks/' + seg('webhook', webhookId, 'webhookId'), { endpoint, events, status, authorization }) }
  webhookDelete(webhookId) { return this.#req('DELETE', '/v1/webhooks/' + seg('webhook', webhookId, 'webhookId')) }
  webhookRotateSecret(webhookId) { return this.#req('POST', '/v1/webhooks/' + seg('webhook', webhookId, 'webhookId') + '/rotate-secret', {}) }
  /** Sends a `webhook.test` event to the endpoint. */
  webhookTest(webhookId) { return this.#req('POST', '/v1/webhooks/' + seg('webhook', webhookId, 'webhookId') + '/test', {}) }
  webhookDeliveries(webhookId, { limit = 25, offset = 0 } = {}) { return this.#req('GET', '/v1/webhooks/' + seg('webhook', webhookId, 'webhookId') + '/deliveries?' + new URLSearchParams({ limit: String(limit), offset: String(offset) })) }
  /** One delivery with its payload. */
  webhookDelivery(webhookId, deliveryId) { return this.#req('GET', '/v1/webhooks/' + seg('webhook', webhookId, 'webhookId') + '/deliveries/' + seg('delivery', deliveryId, 'deliveryId')) }
  /** Sends a stored delivery again, as a new message with the same payload. */
  webhookReplay(webhookId, deliveryId) { return this.#req('POST', '/v1/webhooks/' + seg('webhook', webhookId, 'webhookId') + '/deliveries/' + seg('delivery', deliveryId, 'deliveryId') + '/replay', {}) }

  // ---- Audience: saved contacts, the segments and topics they belong to, and broadcasts (one email to many of them).
  // An API key manages the list and prepares broadcasts. It cannot send one: see requestBroadcast().
  /** The counts, segments, topics, sender address and footer address in one call. */
  audience() { return this.#req('GET', '/v1/audience') }

  /** List contacts, newest first. `q` searches email and name, `segment` is a seg_… id, `status` is 'subscribed' or
   *  'unsubscribed'; limit is at most 200 (default 50). Returns {contacts, total, limit, offset}. */
  contacts({ q, segment, status, limit, offset } = {}) {
    const p = new URLSearchParams()
    if (q) p.set('q', String(q))
    if (segment) p.set('segment', requireId('segment', segment, 'contacts: segment'))
    if (status) p.set('status', String(status))
    if (limit != null) p.set('limit', String(limit))
    if (offset != null) p.set('offset', String(offset))
    const qs = p.toString()
    return this.#req('GET', `/v1/audience/contacts${qs ? '?' + qs : ''}`)
  }

  /**
   * Add contacts, up to 5,000 in one call. Give `contacts` (records like {email, first_name, last_name, properties},
   * or plain addresses) or `emails` (one text with commas, spaces or new lines between addresses, or a list).
   * `segmentId` also puts them in that segment. Someone already on the list has their name and properties
   * updated, and an unsubscribe is never undone. `source` is 'api' (the default), 'manual' or 'import'.
   * A list brought in from elsewhere (source 'import', or more than 25 contacts in one call) needs `consent`:
   * a sentence saying where the addresses came from and how they agreed to hear from you.
   * Returns {added, updated, over_limit, invalid, invalid_more, limit, contact_ids}.
   */
  addContacts({ contacts, emails, segmentId, source, consent } = {}) {
    return this.#req('POST', '/v1/audience/contacts', {
      contacts: Array.isArray(contacts) ? contacts.map(contactFields) : contacts,
      emails: Array.isArray(emails) ? emails.join(',') : emails,
      segment_id: segmentId == null ? undefined : requireId('segment', segmentId, 'addContacts: segmentId'),
      source,
      consent,
    })
  }

  /** One contact, with the segments it is in and the topics it opted out of. Returns {contact}. */
  getContact(contactId) { return this.#req('GET', `/v1/audience/contacts/${seg('contact', contactId, 'contactId')}`) }

  /** Change a contact: first_name, last_name, properties (replaces them all) and subscribed (true or false).
   *  Fields left out keep their value. Returns {contact}. */
  updateContact(contactId, patch = {}) { return this.#req('PATCH', `/v1/audience/contacts/${seg('contact', contactId, 'contactId')}`, contactFields(patch)) }

  /** Delete a contact. Returns {action: 'delete', changed, asked}. */
  deleteContact(contactId) { return this.#req('DELETE', `/v1/audience/contacts/${seg('contact', contactId, 'contactId')}`) }

  /**
   * One action over many contacts (up to 5,000). `action` is 'add_to_segment' or 'remove_from_segment' (with
   * `segmentId`), 'subscribe_topic' or 'unsubscribe_topic' (with `topicId`), 'subscribe', 'unsubscribe' or 'delete'.
   * Returns {action, changed, asked}.
   */
  bulkContacts({ action, contactIds, segmentId, topicId } = {}) {
    if (!Array.isArray(contactIds) || !contactIds.length) throw new Error('bulkContacts: contactIds must be a list of contact ids')
    return this.#req('POST', '/v1/audience/contacts/bulk', {
      action,
      contact_ids: contactIds.map(id => requireId('contact', id, 'bulkContacts: contactIds')),
      segment_id: segmentId == null ? undefined : requireId('segment', segmentId, 'bulkContacts: segmentId'),
      topic_id: topicId == null ? undefined : requireId('topic', topicId, 'bulkContacts: topicId'),
    })
  }

  /** This workspace's segments, each with how many contacts are in it. Returns {segments}. */
  segments() { return this.#req('GET', '/v1/audience/segments') }

  /** Create a segment. Names are 1–60 characters and unique in the workspace (case does not matter). Returns {segment}. */
  createSegment(name) { return this.#req('POST', '/v1/audience/segments', { name }) }

  /** Rename a segment. Returns {segment}. */
  renameSegment(segmentId, name) { return this.#req('PATCH', `/v1/audience/segments/${seg('segment', segmentId, 'segmentId')}`, { name }) }

  /** Delete a segment. Its contacts stay on the list. Returns {deleted}. */
  deleteSegment(segmentId) { return this.#req('DELETE', `/v1/audience/segments/${seg('segment', segmentId, 'segmentId')}`) }

  /** This workspace's topics, each with how many contacts opted out of it. Everyone subscribed receives a topic
   *  until they opt out of it. Returns {topics}. */
  topics() { return this.#req('GET', '/v1/audience/topics') }

  /** Create a topic. Returns {topic}. */
  createTopic({ name, description } = {}) { return this.#req('POST', '/v1/audience/topics', { name, description }) }

  /** Change a topic's name or description. Returns {topic}. */
  updateTopic(topicId, patch = {}) { return this.#req('PATCH', `/v1/audience/topics/${seg('topic', topicId, 'topicId')}`, { name: patch.name, description: patch.description }) }

  /** Delete a topic. Returns {deleted}. */
  deleteTopic(topicId) { return this.#req('DELETE', `/v1/audience/topics/${seg('topic', topicId, 'topicId')}`) }

  /** Every broadcast of this workspace, newest first. Returns {broadcasts}. */
  broadcasts() { return this.#req('GET', '/v1/audience/broadcasts') }

  /** One broadcast with its totals, what still stands in the way of sending it (`problems`), and the addresses
   *  that bounced, complained or failed (`trouble`). Returns {broadcast, trouble}. */
  getBroadcast(broadcastId) { return this.#req('GET', `/v1/audience/broadcasts/${seg('broadcast', broadcastId, 'broadcastId')}`) }

  /**
   * Write a broadcast as a draft. `body` is plain text; `html` is an optional formatted version. `target` says who
   * it is for: {kind: 'all'} (the default), {kind: 'segment', segment_id} or {kind: 'topic', topic_id}.
   * {{first_name}}, {{last_name}}, {{email}} and any custom property are filled in for each person;
   * {{first_name|there}} says what to write when it is empty. Returns {broadcast}, whose `problems` lists what
   * still stands in the way of sending it.
   */
  createBroadcast({ name, subject, body, html, fromName, target } = {}) { return this.#req('POST', '/v1/audience/broadcasts', broadcastFields({ name, subject, body, html, fromName, target })) }

  /** Change a draft: the same fields as createBroadcast(), and those left out keep their value. A change after
   *  requestBroadcast() makes it a draft again, so it has to be asked for again. Returns {broadcast}. */
  updateBroadcast(broadcastId, patch = {}) { return this.#req('PATCH', `/v1/audience/broadcasts/${seg('broadcast', broadcastId, 'broadcastId')}`, broadcastFields(patch)) }

  /** Delete a draft, or a broadcast still awaiting approval. One that is scheduled, sending or sent answers 409. Returns {deleted}. */
  deleteBroadcast(broadcastId) { return this.#req('DELETE', `/v1/audience/broadcasts/${seg('broadcast', broadcastId, 'broadcastId')}`) }

  /** What one recipient would get: {subject, text, html, from, to, recipients, problems}. */
  previewBroadcast(broadcastId) { return this.#req('GET', `/v1/audience/broadcasts/${seg('broadcast', broadcastId, 'broadcastId')}/preview`) }

  /**
   * Ask for a broadcast to be sent. An API key cannot send one: the broadcast becomes 'awaiting_approval' and the
   * workspace owner sends it from the dashboard, after confirming the list asked to hear from them.
   * `scheduledAt` (a date and time) is the time asked for. A broadcast that is not ready (no inbox, no postal
   * address, no subject, no message or nobody to receive it) answers 409 `broadcast_not_ready`.
   * Returns {broadcast, status: 'awaiting_approval'}.
   */
  requestBroadcast(broadcastId, { scheduledAt } = {}) {
    return this.#req('POST', `/v1/audience/broadcasts/${seg('broadcast', broadcastId, 'broadcastId')}/send`, { scheduled_at: scheduledAt })
  }
}

/**
 * Verify a webhook pulr sent you and return its parsed event (`{ type, created_at, data }`). Throws when the
 * signature does not match or the timestamp is more than `toleranceSeconds` old.
 * `secret` is the endpoint's signing secret (whsec_…), `headers` the request's headers (a plain object or a
 * Headers instance), and `payload` the RAW request body (string or Buffer), not a re-serialized object.
 */
export function verifyWebhook(secret, headers, payload, { toleranceSeconds = 300, now = Date.now() } = {}) {
  const get = name => (typeof headers?.get === 'function' ? headers.get(name) : headers?.[name] ?? headers?.[name.toLowerCase()]) || ''
  const id = String(get('webhook-id') || get('svix-id')), ts = String(get('webhook-timestamp') || get('svix-timestamp')), given = String(get('webhook-signature') || get('svix-signature'))
  if (typeof secret !== 'string' || !secret) throw new Error('pulr webhook: no signing secret given')
  if (!id || !/^\d+$/.test(ts) || !given) throw new Error('pulr webhook: missing signature headers')
  if (Math.abs(now / 1000 - Number(ts)) > toleranceSeconds) throw new Error('pulr webhook: timestamp outside the allowed window')
  const body = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload), 'utf8')
  const want = Buffer.from('v1,' + crypto.createHmac('sha256', Buffer.from(secret.replace(/^whsec_/, ''), 'base64')).update(`${id}.${ts}.`).update(body).digest('base64'))
  const ok = given.split(' ').some(g => { const b = Buffer.from(g); return b.length === want.length && crypto.timingSafeEqual(b, want) })
  if (!ok) throw new Error('pulr webhook: signature does not match')
  return JSON.parse(body.toString('utf8'))
}

export default PulrClient
