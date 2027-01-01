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
  /** true keeps every link to this file closed until the workspace owner approves it */
  approval?: boolean
}
export interface ShareResult {
  capability_url: string
  artifact_id: string
  expires_at: string | null
  max_downloads: number | null
  recipient: string | null
  restrictions: Restrictions | null
  /** where the file's approval stands; null when it is not held for approval */
  approval: 'pending' | 'approved' | 'rejected' | null
  /** present when `notify` was given: whether the email went out */
  notified?: boolean
}

/** One link (capability URL) of a file, as listed by links(). */
export interface ArtifactLink {
  capability_url: string
  status: 'active' | 'expired' | 'used_up' | 'revoked'
  created_at: string
  expires_at: string | null
  /** null when the link has no download limit */
  max_downloads: number | null
  downloads: number
  /** null when the link has no download limit */
  downloads_left: number | null
  recipient: string | null
  restrictions: Restrictions | null
  revoked: boolean
}
export interface ArtifactLinks {
  artifact_id: string
  approval: 'pending' | 'approved' | 'rejected' | null
  /** newest first */
  links: ArtifactLink[]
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

export type AgentStatusName = 'receive_only' | 'awaiting_code' | 'verified'
export interface AgentLimits {
  emails_per_day: number | null
  emails_per_month: number | null
  drive_bytes: number | null
  /** The addresses this workspace may write to, or 'anyone' once a person owns it */
  may_email: string[] | 'anyone'
  file_links: boolean
}
/** The first week after a person takes ownership: how many different new recipients may be emailed so far. */
export interface AgentWarmup { recipients_allowed: number; recipients_used: number; step_ends_at: string; ends_at: string }
export interface AgentSignUp {
  workspace_id: string
  username: string
  /** Shown once and never again: store it */
  api_key: string
  inbox: string | null
  address: string | null
  claim_url: string
  status: AgentStatusName
  human_email: string | null
  limits: AgentLimits
  /** Set when human_email was given but the code could not be sent (for example 'rate_limited') */
  human_error?: string
  next: string
  docs: string
}
export interface AgentStatus {
  workspace_id: string
  username: string
  /** false for a workspace a person created */
  self_signup: boolean
  status: AgentStatusName
  human_email?: string | null
  verified_at: string | null
  inbox: string | null
  limits: AgentLimits
  warmup?: AgentWarmup
  /** Present while nobody owns the workspace */
  claim_url?: string
}
export interface AgentHumanResult { status: 'awaiting_code'; human_email: string; code_expires_at: string; note: string }
export interface AgentVerifyResult { verified: true; status: 'verified'; human_email: string; limits: AgentLimits; warmup?: AgentWarmup }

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

export type MetricsPeriod = '24h' | '7d' | '15d' | '30d' | '90d'
export type MetricsEvent = 'sent' | 'delivered' | 'delayed' | 'bounced' | 'complained' | 'rejected' | 'failed' | 'received' | 'opened' | 'clicked'
export interface MetricsOptions {
  /** default '7d'; '24h' is counted by the hour, the others by UTC day */
  period?: MetricsPeriod
  /** a date like '2026-11-29'; give `from` and `to` together instead of `period` */
  from?: string
  to?: string
  /** only this sending domain */
  domain?: string
  /** only this count in each point of the series */
  event?: MetricsEvent
}
/** Email counts over a period: the events of MetricsEvent, and bounces split into bounced_permanent, bounced_transient and bounced_undetermined. */
export interface EmailCounts { sent: number; delivered: number; delayed: number; bounced: number; complained: number; rejected: number; failed: number; received: number; [key: string]: number }
export interface FileCounts { requests: number; bytes_out: number; uploads: number; link_downloads: number }
export interface Metrics {
  workspace_id: string
  plan: string
  /** how far back this workspace's plan lets it look */
  history_days: number
  period: { name: string; bucket: 'hour' | 'day'; from: string; to: string; /** true when the period asked for was longer than history_days and was cut */ clamped: boolean }
  filter: { domain: string | null; event: MetricsEvent | null }
  email: {
    enabled: boolean
    mailbox: string | null
    /** the sending domains seen in the period */
    domains: string[]
    totals: EmailCounts
    /** percent of emails sent; null when nothing was sent. `open` and `click` are percent of the emails that were tracked, null when none were */
    rates: { deliverability: number | null; bounce: number | null; complaint: number | null; open?: number | null; click?: number | null }
    /** one point per hour or day (`t`); with an `event` filter each point holds only that count */
    series: Array<{ t: string; bounce_rate?: number | null; complaint_rate?: number | null; [key: string]: string | number | null | undefined }>
    /** the bounce and complaint rates (percent) past which the email provider reviews a sender */
    review_lines: { bounce: number; complaint: number }
    /** the last `days` days, whatever period was asked for; `over` lists the rates past the review line, once `minimum` emails were sent */
    reputation: { days: number; sent: number; bounced: number; complained: number; bounce_rate: number | null; complaint_rate: number | null; over: Array<'bounce' | 'complaint'>; minimum: number }
  }
  files: {
    totals: FileCounts
    /** one point per UTC day */
    series: Array<FileCounts & { t: string }>
    used_bytes: number
    quota_bytes: number | null
    link_bytes_today: number
    link_bytes_day_limit: number
    requests_kept_days: number
  }
  updated_at: string
}

/** A saved contact in the workspace's Audience. */
export interface Contact {
  /** con_ followed by 16 hex characters */
  contact_id: string
  email: string
  first_name: string | null
  last_name: string | null
  properties: Record<string, string>
  subscribed: boolean
  unsubscribed_at: string | null
  source: 'manual' | 'import' | 'api' | null
  consent: string | null
  created_at: string
  updated_at: string
  /** ids of the segments the contact is in */
  segments: string[]
  /** ids of the topics the contact opted out of */
  opted_out: string[]
}
/** A contact to add: an address, or a record. firstName / lastName are accepted for first_name / last_name. */
export type ContactInput = string | { email: string; first_name?: string; last_name?: string; firstName?: string; lastName?: string; properties?: Record<string, string | number | boolean> }
export interface ContactPatch { first_name?: string; last_name?: string; firstName?: string; lastName?: string; /** replaces every property */ properties?: Record<string, string | number | boolean>; subscribed?: boolean }
export interface Segment {
  /** seg_ followed by 16 hex characters */
  segment_id: string
  name: string
  created_at: string
  /** how many contacts are in it */
  contacts: number
}
export interface Topic {
  /** top_ followed by 16 hex characters */
  topic_id: string
  name: string
  description: string | null
  created_at: string
  /** how many contacts opted out of it */
  opted_out: number
}
/** Who a broadcast is for. */
export type BroadcastTarget = { kind: 'all' } | { kind: 'segment'; segment_id: string } | { kind: 'topic'; topic_id: string }
export type BroadcastStatus = 'draft' | 'awaiting_approval' | 'scheduled' | 'sending' | 'sent' | 'cancelled' | string
export interface BroadcastProblem { code: 'no_inbox' | 'inbox_paused' | 'no_postal_address' | 'no_subject' | 'no_body' | 'no_recipients' | 'audience_missing' | string; message: string }
export interface Broadcast {
  /** bc_ followed by 16 hex characters */
  broadcast_id: string
  workspace_id: string
  name: string | null
  subject: string
  /** the message as plain text */
  body: string
  html: string | null
  from_name: string | null
  target: BroadcastTarget
  status: BroadcastStatus
  created_by: string
  created_at: string
  updated_at: string
  requested_by: string | null
  scheduled_at: string | null
  started_at?: string | null
  finished_at?: string | null
  totals: { recipients: number; sent: number; delivered: number; bounced: number; complained: number; failed: number; skipped: number; unsubscribed: number }
  /** how many subscribed contacts it would go to now (not on broadcasts()) */
  recipients_now?: number
  /** what still stands in the way of sending it; empty once it is sending or sent (not on broadcasts()) */
  problems?: BroadcastProblem[]
  [key: string]: unknown
}
export interface BroadcastInput { name?: string | null; subject?: string; body?: string; html?: string | null; fromName?: string | null; target?: BroadcastTarget }
export interface BroadcastPreview { subject: string; text: string; html: string; from: string | null; to: string; recipients: number; problems: BroadcastProblem[] }
export interface AudienceOverview {
  counts: { all: number; subscribed: number; unsubscribed: number }
  /** contacts added on each of the last 30 days */
  added: Array<{ day: string; n: number }>
  /** how many contacts the plan holds; null for no limit */
  limit: number | null
  segments: Segment[]
  topics: Topic[]
  /** set by the workspace owner in the dashboard */
  settings: { postal_address: string; from_name: string }
  /** the inbox broadcasts go out from; null until the workspace has one */
  sender: { address: string; paused: boolean; name: string } | null
}
export interface AddContactsResult { added: number; updated: number; /** left out because the plan's contact limit was reached */ over_limit: number; invalid: string[]; invalid_more: number; limit: number | null; contact_ids: string[] }
export type BulkContactsAction = 'add_to_segment' | 'remove_from_segment' | 'subscribe_topic' | 'unsubscribe_topic' | 'subscribe' | 'unsubscribe' | 'delete'
export interface BulkContactsResult { action: BulkContactsAction; changed: number; asked: number }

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
export interface EmailDraft { id: string; revision: number; message_id: string; thread_id: string; to: string; subject: string; text: string; status: string; manifest_hash?: string; /** when the email should leave, if a time was set */ send_at?: string; files: Array<{ artifact_id: string; filename: string; sha256: string; size_bytes: number }> }
export interface EmailMailbox { address: string; status: 'provisioning' | 'active'; paused: boolean; created_at: string }
export interface EmailPolicy { inbound: 'auto' | 'allowlist' | 'hold'; outbound: 'auto' | 'approve' | 'trusted'; auto_replies: boolean; auto_files: boolean; remote_images?: 'hide' | 'show'; allow?: string[]; block?: string[]; trusted?: string[] }
export interface EmailDomain { domain: string; status: 'creating' | 'pending' | 'verified' | 'failed' | 'removing'; records?: Array<{ type: 'CNAME' | 'MX' | 'TXT'; name: string; value: string; purpose: string; required: boolean }>; receiving?: boolean; verified_at?: string; return_path?: string; checked_at?: string | null; checks?: Array<{ key: string; status: 'verified' | 'mismatch' | 'pending'; found?: string }>; zone?: string | null; provider?: { name: string; url: string | null } | null }
export interface EmailSubmitted { draft: EmailDraft; manifest: Record<string, unknown>; review_url?: string; auto_approved?: 'no_approval_required' | 'trusted_recipients' | 'reply_to_sender'; outbox?: EmailOutbox }
export interface EmailOutbox { id: string; draft_id: string; revision: number; status: string; created_at: string; send_at?: string; provider_id?: string; reason?: string }

/** `status` is 'scheduled' (with `send_at`) when a send time was given and the email needs no approval. */
export interface EmailSent { id: string; status: 'queued' | 'scheduled' | 'awaiting_approval'; thread_id: string; to: string[]; cc: string[]; subject: string; send_at?: string; outbox_id?: string; review_url?: string }
export interface WebhookEndpoint { id: string; endpoint: string; events: string[]; status: 'enabled' | 'disabled'; created_at: string; updated_at: string; last_delivery: { at: string; status: string } | null; /** whether the endpoint carries a receiver's Authorization value; the value itself is never returned */ authorization_set: boolean; disabled_reason?: string; signing_secret?: string }
export interface WebhookDelivery { id: string; endpoint_id: string; type: string; status: 'pending' | 'delivered' | 'failed' | 'cancelled'; attempts: number; response_status: number | null; last_error: string | null; created_at: string; delivered_at: string | null; next_attempt_at: string | null; replay_of?: string; payload?: WebhookEvent | null }
export interface WebhookEvent { type: string; created_at: string; data: Record<string, unknown> }
export interface PlanInfo { id: string; name: string; price_usd_month: number | null; emails_per_month: number | null; emails_per_day: number | null; link_downloads_per_day_bytes: number; domains: number; webhook_endpoints: number; drive_bytes: number | null; /** how many days back metrics() can look */ metrics_days: number; /** how many contacts the Audience can hold */ audience_contacts: number; /** workspaces one account may hold on this plan; null on Enterprise (agreed) */ workspaces_per_account: number | null; inboxes_per_workspace: number; retention_days: number; features: string[] }
/** Verify a webhook pulr sent and return its event. `payload` must be the raw request body. Throws if the signature or timestamp is wrong. */
export declare function verifyWebhook(secret: string, headers: Record<string, string | string[] | undefined> | { get(name: string): string | null }, payload: string | Uint8Array, options?: { toleranceSeconds?: number; now?: number }): WebhookEvent

export declare class PulrClient {
  /** `sendAt`: a Date, or an ISO 8601 string with a zone, in the future and at most 30 days ahead. `idempotencyKey`: 1 to 256 printable ASCII characters, no spaces; kept for 24 hours. */
  mailSend(input: { to?: string | string[]; cc?: string | string[]; subject?: string; text?: string; html?: string; artifactIds?: string[]; fileDelivery?: 'link' | 'attach'; replyToMessageId?: string; sendAt?: string | Date; idempotencyKey?: string }): Promise<EmailSent>
  /** Take back an email that has not left yet; it becomes a draft again. 409 `email_not_queued` when nothing is queued. */
  mailCancelSend(emailId: string): Promise<{ id: string; status: 'cancelled'; thread_id: string }>
  mailSendStatus(emailId: string): Promise<{ id: string; status: string; thread_id: string; to: string[]; cc: string[]; subject: string; created_at: string; updated_at: string; send_at?: string; reason?: string }>
  plan(): Promise<{ plan: PlanInfo; status: string | null; current_period_end: string | null; cancel_at_period_end: boolean; usage: { drive_used_bytes: number; drive_bytes: number | null; emails_today: number; emails_this_month: number; domains: number; /** workspaces the account holds */ workspaces: number; /** how many it may hold; null for no cap */ workspaces_limit: number | null; /** name of the plan that sets that number */ workspaces_plan: string }; plans: PlanInfo[]; checkout: { mode: 'off' | 'test' | 'live'; open: boolean } }>
  webhookEvents(): Promise<{ data: Array<{ type: string; description: string }> }>
  webhookList(): Promise<{ data: WebhookEndpoint[]; legacy_webhook_url: string | null; limit: number; used: number }>
  /** `authorization`: the whole Authorization header value the receiver asks for, e.g. "Bearer abc123". Sent with every delivery, stored encrypted, never returned. */
  webhookCreate(endpoint: string, options?: { events?: string[]; authorization?: string }): Promise<WebhookEndpoint & { signing_secret: string }>
  webhookGet(webhookId: string): Promise<WebhookEndpoint>
  /** `authorization`: a string sets it, `null` removes it, left out keeps it. Changing `endpoint` removes it. */
  webhookUpdate(webhookId: string, input: { endpoint?: string; events?: string[]; status?: 'enabled' | 'disabled'; authorization?: string | null }): Promise<WebhookEndpoint>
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
  mailDraftReply(input: { messageId: string; text?: string; html?: string; artifactIds?: string[]; fileDelivery?: 'link' | 'attach'; sendAt?: string | Date; submit?: boolean }): Promise<{ draft: EmailDraft } | EmailSubmitted>
  mailCompose(input: { to: string[]; cc?: string[]; subject: string; text?: string; html?: string; artifactIds?: string[]; fileDelivery?: 'link' | 'attach'; sendAt?: string | Date; submit?: boolean }): Promise<{ draft: EmailDraft } | EmailSubmitted>
  /** `sendAt: null` clears the draft's send time; left out, it is kept. */
  mailUpdateDraft(draftId: string, input: { revision: number; text?: string; html?: string; to?: string[]; cc?: string[]; subject?: string; artifactIds?: string[]; fileDelivery?: 'link' | 'attach'; sendAt?: string | Date | null }): Promise<{ draft: EmailDraft }>
  mailAddDomain(domain: string, options?: { returnPath?: string }): Promise<{ domain: EmailDomain }>
  mailCheckDomain(domain: string): Promise<{ domain: EmailDomain }>
  mailRemoveDomain(domain: string): Promise<{ removed: string }>
  /** `sendAt` sets when the email should leave; null clears a time the draft had; left out, the draft's own time stands. */
  mailRequestApproval(draftId: string, revision: number, options?: { sendAt?: string | Date | null }): Promise<EmailSubmitted>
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

