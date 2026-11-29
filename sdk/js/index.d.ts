// Type definitions for @pulr/sdk — kept in step with index.mjs.

/** Self-reported provenance passed on upload. */
export interface Provenance { agent_id?: string; workflow?: string; model?: string }

/** Provenance as recorded by the server on an artifact. */
export interface ArtifactProvenance {
  agent_id: string | null
  /** name of the API key that uploaded the file */
  uploaded_by: string
  workflow: string | null
  model: string | null
  /** true when the upload carried a valid signature from a registered Ed25519 agent key */
  verified: boolean
  /** fingerprint (ak_…) of the signing key, when verified */
  agent_key: string | null
  agent_signature_b64: string | null
  request_proof: unknown | null
  created_at: string
}

export interface Restrictions {
  /** exact IPs or IPv4 CIDR blocks */
  allow_ips?: string[]
  /** ISO 3166 country codes */
  allow_countries?: string[]
  /** daily window, HH:MM; from>to wraps midnight; IANA tz (default UTC) */
  allow_hours?: { from: string; to: string; tz?: string }
}

export interface ScanFlag { type: string; rule: string; [key: string]: unknown }
export interface ScanResult {
  status: 'clean' | 'flagged' | 'incomplete'
  flags: ScanFlag[]
  /** antivirus verdict, e.g. "clean", "skipped", "error", "infected: <signature>" */
  av?: string
  checked_at?: string
  av_version?: string | null
  pipeline_version?: number
  text_checks?: 'completed' | 'not_applicable'
}

export interface Approval {
  status: 'pending' | 'approved' | 'rejected' | 'not_required' | string
  by?: string
  reviewer_user_id?: string
  previous_decision?: Approval & { identity_assurance: 'unverified_legacy' }
  sha256?: string
  policy?: string
  at?: string
  requested_at?: string
}

/** Where an incoming artifact came from (sealed handoff). */
export interface HandoffOrigin {
  offer_id: string
  from_workspace_id: string
  from_workspace: string | null
  from_agent: string | null
  from_agent_key: string | null
  source_artifact_id: string
  source_sha256: string
  source_approval?: Approval
  to_workspace_id?: string
  accepted_by: string | null
  received_at: string
}

export type Visibility = 'private' | 'capability' | 'public'
export type ArtifactStatus = 'active' | 'expired' | 'quarantined' | 'scan_incomplete' | 'pending_approval' | 'suspended' | string
export type OfferStatus = 'offered' | 'accepted' | 'rejected' | 'expired'

export interface Artifact {
  artifact_id: string
  workspace_id: string
  filename: string
  download_url: string | null
  review_url: string
  sha256: string
  mime_type: string
  size_bytes: number
  expires_at: string | null
  visibility: Visibility
  status: ArtifactStatus
  approval: Approval | null
  description: string | null
  tags: string[]
  parent_id: string | null
  provenance: ArtifactProvenance
  scan: ScanResult
  /** outgoing = uploaded/sent by this workspace; incoming = accepted via sealed handoff */
  direction: 'outgoing' | 'incoming'
  origin: HandoffOrigin | null
  /** the Pulr Drive folder the file is in (fld_…), or null */
  folder_id: string | null
  created_at: string
}

/** A Pulr Drive folder: one level of named folders per workspace. */
export interface Folder {
  /** fld_ followed by 16 hex characters */
  folder_id: string
  name: string
  files: number
  size_bytes: number
  created_at: string
}

export interface Notify { email: string; message?: string }

export interface UploadOptions {
  content?: string
  contentBase64?: string
  /** Node only */
  filePath?: string
  /** default "artifact.bin" */
  filename?: string
  /** inferred from the filename extension when omitted (text/plain for a `content` string) */
  mimeType?: string
  /** default "capability" */
  visibility?: Visibility
  /** default "24h" */
  expiresIn?: string
  maxDownloads?: number
  approval?: boolean
  description?: string
  tags?: string[]
  provenance?: Provenance
  restrictions?: Restrictions
  recipient?: string
  notify?: Notify
  /** file the upload in one of THIS workspace's folders (fld_…) */
  folder?: string
}

export interface SendOptions {
  /** recipient workspace address (pa_…) */
  to: string
  content?: string
  contentBase64?: string
  filePath?: string
  filename?: string
  mimeType?: string
  message?: string
  /** a folder in the RECIPIENT's Drive (fld_…): the offer is addressed to it and the accepted copy lands there */
  folder?: string
}

