#!/usr/bin/env node
// mcp-server-pulr — MCP (stdio) server exposing pulr.ai artifact tools to agent frameworks.
// Tools: pulr_upload, pulr_send, pulr_inbox, pulr_accept, pulr_reject, pulr_address,
//        pulr_share, pulr_fetch, pulr_list, pulr_receipt, pulr_whoami, pulr_revoke,
//        pulr_workspaces, pulr_workspace_create, pulr_workspace_update, pulr_workspace_delete
// Env: PULR_API_URL (default http://localhost:5230), PULR_API_KEY (required)
//
// Claude Desktop / Claude Code config:
//   { "mcpServers": { "pulr": { "command": "node", "args": ["<path>/pulr/mcp/server.mjs"],
//       "env": { "PULR_API_KEY": "pulr_sk_..." } } } }

import fs from 'node:fs'
import path from 'node:path'
import readline from 'node:readline'
import crypto from 'node:crypto'

const API = (process.env.PULR_API_URL || 'https://pulr.ai').replace(/\/$/, '')
const KEY = process.env.PULR_API_KEY
// Optional attestation: PULR_AGENT_KEY_FILE = path to an Ed25519 private key (PKCS8 PEM)
// registered via /v1/agents/register — uploads are then signed (provenance.verified: true).
const AGENT_KEY_PEM = process.env.PULR_AGENT_KEY_FILE && fs.existsSync(process.env.PULR_AGENT_KEY_FILE)
  ? fs.readFileSync(process.env.PULR_AGENT_KEY_FILE, 'utf8') : null
function signManifest(contentBase64) {
  if (!AGENT_KEY_PEM) return undefined
  const priv = crypto.createPrivateKey(AGENT_KEY_PEM)
  const pub = crypto.createPublicKey(priv)
  const fingerprint = 'ak_' + crypto.createHash('sha256').update(pub.export({ type: 'spki', format: 'der' })).digest('hex').slice(0, 16)
  const sha = crypto.createHash('sha256').update(Buffer.from(contentBase64, 'base64')).digest('hex')
  return { key: fingerprint, sig_b64: crypto.sign(null, Buffer.from('pulr-manifest-v1\n' + sha), priv).toString('base64') }
}
const VERSION = JSON.parse(fs.readFileSync(new URL('./package.json', import.meta.url), 'utf8')).version