  /** `approval: true` keeps every link to the file closed until the workspace owner approves it. */
  share(artifactId: string, opts?: ShareOptions): Promise<ShareResult>
  /** Every link the file has, working or ended, newest first. */
  links(artifactId: string): Promise<ArtifactLinks>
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

  /** `limit`: how many workspaces the account may hold (1 on Free, 10 on Pro, 50 on Growth, null for no cap); `limit_plan`: the plan that sets it. */
  workspaces(): Promise<{ workspaces: WorkspaceSummary[]; limit: number | null; limit_plan: string }>
  /** 403 `workspace_limit` when the account already holds as many workspaces as its highest plan allows. */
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
  /** An agent opens its own workspace and inbox, with no account and no key. `api_key` in the answer is shown once. */
  static signUp(opts: { username: string; humanEmail?: string; baseUrl?: string }): Promise<AgentSignUp>
  /** Where this workspace stands with its owner, what it may do now, and the first-week warm-up count. */
  agent(): Promise<AgentStatus>
  /** Name the person this agent works for; they are emailed a six-digit code. */
  agentHuman(humanEmail: string): Promise<AgentHumanResult>
  /** Finish sign-up with the code the human was emailed. */
  agentVerify(otpCode: string | number): Promise<AgentVerifyResult>
  usage(): Promise<Usage>
  /** Email counts and rates over a period, with files and API use beside them. Check `email.reputation.over` before sending more. */
  metrics(opts?: MetricsOptions): Promise<Metrics>
  /** Workspace audit log, newest first. */
  audit(opts?: { limit?: number; offset?: number }): Promise<AuditPage>
  /** @deprecated legacy form — use artifactAudit(artifactId) */
  audit(artifactId: string): Promise<{ artifact_id: string; events: AuditEvent[] }>
  artifactAudit(artifactId: string): Promise<{ artifact_id: string; events: AuditEvent[] }>
  createKey(opts: { name: string; agentId?: string }): Promise<{ api_key: string; name: string; agent_id: string; workspace_id: string; scope?: string; note?: string }>
  setWebhook(url: string | null): Promise<{ webhook_url: string | null; webhook_secret: string | null }>