export interface SendResult extends Artifact {
  offer_id: string
  offer_status: OfferStatus
  offer_expires_at: string
  sealed: true
  /** the recipient's folder the offer is addressed to, or null */
  to_folder_id: string | null
  /** present (true) when the recipient's delivery policy accepted the file instantly */
  auto_accepted?: true
}

export interface OfferResult {
  offer_id: string
  artifact_id: string
  status: OfferStatus
  auto_accepted: boolean
  /** the recipient's folder the offer is addressed to, or null */
  folder_id: string | null
  expires_at: string
}

export interface Offer {
  offer_id: string
  status: OfferStatus
  from: { workspace: string; agent_id?: string; verified: boolean; agent_key: string | null }
  filename: string
  size_bytes: number
  mime_type: string
  sha256: string
  scan: { status: 'clean' | 'flagged' | 'incomplete'; flags: ScanFlag[] }
  agent_signature_b64: string | null
  message: string | null
  /** the folder of this workspace the sender addressed (fld_…), or null */
  folder_id: string | null
  created_at: string
  expires_at: string
  accepted_artifact_id: string | null
}

export interface Page { total: number; limit: number; offset: number }
export interface InboxPage extends Page { offers: Offer[] }
export interface ArtifactPage extends Page { artifacts: Artifact[] }

export interface AuditEvent {
  ts: string
  event: string
  artifact_id: string | null
  detail: string | null
  capability: string | null
  ip: string | null
  ua: string | null
  [key: string]: unknown
}
export interface AuditPage extends Page { events: AuditEvent[] }

export interface ShareOptions {
  expiresIn?: string
  maxDownloads?: number
  recipient?: string
  restrictions?: Restrictions
  notify?: Notify
}
export interface ShareResult {
  capability_url: string
  artifact_id: string
  expires_at: string | null
  max_downloads: number | null
  recipient: string | null
  restrictions: Restrictions | null
}

export interface ListOptions {
  /** a sibling workspace on the same account (account-scoped key required) */
  workspaceId?: string
  status?: ArtifactStatus
  direction?: 'outgoing' | 'incoming'
  tag?: string
  /** one folder (fld_…), or 'none' for files in no folder */
  folder?: string
  limit?: number
  offset?: number
}

export interface WorkspaceSummary {
  workspace_id: string
  name: string
  address: string
  address_paused: boolean
  current: boolean
  files: number
  used_bytes: number
  quota_bytes: number | null
  inbox_waiting: number
  created_at: string
}
export interface WorkspaceSettings {
  workspace_id: string
  name: string
  address: string
  address_paused: boolean
  delivery_policy: 'hold' | 'auto'
  trusted_senders: string[]
  auto_max_bytes: number | null
}
export interface UpdateWorkspaceChanges {
  name?: string
  rotateAddress?: boolean
  addressPaused?: boolean
  deliveryPolicy?: 'hold' | 'auto'
  /** full trust list: pa_ addresses and/or verified agent-key fingerprints */
  trustedSenders?: string[]
  /** null clears the cap */
  autoMaxBytes?: number | null
}

export interface AddressInfo { address: string; paused: boolean; note?: string }

export interface ReceiptResponse {
  receipt: Record<string, unknown> & { artifact?: { artifact_id: string; sha256: string; [key: string]: unknown } }
  signature_b64: string
  algorithm: 'Ed25519'
  public_key_pem: string
  /** id of the server signing key (see fetchReceiptKey) */
  kid?: string
}
export interface ReceiptKey { kid: string; algorithm: 'Ed25519'; public_key_pem: string }
export interface VerifyReceiptOptions {
  /** preferred over the key embedded in the response */
  publicKeyPem?: string
  expectedSha256?: string
  expectedArtifactId?: string
}

export interface Whoami {
  key_name: string
  agent_id: string
  role: string
  workspace: {
    workspace_id: string
    name: string
    /** pa_… — where other workspaces send files to, and this workspace's sender identity */
    receiving_address: string | null
    address_paused: boolean
  }
}

export interface Usage {
  workspace_id: string
  used_bytes: number
  quota_bytes: number | null
  artifacts: number
  sent: number
  received: number
  keys: number
  events: number
  pending: number
  quarantined: number
  offered: number
}

/** Shape of errors thrown by PulrClient methods. Message: `pulr <status>: <error code or text>`. */
export interface PulrError extends Error {
  /** HTTP status; 0 for network failures */
  status: number
  /** parsed JSON body, or the response text when it was not JSON; null for network failures */
  body: unknown
  /** the server's error code when the body was JSON */
  code?: string
}

