// @pulr/sdk — official JavaScript/TypeScript client for pulr.ai
// Zero dependencies (Node >= 18). Every download is sha256-verified client-side.

import crypto from 'node:crypto'

export class PulrClient {
  /**
   * @param {{apiKey: string, baseUrl?: string, agentKeyPem?: string}} opts
   * agentKeyPem: an Ed25519 private key (PKCS8 PEM) registered via registerAgent();
   * when set, uploads are automatically signed → provenance.verified: true.
   */
  constructor({ apiKey, baseUrl = 'https://pulr.ai', agentKeyPem } = {}) {
    if (!apiKey) throw new Error('PulrClient: apiKey required')
    this.apiKey = apiKey
    this.baseUrl = baseUrl.replace(/\/$/, '')
    this.agentKeyPem = agentKeyPem || null
  }

  /** Generate an Ed25519 keypair and register the public key. Returns {fingerprint, privateKeyPem}. */
  async registerAgent({ agentId } = {}) {
    const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519')
    const d = await this.#req('POST', '/v1/agents/register', {
      agent_id: agentId,
      public_key_pem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    })
    this.agentKeyPem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
    return { fingerprint: d.fingerprint, agent_id: d.agent_id, privateKeyPem: this.agentKeyPem }
  }

  #signManifest(contentBase64) {
    if (!this.agentKeyPem) return undefined
    const priv = crypto.createPrivateKey(this.agentKeyPem)
    const pub = crypto.createPublicKey(priv)
    const fingerprint = 'ak_' + crypto.createHash('sha256').update(pub.export({ type: 'spki', format: 'der' })).digest('hex').slice(0, 16)
    const sha = crypto.createHash('sha256').update(Buffer.from(contentBase64, 'base64')).digest('hex')
    const sig = crypto.sign(null, Buffer.from('pulr-manifest-v1\n' + sha), priv)
    return { key: fingerprint, sig_b64: sig.toString('base64') }
  }

  async #req(method, path, body) {
    const r = await fetch(this.baseUrl + path, {
      method,
      headers: { authorization: `Bearer ${this.apiKey}`, ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    })
    const isJson = (r.headers.get('content-type') || '').includes('json')
    const data = isJson ? await r.json() : await r.arrayBuffer()
    if (!r.ok) {
      const err = new Error(`pulr ${r.status}: ${isJson ? data.message || data.error : r.statusText}`)
      err.status = r.status
      err.code = isJson ? data.error : undefined
      throw err
    }
    return data
  }

  /**
   * Upload a file. Provide `content` (string), `contentBase64`, or `filePath` (Node only).
   * Options: filename, mimeType, visibility, expiresIn ("24h"), maxDownloads, approval,
   * description, tags, provenance {agent_id, workflow, model}, restrictions {allow_ips, allow_countries, allow_hours}.
   */
  async upload(opts) {
    let contentBase64 = opts.contentBase64
    let filename = opts.filename
    if (opts.filePath) {
      const fs = await import('node:fs')
      const path = await import('node:path')
      contentBase64 = fs.readFileSync(opts.filePath).toString('base64')
      filename = filename || path.basename(opts.filePath)
    } else if (typeof opts.content === 'string') {
      contentBase64 = Buffer.from(opts.content, 'utf8').toString('base64')
    }
    if (!contentBase64) throw new Error('upload: content, contentBase64, or filePath required')
    return this.#req('POST', '/v1/artifacts', {
      filename: filename || 'artifact.bin',
      content_base64: contentBase64,
      signature: this.#signManifest(contentBase64),
      mime_type: opts.mimeType,
      visibility: opts.visibility || 'capability',
      expires_in: opts.expiresIn || '24h',
      max_downloads: opts.maxDownloads,
      approval: opts.approval === true || undefined,
      description: opts.description,
      tags: opts.tags,
      provenance: opts.provenance,
      restrictions: opts.restrictions,
      notify: opts.notify,
    })
  }

  /** Artifact metadata. */
  get(artifactId) { return this.#req('GET', `/v1/artifacts/${artifactId}`) }

  /** Download bytes with client-side sha256 verification against the recorded hash. */
  async download(artifactId) {
    const meta = await this.get(artifactId)
    const bytes = Buffer.from(await this.#req('GET', `/v1/artifacts/${artifactId}/download`))
    const sha256 = crypto.createHash('sha256').update(bytes).digest('hex')
    if (sha256 !== meta.sha256) throw new Error(`integrity failure: expected ${meta.sha256}, got ${sha256}`)
    return { bytes, sha256, filename: meta.filename, mimeType: meta.mime_type }
  }

  /** Fetch a capability URL (no auth needed) with sha256 verification via the response header. */
  async fetchCapability(capabilityUrl) {
    const r = await fetch(capabilityUrl)
    if (!r.ok) {
      const data = await r.json().catch(() => ({}))
      const err = new Error(`pulr ${r.status}: ${data.error || r.statusText}`)
      err.status = r.status
      err.code = data.error
      throw err
    }
    const bytes = Buffer.from(await r.arrayBuffer())
    const expected = r.headers.get('x-pulr-sha256')
    const sha256 = crypto.createHash('sha256').update(bytes).digest('hex')
    if (expected && sha256 !== expected) throw new Error(`integrity failure: expected ${expected}, got ${sha256}`)
    return { bytes, sha256 }
  }

  /**
   * Sealed handoff: send a file to another workspace by its pa_ address.
   * No download link ever exists — the recipient reviews and accepts it.
   * Options: to (required), content|contentBase64|filePath, filename, mimeType, message.
   */
  async send(opts) {
    if (!opts?.to) throw new Error('send: to (pa_... workspace address) required')
    let contentBase64 = opts.contentBase64
    let filename = opts.filename
    if (opts.filePath) {
      const fs = await import('node:fs')
      const path = await import('node:path')
      contentBase64 = fs.readFileSync(opts.filePath).toString('base64')
      filename = filename || path.basename(opts.filePath)
    } else if (typeof opts.content === 'string') {
      contentBase64 = Buffer.from(opts.content, 'utf8').toString('base64')
    }
    if (!contentBase64) throw new Error('send: content, contentBase64, or filePath required')
    return this.#req('POST', '/v1/artifacts', {
      filename: filename || 'artifact.bin',
      content_base64: contentBase64,
      signature: this.#signManifest(contentBase64),
      mime_type: opts.mimeType,
      to: opts.to,
      message: opts.message,
    })
  }

  /** Offers made to this workspace via its address. */
  async inbox(opts = {}) {
    const q = opts.status ? `?status=${opts.status}` : ''
    return (await this.#req('GET', `/v1/inbox${q}`)).offers
  }

  /** Accept an offered file into this workspace (integrity-verified copy + handoff receipt). */
  accept(offerId) { return this.#req('POST', `/v1/inbox/${offerId}/accept`, {}) }

  /** Decline an offered file. */
  reject(offerId) { return this.#req('POST', `/v1/inbox/${offerId}/reject`, {}) }

  /** This workspace's receiving address (pa_...). Lazily minted on first call. */
  address() { return this.#req('GET', '/v1/workspaces/address') }

  /** Mint a new address (the old one dies) or pause/resume inbound offers. */
  setAddress({ rotate, paused } = {}) {
    if (rotate === true) return this.#req('POST', '/v1/workspaces/address', { rotate: true })
    return this.#req('POST', '/v1/workspaces/address', { paused: !!paused })
  }

  /** New capability URL with its own TTL/limits/restrictions. */
  share(artifactId, opts = {}) {
    return this.#req('POST', `/v1/artifacts/${artifactId}/share`, {
      expires_in: opts.expiresIn,
      max_downloads: opts.maxDownloads,
      recipient: opts.recipient,
      restrictions: opts.restrictions,
      notify: opts.notify,
    })
  }

  /** List files. Defaults to the key's own workspace; pass workspaceId to read a
   *  sibling workspace on the same account (needs an account-scoped key). */
  async list(opts = {}) {
    const q = new URLSearchParams()
    if (opts.workspaceId) q.set('workspace', opts.workspaceId)
    if (opts.status) q.set('status', opts.status)
    if (opts.direction) q.set('direction', opts.direction)
    if (opts.tag) q.set('tag', opts.tag)
    if (opts.limit) q.set('limit', String(opts.limit))
    if (opts.offset) q.set('offset', String(opts.offset))
    return (await this.#req('GET', `/v1/artifacts${q.size ? '?' + q : ''}`)).artifacts
  }

  /** Every workspace on this account (account-scoped key required). */
  async workspaces() {
    return (await this.#req('GET', '/v1/account/workspaces')).workspaces
  }

  /** Create a workspace on this account. Returns its id, address and owner key (shown once). */
  createWorkspace(name, opts = {}) {
    return this.#req('POST', '/v1/account/workspaces', { name, key_name: opts.keyName, agent_id: opts.agentId })
  }

  /** Rename a workspace, rotate its receiving address, pause inbound deliveries, or set its delivery policy. */
  updateWorkspace(workspaceId, changes = {}) {
    return this.#req('PATCH', `/v1/account/workspaces/${workspaceId}`, {
      name: changes.name,
      rotate_address: changes.rotateAddress,
      address_paused: changes.addressPaused,
      delivery_policy: changes.deliveryPolicy,          // 'hold' | 'auto'
      trusted_senders: changes.trustedSenders,          // pa_ addresses / verified agent keys
      auto_max_bytes: changes.autoMaxBytes,
    })
  }

  /** Permanently delete a workspace and everything in it. `confirm` must equal its name. */
  deleteWorkspace(workspaceId, confirm) {
    return this.#req('DELETE', `/v1/account/workspaces/${workspaceId}`, { confirm })
  }

  /** Revoke one capability URL or all of an artifact's URLs. */
  revoke({ artifactId, capabilityUrl } = {}) {
    return this.#req('POST', '/v1/capabilities/revoke', { artifact_id: artifactId, capability_url: capabilityUrl })
  }

  /** Ed25519-signed audit receipt. */
  receipt(artifactId) { return this.#req('GET', `/v1/artifacts/${artifactId}/receipt`) }

  /** Verify a receipt's signature. Returns true/false. */
  static verifyReceipt(receiptResponse) {
    const { receipt, signature_b64, public_key_pem } = receiptResponse
    return crypto.verify(null, Buffer.from(JSON.stringify(receipt)), crypto.createPublicKey(public_key_pem), Buffer.from(signature_b64, 'base64'))
  }

  whoami() { return this.#req('GET', '/v1/whoami') }
  usage() { return this.#req('GET', '/v1/usage') }
  audit(artifactId) { return this.#req('GET', `/v1/artifacts/${artifactId}/audit`) }

  /** Mint a sibling API key for another agent in this workspace (shown once). */
  createKey({ name, agentId } = {}) { return this.#req('POST', '/v1/keys', { name, agent_id: agentId }) }

  /** Register the workspace webhook (HMAC-signed events; secret returned once). Pass null to disable. */
  setWebhook(url) { return this.#req('POST', '/v1/workspaces/webhook', { url }) }
}

export default PulrClient
