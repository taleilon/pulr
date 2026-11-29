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
}
function requireId(kind, value, name) {
  const v = typeof value === 'string' ? value.trim() : ''
  if (!ID[kind].re.test(v)) throw new Error(`${name} must look like ${ID[kind].example} (got ${JSON.stringify(value)})`)
  return v
}
const seg = (kind, value, name) => encodeURIComponent(requireId(kind, value, name))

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

  /** Authenticated request. `raw: true` returns the body as a Buffer regardless of content-type. */
  async #req(method, p, body, { raw = false } = {}) {
    const payload = body === undefined ? undefined : JSON.stringify(body)
    const url = this.baseUrl + p
    let r
    try {
      r = await fetch(url, {
        method,
        headers: { authorization: `Bearer ${this.apiKey}`, ...(payload !== undefined ? { 'content-type': 'application/json' } : {}) },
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
  /** Reply to a message. `submit: true` freezes it for sending (sent at once if the owner's policy allows). */
  async mailDraftReply({ messageId, text, html, artifactIds, fileDelivery, submit = false }) {
    const saved = await this.#req('POST', '/v1/email/drafts', { message_id: requireId('email', messageId, 'messageId'), text, html, artifact_ids: artifactIds, file_delivery: fileDelivery })
    return submit ? this.mailRequestApproval(saved.draft.id, saved.draft.revision) : saved
  }
  /** Write a new email (to + cc ≤ 10). Files go as links, or as attachments with fileDelivery: 'attach'. */
  async mailCompose({ to, cc, subject, text, html, artifactIds, fileDelivery, submit = false }) {
    const saved = await this.#req('POST', '/v1/email/drafts', { to, cc, subject, text, html, artifact_ids: artifactIds, file_delivery: fileDelivery })
    return submit ? this.mailRequestApproval(saved.draft.id, saved.draft.revision) : saved
  }
  /** Edit a draft (fields left out keep their value) and reset its approval. */
  mailUpdateDraft(draftId, { revision, text, html, to, cc, subject, artifactIds, fileDelivery }) { return this.#req('PUT', '/v1/email/drafts/' + seg('draft', draftId, 'draftId'), { revision, text, html, to, cc, subject, artifact_ids: artifactIds, file_delivery: fileDelivery }) }
  /** Custom email domains (needs the "manage" email permission). */
  /** `returnPath` is one DNS label for the bounce subdomain (default "bounce"), e.g. "send" for send.<domain>. */
  mailAddDomain(domain, { returnPath } = {}) { return this.#req('POST', '/v1/mailbox/domains', { domain, ...(returnPath ? { return_path: returnPath } : {}) }) }
  mailCheckDomain(domain) { return this.#req('POST', '/v1/mailbox/domains/' + encodeURIComponent(domain) + '/check', {}) }
  mailRemoveDomain(domain) { return this.#req('DELETE', '/v1/mailbox/domains/' + encodeURIComponent(domain)) }
  mailRequestApproval(draftId, revision) { return this.#req('POST', '/v1/email/drafts/' + seg('draft', draftId, 'draftId') + '/request-approval', { revision }) }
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

  /** New capability URL with its own TTL/limits/restrictions. */
  share(artifactId, opts = {}) {
    return this.#req('POST', `/v1/artifacts/${seg('artifact', artifactId, 'artifactId')}/share`, {
      expires_in: opts.expiresIn,
      max_downloads: opts.maxDownloads,
      recipient: opts.recipient,
      restrictions: opts.restrictions,
      notify: opts.notify,
    })
  }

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

  /** Every workspace on this account (account-scoped key required). Returns {workspaces}. */
  workspaces() { return this.#req('GET', '/v1/account/workspaces') }

  /** Create a workspace on this account. Returns its id, address and owner key (shown once). */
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

  /** Storage and activity counters for this workspace. */
  usage() { return this.#req('GET', '/v1/usage') }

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
   *  workspace owner reviews outgoing mail. Pass `replyToMessageId` instead of `to` and `subject` to answer an email in its thread. */
  mailSend({ to, cc, subject, text, html, artifactIds, fileDelivery, replyToMessageId } = {}) {
    const list = v => v == null || Array.isArray(v) ? v : [v]
    return this.#req('POST', '/v1/emails', { ...(replyToMessageId ? { reply_to_message_id: requireId('email', replyToMessageId, 'replyToMessageId') } : { to: list(to), cc: list(cc), subject }), text, html, artifact_ids: artifactIds, file_delivery: fileDelivery })
  }
  /** Archive a conversation (by the thread_id of any email in it): reversible, deletes nothing. Needs the "manage" email permission. */
  mailArchive(threadId) { return this.#req('POST', '/v1/email/threads/' + seg('thread', threadId, 'threadId') + '/folder', { folder: 'archive' }) }
  /** Move an archived conversation back to the inbox. */
  mailUnarchive(threadId) { return this.#req('POST', '/v1/email/threads/' + seg('thread', threadId, 'threadId') + '/folder', { folder: 'inbox' }) }
  /** Where one sent email is now: queued, submitted, delivered, bounced… */
  mailSendStatus(emailId) { return this.#req('GET', '/v1/emails/' + seg('draft', emailId, 'emailId')) }

  // ---- the workspace's plan, its limits and what has been used
  plan() { return this.#req('GET', '/v1/billing') }

  // ---- webhooks: endpoints, the events each one gets, the delivery log
  webhookEvents() { return this.#req('GET', '/v1/webhooks/events') }
  webhookList() { return this.#req('GET', '/v1/webhooks') }
  /** Register an HTTPS endpoint. Leave `events` out for every event. The answer carries `signing_secret`, shown only now and on rotation. */
  webhookCreate(endpoint, { events } = {}) { return this.#req('POST', '/v1/webhooks', { endpoint, events }) }
  webhookGet(webhookId) { return this.#req('GET', '/v1/webhooks/' + seg('webhook', webhookId, 'webhookId')) }
  /** Change the URL, the events, or the status ("enabled" | "disabled"). */
  webhookUpdate(webhookId, { endpoint, events, status } = {}) { return this.#req('PATCH', '/v1/webhooks/' + seg('webhook', webhookId, 'webhookId'), { endpoint, events, status }) }
  webhookDelete(webhookId) { return this.#req('DELETE', '/v1/webhooks/' + seg('webhook', webhookId, 'webhookId')) }
  webhookRotateSecret(webhookId) { return this.#req('POST', '/v1/webhooks/' + seg('webhook', webhookId, 'webhookId') + '/rotate-secret', {}) }
  /** Sends a `webhook.test` event to the endpoint. */
  webhookTest(webhookId) { return this.#req('POST', '/v1/webhooks/' + seg('webhook', webhookId, 'webhookId') + '/test', {}) }
  webhookDeliveries(webhookId, { limit = 25, offset = 0 } = {}) { return this.#req('GET', '/v1/webhooks/' + seg('webhook', webhookId, 'webhookId') + '/deliveries?' + new URLSearchParams({ limit: String(limit), offset: String(offset) })) }
  /** One delivery with its payload. */
  webhookDelivery(webhookId, deliveryId) { return this.#req('GET', '/v1/webhooks/' + seg('webhook', webhookId, 'webhookId') + '/deliveries/' + seg('delivery', deliveryId, 'deliveryId')) }
  /** Sends a stored delivery again, as a new message with the same payload. */
  webhookReplay(webhookId, deliveryId) { return this.#req('POST', '/v1/webhooks/' + seg('webhook', webhookId, 'webhookId') + '/deliveries/' + seg('delivery', deliveryId, 'deliveryId') + '/replay', {}) }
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