export interface EmailAttachment { id: string; filename: string; mime_type: string; size_bytes: number; sha256: string; scan: Record<string, unknown> }
export interface EmailMessage { id: string; thread_id: string; subject: string; from: string[]; reply_address: string | null; reply_to_differs: boolean; status: string; scan_status: string; created_at: string; expires_at: string; attachments: EmailAttachment[]; source: 'email'; agent_verified: false }
export interface EmailDraft { id: string; revision: number; message_id: string; thread_id: string; to: string; subject: string; text: string; status: string; manifest_hash?: string; files: Array<{ artifact_id: string; filename: string; sha256: string; size_bytes: number }> }
export interface EmailMailbox { address: string; status: 'provisioning' | 'active'; paused: boolean; created_at: string }
export interface EmailPolicy { inbound: 'auto' | 'allowlist' | 'hold'; outbound: 'auto' | 'approve' | 'trusted'; auto_replies: boolean; auto_files: boolean; remote_images?: 'hide' | 'show'; allow?: string[]; block?: string[]; trusted?: string[] }
export interface EmailDomain { domain: string; status: 'creating' | 'pending' | 'verified' | 'failed' | 'removing'; records?: Array<{ type: 'CNAME' | 'MX' | 'TXT'; name: string; value: string; purpose: string; required: boolean }>; receiving?: boolean; verified_at?: string; return_path?: string; checked_at?: string | null; checks?: Array<{ key: string; status: 'verified' | 'mismatch' | 'pending'; found?: string }>; zone?: string | null; provider?: { name: string; url: string | null } | null }
export interface EmailSubmitted { draft: EmailDraft; manifest: Record<string, unknown>; review_url?: string; auto_approved?: 'no_approval_required' | 'trusted_recipients' | 'reply_to_sender'; outbox?: EmailOutbox }
export interface EmailOutbox { id: string; draft_id: string; revision: number; status: string; created_at: string; provider_id?: string; reason?: string }

export interface EmailSent { id: string; status: 'queued' | 'awaiting_approval'; thread_id: string; to: string[]; cc: string[]; subject: string; outbox_id?: string; review_url?: string }
export interface WebhookEndpoint { id: string; endpoint: string; events: string[]; status: 'enabled' | 'disabled'; created_at: string; updated_at: string; last_delivery: { at: string; status: string } | null; disabled_reason?: string; signing_secret?: string }
export interface WebhookDelivery { id: string; endpoint_id: string; type: string; status: 'pending' | 'delivered' | 'failed' | 'cancelled'; attempts: number; response_status: number | null; last_error: string | null; created_at: string; delivered_at: string | null; next_attempt_at: string | null; replay_of?: string; payload?: WebhookEvent | null }
export interface WebhookEvent { type: string; created_at: string; data: Record<string, unknown> }
export interface PlanInfo { id: string; name: string; price_usd_month: number | null; emails_per_month: number | null; emails_per_day: number | null; link_downloads_per_day_bytes: number; domains: number; webhook_endpoints: number; drive_bytes: number | null; retention_days: number; features: string[] }
/** Verify a webhook pulr sent and return its event. `payload` must be the raw request body. Throws if the signature or timestamp is wrong. */
export declare function verifyWebhook(secret: string, headers: Record<string, string | string[] | undefined> | { get(name: string): string | null }, payload: string | Uint8Array, options?: { toleranceSeconds?: number; now?: number }): WebhookEvent