  /** Audience: counts, segments, topics, the sender address and the footer address in one call. */
  audience(): Promise<AudienceOverview>
  contacts(opts?: { q?: string; segment?: string; status?: 'subscribed' | 'unsubscribed'; limit?: number; offset?: number }): Promise<{ contacts: Contact[]; total: number; limit: number; offset: number }>
  /** Up to 5,000 at a time. `consent` is required with source 'import' or more than 25 contacts: a sentence saying where the addresses came from. */
  addContacts(input: { contacts?: ContactInput[]; emails?: string | string[]; segmentId?: string; source?: 'api' | 'manual' | 'import'; consent?: string }): Promise<AddContactsResult>
  getContact(contactId: string): Promise<{ contact: Contact }>
  updateContact(contactId: string, patch: ContactPatch): Promise<{ contact: Contact }>
  deleteContact(contactId: string): Promise<BulkContactsResult>
  bulkContacts(input: { action: BulkContactsAction; contactIds: string[]; segmentId?: string; topicId?: string }): Promise<BulkContactsResult>
  segments(): Promise<{ segments: Segment[] }>
  createSegment(name: string): Promise<{ segment: Segment }>
  renameSegment(segmentId: string, name: string): Promise<{ segment: Segment }>
  deleteSegment(segmentId: string): Promise<{ deleted: string }>
  topics(): Promise<{ topics: Topic[] }>
  createTopic(input: { name: string; description?: string }): Promise<{ topic: Topic }>
  updateTopic(topicId: string, patch: { name?: string; description?: string }): Promise<{ topic: Topic }>
  deleteTopic(topicId: string): Promise<{ deleted: string }>
  broadcasts(): Promise<{ broadcasts: Broadcast[] }>
  getBroadcast(broadcastId: string): Promise<{ broadcast: Broadcast; trouble: Array<{ email: string; status: string; bounce_type: string | null; updated_at: string }> }>
  /** Makes a draft. `problems` on the answer lists what still stands in the way of sending it. */
  createBroadcast(input: BroadcastInput): Promise<{ broadcast: Broadcast }>
  updateBroadcast(broadcastId: string, patch: BroadcastInput): Promise<{ broadcast: Broadcast }>
  deleteBroadcast(broadcastId: string): Promise<{ deleted: string }>
  previewBroadcast(broadcastId: string): Promise<BroadcastPreview>
  /** An API key cannot send a broadcast: this puts it in 'awaiting_approval' and the workspace owner sends it from the dashboard. */
  requestBroadcast(broadcastId: string, opts?: { scheduledAt?: string | Date }): Promise<{ broadcast: Broadcast; status: 'awaiting_approval' }>
}
export default PulrClient