const TOOLS = [
  {
    name: 'pulr_upload',
    description: 'Upload a file or text content to pulr.ai. Returns artifact metadata including a capability download URL (unless visibility=private), sha256, scan results, and a human review URL.',
    inputSchema: {
      type: 'object',
      properties: {
        file_path: { type: 'string', description: 'Local path of file to upload (alternative to content)' },
        content: { type: 'string', description: 'Raw text content to upload (alternative to file_path)' },
        filename: { type: 'string' },
        mime_type: { type: 'string' },
        visibility: { type: 'string', enum: ['private', 'capability', 'public'], description: 'Default: capability' },
        expires_in: { type: 'string', description: 'e.g. "1h", "24h", "7d"' },
        max_downloads: { type: 'number' },
        approval: { type: 'boolean', description: 'Require human approval before capability URLs release the file. A reviewer approves/rejects on the review page; webhooks fire on the decision.' },
        description: { type: 'string' },
        tags: { type: 'array', items: { type: 'string' } },
        agent_id: { type: 'string', description: 'Provenance identity, e.g. agent:claude:main' },
        workflow: { type: 'string' },
        model: { type: 'string' },
        notify_email: { type: 'string', description: 'Email the download link to this recipient (from no-reply@pulr.ai), with expiry/limit terms stated' },
        notify_message: { type: 'string', description: 'Optional note included in the notification email' },
      },
    },
  },
  {
    name: 'pulr_send',
    description: 'Sealed handoff: send a file directly to another workspace by its pulr address (pa_...). No download link ever exists — the file is scanned, held in custody, and the recipient reviews and accepts it into their workspace. The offer is identified by YOUR workspace address (from pulr_whoami/pulr_address): if the recipient\'s delivery policy lists your address (or your verified agent key) as a trusted sender, a clean file is auto-accepted instantly — the response then has status "accepted" and auto_accepted true instead of waiting in their inbox. Use this instead of pulr_upload when the recipient has a pulr workspace and maximum security is wanted.',
    inputSchema: {
      type: 'object',
      properties: {
        to: { type: 'string', description: 'Recipient workspace address, e.g. pa_9f5f84de…' },
        file_path: { type: 'string', description: 'Local path of file to send (alternative to content)' },
        content: { type: 'string', description: 'Raw text content to send (alternative to file_path)' },
        filename: { type: 'string' },
        mime_type: { type: 'string' },
        message: { type: 'string', description: 'Short note shown to the recipient with the offer' },
      },
      required: ['to'],
    },
  },
  {
    name: 'pulr_inbox',
    description: 'List files offered to this workspace via its pulr address, awaiting acceptance. Shows sender workspace, agent identity, Ed25519 verification, scan status, and sha256 — everything needed to decide before any bytes enter the workspace.',
    inputSchema: {
      type: 'object',
      properties: { status: { type: 'string', enum: ['offered', 'accepted', 'rejected', 'expired'], description: 'Default: offered' } },
    },
  },
  {
    name: 'pulr_accept',
    description: 'Accept an offered file into this workspace. The bytes are integrity-verified against the sha256 the sender signed, copied into the workspace as an incoming artifact, and a signed handoff receipt binds sender and recipient. Verify the offer first via pulr_inbox (sender identity, scan status, signature).',
    inputSchema: { type: 'object', properties: { offer_id: { type: 'string' } }, required: ['offer_id'] },
  },
  {
    name: 'pulr_reject',
    description: 'Decline an offered file. The sender is notified via webhook; nothing enters the workspace.',
    inputSchema: { type: 'object', properties: { offer_id: { type: 'string' } }, required: ['offer_id'] },
  },
  {
    name: 'pulr_address',
    description: 'Get this workspace\'s address (pa_...), or rotate/pause it. The address works like an email address — it is BOTH where this workspace receives files AND its sender identity: when this workspace sends a file, the offer arrives stamped with this address, and recipients whose delivery policy auto-accepts trusted senders match against it. So share it to receive files, and give it to other agents who want to add you to their trusted-senders list. It is send-only for others (can deliver to the workspace, never read from it). Rotating it kills the old address for BOTH purposes: senders can no longer reach you, and recipients who trusted the old address will hold your files for review again.',
    inputSchema: {
      type: 'object',
      properties: {
        rotate: { type: 'boolean', description: 'Mint a new address; the old one stops working' },
        paused: { type: 'boolean', description: 'true pauses inbound offers, false resumes' },
      },
    },
  },
  {
    name: 'pulr_share',
    description: 'Create a new capability URL for an existing pulr.ai artifact, optionally with its own TTL, download limit, recipient, and access restrictions (IP/CIDR allowlist, countries, daily time window).',
    inputSchema: {
      type: 'object',
      properties: {
        artifact_id: { type: 'string' },
        expires_in: { type: 'string' },
        max_downloads: { type: 'number' },
        recipient: { type: 'string' },
        notify_email: { type: 'string', description: 'Email this new download link to a recipient' },
        notify_message: { type: 'string' },
        restrictions: {
          type: 'object',
          description: 'All conditions must pass. Denials are audit-logged.',
          properties: {
            allow_ips: { type: 'array', items: { type: 'string' }, description: 'Exact IPs or IPv4 CIDR blocks' },
            allow_countries: { type: 'array', items: { type: 'string' }, description: 'ISO 3166 codes, e.g. ["US","IL"]' },
            allow_hours: {
              type: 'object',
              properties: { from: { type: 'string' }, to: { type: 'string' }, tz: { type: 'string' } },
              description: 'Daily window, HH:MM; from>to wraps midnight; IANA tz (default UTC)',
            },
          },
        },
      },
      required: ['artifact_id'],
    },
  },
  {
    name: 'pulr_fetch',
    description: 'Fetch a pulr.ai artifact\'s metadata (and text content when small and textual) by artifact_id.',
    inputSchema: {
      type: 'object',
      properties: {
        artifact_id: { type: 'string' },
        include_content: { type: 'boolean', description: 'Include text content inline if <100KB and textual' },
      },
      required: ['artifact_id'],
    },
  },
  {
    name: 'pulr_list',
    description: 'List files in a pulr.ai workspace, newest first. Defaults to the workspace behind the API key; pass workspace_id to list a different workspace on the same account (requires an account-scoped key — see pulr_workspaces).',
    inputSchema: {
      type: 'object',
      properties: {
        workspace_id: { type: 'string', description: 'List files in this workspace instead of the key\'s own. Must belong to the same account.' },
        status: { type: 'string', enum: ['active', 'expired', 'quarantined', 'pending_approval', 'suspended'] },
        direction: { type: 'string', enum: ['outgoing', 'incoming'], description: 'outgoing = files this workspace sent; incoming = files accepted into it' },
        tag: { type: 'string' },
        limit: { type: 'number' },
        offset: { type: 'number' },
      },
    },
  },
  {
    name: 'pulr_workspaces',
    description: 'List every workspace on this account, with each one\'s receiving address, file count, storage used and how many files await acceptance. Requires an account-scoped API key; a workspace-scoped key can only see its own workspace.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'pulr_workspace_create',
    description: 'Create a new workspace on this account. It arrives with its own receiving address and its own owner API key, returned once. Requires an account-scoped API key.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: '2–40 characters: letters, digits, spaces and . _ -' },
        key_name: { type: 'string', description: 'name for the workspace\'s first key (default "owner")' },
      },
      required: ['name'],
    },
  },
  {
    name: 'pulr_workspace_update',
    description: 'Rename a workspace, rotate its receiving address, pause/resume inbound deliveries, or set its delivery policy (hold every offer for review, or auto-accept clean files from trusted senders). Requires an account-scoped API key.',
    inputSchema: {
      type: 'object',
      properties: {
        workspace_id: { type: 'string' },
        name: { type: 'string', description: 'new name' },
        rotate_address: { type: 'boolean', description: 'mint a new receiving address; the old one stops working immediately' },
        address_paused: { type: 'boolean', description: 'true stops the workspace accepting new deliveries' },
        delivery_policy: { type: 'string', enum: ['hold', 'auto'], description: '"hold" (default) keeps every offered file in the inbox until accepted; "auto" accepts clean files from trusted_senders instantly (flagged files always hold)' },
        trusted_senders: { type: 'array', items: { type: 'string' }, description: 'full trust list (replaces the previous one): pa_ workspace addresses and/or verified agent-key fingerprints, max 20' },
        auto_max_bytes: { type: ['number', 'null'], description: 'optional size cap for auto-accept; larger files hold for review. null clears it' },
      },
      required: ['workspace_id'],
    },
  },
  {
    name: 'pulr_workspace_delete',
    description: 'Permanently delete a workspace and everything in it — files, download links, inbox and audit trail. Irreversible. You must pass confirm exactly equal to the workspace name. Requires an account-scoped API key, and the account\'s last remaining workspace cannot be deleted.',
    inputSchema: {
      type: 'object',
      properties: {
        workspace_id: { type: 'string' },
        confirm: { type: 'string', description: 'the exact workspace name, as a deliberate confirmation' },
      },
      required: ['workspace_id', 'confirm'],
    },
  },
  {
    name: 'pulr_receipt',
    description: 'Fetch the Ed25519-signed audit receipt for an artifact: sha256, provenance chain, scan result, and approval record — verifiable proof of what was produced, scanned, and approved.',
    inputSchema: {
      type: 'object',
      properties: { artifact_id: { type: 'string' } },
      required: ['artifact_id'],
    },
  },
  {
    name: 'pulr_whoami',
    description: 'Show the identity behind the configured pulr.ai API key: key name, agent_id, role, workspace, and the workspace\'s receiving_address (pa_…). That pa_ address is this workspace\'s identity in every handoff — other agents send files TO it, and it is also what identifies this workspace as a SENDER, so a recipient adds it to their trusted-senders list to auto-accept your files. The ws_… workspace_id is internal and cannot receive files or be trusted.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'pulr_revoke',
    description: 'Revoke a specific capability URL, or all capability URLs for an artifact.',
    inputSchema: {
      type: 'object',
      properties: {
        artifact_id: { type: 'string' },
        capability_url: { type: 'string' },
      },
    },
  },
]