export declare class PulrClient {
  mailSend(input: { to?: string | string[]; cc?: string | string[]; subject?: string; text?: string; html?: string; artifactIds?: string[]; fileDelivery?: 'link' | 'attach'; replyToMessageId?: string }): Promise<EmailSent>
  mailSendStatus(emailId: string): Promise<{ id: string; status: string; thread_id: string; to: string[]; cc: string[]; subject: string; created_at: string; updated_at: string; reason?: string }>
  plan(): Promise<{ plan: PlanInfo; status: string | null; current_period_end: string | null; cancel_at_period_end: boolean; usage: { drive_used_bytes: number; drive_bytes: number | null; emails_today: number; emails_this_month: number; domains: number }; plans: PlanInfo[]; checkout: { mode: 'off' | 'test' | 'live'; open: boolean } }>
  webhookEvents(): Promise<{ data: Array<{ type: string; description: string }> }>
  webhookList(): Promise<{ data: WebhookEndpoint[]; legacy_webhook_url: string | null; limit: number; used: number }>
  webhookCreate(endpoint: string, options?: { events?: string[] }): Promise<WebhookEndpoint & { signing_secret: string }>
  webhookGet(webhookId: string): Promise<WebhookEndpoint>
  webhookUpdate(webhookId: string, input: { endpoint?: string; events?: string[]; status?: 'enabled' | 'disabled' }): Promise<WebhookEndpoint>
  webhookDelete(webhookId: string): Promise<{ id: string; deleted: true }>
  webhookRotateSecret(webhookId: string): Promise<WebhookEndpoint & { signing_secret: string }>
  webhookTest(webhookId: string): Promise<{ id: string }>
  webhookDeliveries(webhookId: string, options?: { limit?: number; offset?: number }): Promise<{ data: WebhookDelivery[]; total: number; limit: number; offset: number }>
  webhookDelivery(webhookId: string, deliveryId: string): Promise<WebhookDelivery>
  webhookReplay(webhookId: string, deliveryId: string): Promise<{ id: string; replay_of: string }>
  mailSettings(): Promise<{ mailbox: EmailMailbox | null; permissions: string[]; mail_domain: string; custom_domains: boolean; sending_enabled: boolean; policy: EmailPolicy; domains?: EmailDomain[]; limits: { recipients_per_email: number; attachment_bytes: number; workspace_recipients_per_day: number } }>
  mailEnable(options?: { localPart?: string }): Promise<{ mailbox: EmailMailbox; policy: EmailPolicy }>
  mailArchive(threadId: string): Promise<{ thread_id: string; folder: 'archive'; counts: Record<string, number> }>
  mailUnarchive(threadId: string): Promise<{ thread_id: string; folder: 'inbox'; counts: Record<string, number> }>
  mailList(options?: { limit?: number; offset?: number; since?: string; wait?: number; threadId?: string; folder?: 'inbox' | 'archive' | 'all'; query?: string }): Promise<{ messages: EmailMessage[]; total: number; limit: number; offset: number; cursor: string | null }>
  mailWatch(onMessage: (message: EmailMessage) => unknown, options?: { since?: string; signal?: AbortSignal }): Promise<string>
  mailRead(messageId: string, options?: { html?: boolean }): Promise<{ message: EmailMessage; text: string; html?: string | null; untrusted_content: true }>
  mailStatus(): Promise<{ drafts: EmailDraft[]; outbox: EmailOutbox[] }>
  mailDraftReply(input: { messageId: string; text?: string; html?: string; artifactIds?: string[]; fileDelivery?: 'link' | 'attach'; submit?: boolean }): Promise<{ draft: EmailDraft } | EmailSubmitted>
  mailCompose(input: { to: string[]; cc?: string[]; subject: string; text?: string; html?: string; artifactIds?: string[]; fileDelivery?: 'link' | 'attach'; submit?: boolean }): Promise<{ draft: EmailDraft } | EmailSubmitted>
  mailUpdateDraft(draftId: string, input: { revision: number; text?: string; html?: string; to?: string[]; cc?: string[]; subject?: string; artifactIds?: string[]; fileDelivery?: 'link' | 'attach' }): Promise<{ draft: EmailDraft }>
  mailAddDomain(domain: string, options?: { returnPath?: string }): Promise<{ domain: EmailDomain }>
  mailCheckDomain(domain: string): Promise<{ domain: EmailDomain }>
  mailRemoveDomain(domain: string): Promise<{ removed: string }>
  mailRequestApproval(draftId: string, revision: number): Promise<EmailSubmitted>
  downloadMailAttachment(messageId: string, attachmentId: string): Promise<{ bytes: Buffer; sha256: string; filename: string; mimeType: string }>
  apiKey: string
  baseUrl: string
  agentKeyPem: string | null
  constructor(opts: { apiKey: string; baseUrl?: string; agentKeyPem?: string })

  /** Register an Ed25519 agent key (generated unless privateKeyPem is given) and sign uploads with it from now on. */
  registerAgent(opts?: { agentId?: string; privateKeyPem?: string }): Promise<{ fingerprint: string; agent_id: string; privateKeyPem: string }>

