export interface Provenance { agent_id?: string; workflow?: string; model?: string }
export interface Restrictions {
  allow_ips?: string[]
  allow_countries?: string[]
  allow_hours?: { from: string; to: string; tz?: string }
}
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
  visibility: 'private' | 'capability' | 'public'
  status: string
  approval: { status: string; by?: string; at?: string } | null
  description: string | null
  tags: string[]
  provenance: Provenance & { uploaded_by?: string; created_at: string }
  scan: { status: 'clean' | 'flagged'; flags: { type: string; rule: string }[]; av?: string }
  created_at: string
}
export interface UploadOptions {
  content?: string
  contentBase64?: string
  filePath?: string
  filename?: string
  mimeType?: string
  visibility?: 'private' | 'capability' | 'public'
  expiresIn?: string
  maxDownloads?: number
  approval?: boolean
  description?: string
  tags?: string[]
  provenance?: Provenance
  restrictions?: Restrictions
}
export interface ShareOptions {
  expiresIn?: string
  maxDownloads?: number
  recipient?: string
  restrictions?: Restrictions
}
export interface ReceiptResponse {
  receipt: Record<string, unknown>
  signature_b64: string
  algorithm: 'Ed25519'
  public_key_pem: string
}
export declare class PulrClient {
  constructor(opts: { apiKey: string; baseUrl?: string })
  upload(opts: UploadOptions): Promise<Artifact>
  get(artifactId: string): Promise<Artifact>
  download(artifactId: string): Promise<{ bytes: Buffer; sha256: string; filename: string; mimeType: string }>
  fetchCapability(capabilityUrl: string): Promise<{ bytes: Buffer; sha256: string }>
  share(artifactId: string, opts?: ShareOptions): Promise<{ capability_url: string; expires_at: string | null; max_downloads: number | null; restrictions: Restrictions | null }>
  list(opts?: { status?: string; tag?: string; limit?: number }): Promise<Artifact[]>
  revoke(opts: { artifactId?: string; capabilityUrl?: string }): Promise<{ revoked: number }>
  receipt(artifactId: string): Promise<ReceiptResponse>
  static verifyReceipt(receiptResponse: ReceiptResponse): boolean
  whoami(): Promise<{ key_name: string; agent_id: string; role: string; workspace: { workspace_id: string; name: string } }>
  usage(): Promise<{ workspace_id: string; used_bytes: number; quota_bytes: number | null; artifacts: number }>
  audit(artifactId: string): Promise<{ artifact_id: string; events: unknown[] }>
  createKey(opts: { name: string; agentId?: string }): Promise<{ api_key: string; name: string }>
  setWebhook(url: string | null): Promise<{ webhook_url: string | null; webhook_secret: string | null }>
}
export default PulrClient