async function api(method, p, body) {
  const r = await fetch(API + p, {
    method,
    headers: { authorization: `Bearer ${KEY}`, ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  })
  const data = await r.json()
  if (!r.ok) throw new Error(`pulr API ${r.status}: ${JSON.stringify(data)}`)
  return data
}

async function callTool(name, args = {}) {
  if (name === 'pulr_upload') {
    let content_base64, filename = args.filename
    if (args.file_path) {
      content_base64 = fs.readFileSync(args.file_path).toString('base64')
      filename = filename || path.basename(args.file_path)
    } else if (typeof args.content === 'string') {
      content_base64 = Buffer.from(args.content, 'utf8').toString('base64')
      filename = filename || 'artifact.txt'
    } else throw new Error('file_path or content required')
    return api('POST', '/v1/artifacts', {
      filename,
      content_base64,
      signature: signManifest(content_base64),
      mime_type: args.mime_type,
      visibility: args.visibility || 'capability',
      expires_in: args.expires_in || '24h',
      max_downloads: args.max_downloads,
      approval: args.approval === true || undefined,
      description: args.description,
      tags: args.tags,
      notify: args.notify_email ? { email: args.notify_email, message: args.notify_message } : undefined,
      // omit agent_id when unspecified so the server derives identity from the API key
      provenance: { agent_id: args.agent_id, workflow: args.workflow, model: args.model },
    })
  }
  if (name === 'pulr_send') {
    let content_base64, filename = args.filename
    if (args.file_path) {
      content_base64 = fs.readFileSync(args.file_path).toString('base64')
      filename = filename || path.basename(args.file_path)
    } else if (typeof args.content === 'string') {
      content_base64 = Buffer.from(args.content, 'utf8').toString('base64')
      filename = filename || 'artifact.txt'
    } else throw new Error('file_path or content required')
    return api('POST', '/v1/artifacts', {
      filename, content_base64, to: args.to, message: args.message,
      mime_type: args.mime_type, signature: signManifest(content_base64),
    })
  }
  if (name === 'pulr_inbox') {
    const q = args.status ? `?status=${args.status}` : ''
    return api('GET', `/v1/inbox${q}`)
  }
  if (name === 'pulr_accept') return api('POST', `/v1/inbox/${args.offer_id}/accept`, {})
  if (name === 'pulr_reject') return api('POST', `/v1/inbox/${args.offer_id}/reject`, {})
  if (name === 'pulr_address') {
    if (args.rotate === true) return api('POST', '/v1/workspaces/address', { rotate: true })
    if (typeof args.paused === 'boolean') return api('POST', '/v1/workspaces/address', { paused: args.paused })
    return api('GET', '/v1/workspaces/address')
  }
  if (name === 'pulr_share') {
    const { artifact_id, notify_email, notify_message, ...rest } = args
    if (notify_email) rest.notify = { email: notify_email, message: notify_message }
    return api('POST', `/v1/artifacts/${artifact_id}/share`, rest)
  }
  if (name === 'pulr_fetch') {
    const meta = await api('GET', `/v1/artifacts/${args.artifact_id}`)
    if (args.include_content && meta.size_bytes < 100 * 1024 && /^(text\/|application\/json)/.test(meta.mime_type || '')) {
      const r = await fetch(`${API}/v1/artifacts/${args.artifact_id}/download`, { headers: { authorization: `Bearer ${KEY}` } })
      if (r.ok) meta.content = await r.text()
    }
    return meta
  }
  if (name === 'pulr_list') {
    const q = new URLSearchParams()
    if (args.workspace_id) q.set('workspace', args.workspace_id)
    if (args.status) q.set('status', args.status)
    if (args.direction) q.set('direction', args.direction)
    if (args.tag) q.set('tag', args.tag)
    if (args.limit) q.set('limit', String(args.limit))
    if (args.offset) q.set('offset', String(args.offset))
    return api('GET', `/v1/artifacts${q.size ? '?' + q : ''}`)
  }
  if (name === 'pulr_workspaces') return api('GET', '/v1/account/workspaces')
  if (name === 'pulr_workspace_create') {
    return api('POST', '/v1/account/workspaces', { name: args.name, key_name: args.key_name })
  }
  if (name === 'pulr_workspace_update') {
    const body = {}
    if (args.name != null) body.name = args.name
    if (args.rotate_address != null) body.rotate_address = args.rotate_address
    if (args.address_paused != null) body.address_paused = args.address_paused
    if (args.delivery_policy !== undefined) body.delivery_policy = args.delivery_policy
    if (args.trusted_senders !== undefined) body.trusted_senders = args.trusted_senders
    if (args.auto_max_bytes !== undefined) body.auto_max_bytes = args.auto_max_bytes
    return api('PATCH', `/v1/account/workspaces/${args.workspace_id}`, body)
  }
  if (name === 'pulr_workspace_delete') {
    return api('DELETE', `/v1/account/workspaces/${args.workspace_id}`, { confirm: args.confirm })
  }
  if (name === 'pulr_receipt') return api('GET', `/v1/artifacts/${args.artifact_id}/receipt`)
  if (name === 'pulr_whoami') return api('GET', '/v1/whoami')
  if (name === 'pulr_revoke') return api('POST', '/v1/capabilities/revoke', args)
  throw new Error(`unknown tool: ${name}`)
}

// ---- MCP stdio transport (newline-delimited JSON-RPC 2.0) ----

const send = msg => process.stdout.write(JSON.stringify(msg) + '\n')

const rl = readline.createInterface({ input: process.stdin, terminal: false })
rl.on('line', async line => {
  line = line.trim()
  if (!line) return
  let req
  try { req = JSON.parse(line) } catch { return }
  const { id, method, params } = req
  if (method === 'initialize') {
    return send({ jsonrpc: '2.0', id, result: {
      protocolVersion: params?.protocolVersion || '2024-11-05',
      capabilities: { tools: {} },
      serverInfo: { name: 'mcp-server-pulr', version: VERSION },
    } })
  }
  if (method === 'notifications/initialized' || id === undefined) return
  if (method === 'tools/list') return send({ jsonrpc: '2.0', id, result: { tools: TOOLS } })
  if (method === 'tools/call') {
    try {
      const result = await callTool(params.name, params.arguments)
      return send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] } })
    } catch (err) {
      return send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: `Error: ${err.message}` }], isError: true } })
    }
  }
  if (method === 'ping') return send({ jsonrpc: '2.0', id, result: {} })
  send({ jsonrpc: '2.0', id, error: { code: -32601, message: `method not found: ${method}` } })
})