  upload(opts: UploadOptions): Promise<Artifact>
  get(artifactId: string): Promise<Artifact>
  /** Bytes with client-side sha256 verification against the recorded hash. */
  download(artifactId: string): Promise<{ bytes: Buffer; sha256: string; filename: string; mimeType: string }>
  /**
   * Fetch a capability URL (no auth). Must be http(s) and — unless allowAnyHost — on this client's host with
   * a /a/cap_… path. Verified against expectedSha256, else the x-pulr-sha256 header; throws if neither exists.
   */
  fetchCapability(capabilityUrl: string, opts?: { expectedSha256?: string; allowAnyHost?: boolean }): Promise<{ bytes: Buffer; sha256: string; mimeType: string | null }>
  /** Permanently delete an artifact; its capability URLs stop working immediately. */
  deleteArtifact(artifactId: string): Promise<{ deleted: true }>

  /** Sealed handoff to a pa_ address — no download link is ever created. */
  send(opts: SendOptions): Promise<SendResult>
  /** Offer an existing (outgoing) artifact to a pa_ address without re-uploading. `folder` is a folder in the RECIPIENT's Drive. */
  offer(artifactId: string, opts: { to: string; message?: string; folder?: string }): Promise<OfferResult>
  inbox(opts?: { status?: OfferStatus; limit?: number; offset?: number }): Promise<InboxPage>
  /** `folder`: one of your own folders (fld_…), or null for no folder; leave it out to follow the folder the sender addressed. */
  accept(offerId: string, opts?: { folder?: string | null }): Promise<{ offer_id: string; status: 'accepted'; artifact: Artifact }>
  reject(offerId: string): Promise<{ offer_id: string; status: 'rejected' }>
  address(): Promise<AddressInfo>
  /** { paused } must be an explicit boolean; { rotate: true } mints a new address (irreversible). */
  setAddress(opts: { rotate: true; paused?: boolean } | { rotate?: false; paused: boolean }): Promise<AddressInfo>
  rotateAddress(): Promise<AddressInfo>

  share(artifactId: string, opts?: ShareOptions): Promise<ShareResult>
  /** Returns the server page object (artifacts + total/limit/offset). */
  list(opts?: ListOptions): Promise<ArtifactPage>
  revoke(opts: { artifactId?: string; capabilityUrl?: string }): Promise<{ revoked: number }>

  /** Pulr Drive folders in this workspace (one level, up to `limit`). */
  folders(): Promise<{ folders: Folder[]; limit: number }>
  createFolder(name: string): Promise<Folder>
  renameFolder(folderId: string, name: string): Promise<Folder>
  /** Files are never deleted: they go back to the Drive (no folder). */
  deleteFolder(folderId: string): Promise<{ deleted: true; folder_id: string; files_moved: number }>
  /** File one of this workspace's files in a folder; null takes it out of its folder. */
  move(artifactId: string, folderId: string | null): Promise<Artifact>

  workspaces(): Promise<{ workspaces: WorkspaceSummary[] }>
  createWorkspace(name: string, opts?: { keyName?: string; agentId?: string }): Promise<{ workspace_id: string; name: string; api_key: string; address?: string }>
  updateWorkspace(workspaceId: string, changes: UpdateWorkspaceChanges): Promise<WorkspaceSettings>
  deleteWorkspace(workspaceId: string, confirm: string): Promise<{ deleted: boolean; [key: string]: unknown }>

  receipt(artifactId: string): Promise<ReceiptResponse>
  /** The server's current receipt-signing key, published at /.well-known/pulr-receipt-key. */
  fetchReceiptKey(): Promise<ReceiptKey>
  /** Verify a receipt's Ed25519 signature (and optional expectations). Never throws; false on malformed input. */
  static verifyReceipt(receiptResponse: unknown, opts?: VerifyReceiptOptions): boolean
  /** Verify against the server-published key instead of the embedded one; false on kid mismatch. */
  verifyReceiptWithServerKey(receiptResponse: unknown, opts?: { expectedSha256?: string; expectedArtifactId?: string }): Promise<boolean>

  whoami(): Promise<Whoami>
  usage(): Promise<Usage>
  /** Workspace audit log, newest first. */
  audit(opts?: { limit?: number; offset?: number }): Promise<AuditPage>
  /** @deprecated legacy form — use artifactAudit(artifactId) */
  audit(artifactId: string): Promise<{ artifact_id: string; events: AuditEvent[] }>
  artifactAudit(artifactId: string): Promise<{ artifact_id: string; events: AuditEvent[] }>
  createKey(opts: { name: string; agentId?: string }): Promise<{ api_key: string; name: string; agent_id: string; workspace_id: string; scope?: string; note?: string }>
  setWebhook(url: string | null): Promise<{ webhook_url: string | null; webhook_secret: string | null }>
}
export default PulrClient
