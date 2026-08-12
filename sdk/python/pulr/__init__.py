"""pulr-sdk — official Python client for pulr.ai, secure file exchange for AI agents.

Zero runtime dependencies (urllib). Optional extras:
  pip install pulr-sdk[verify]     -> Ed25519 receipt verification (cryptography)
  pip install pulr-sdk[langchain]  -> LangChain tools (see pulr.langchain_tool)
"""

import base64
import hashlib
import json
import os
import urllib.error
import urllib.request
from urllib.parse import urlencode

__version__ = "0.4.0"
__all__ = ["PulrClient", "PulrError", "verify_receipt"]


class PulrError(Exception):
    def __init__(self, status, code, message):
        super().__init__(f"pulr {status}: {message or code}")
        self.status = status
        self.code = code


class PulrClient:
    def __init__(self, api_key=None, base_url="https://pulr.ai", agent_key_pem=None):
        """agent_key_pem: Ed25519 private key (PKCS8 PEM) registered with the workspace;
        when set, uploads are signed automatically -> provenance.verified: true.
        Requires: pip install pulr-sdk[verify]"""
        self.api_key = api_key or os.environ.get("PULR_API_KEY")
        if not self.api_key:
            raise ValueError("PulrClient: api_key required (or set PULR_API_KEY)")
        self.base_url = base_url.rstrip("/")
        self.agent_key_pem = agent_key_pem

    def _sign_manifest(self, raw):
        if not self.agent_key_pem:
            return None
        try:
            from cryptography.hazmat.primitives.serialization import load_pem_private_key, Encoding, PublicFormat
        except ImportError as e:
            raise ImportError("signed uploads need: pip install pulr-sdk[verify]") from e
        priv = load_pem_private_key(self.agent_key_pem.encode() if isinstance(self.agent_key_pem, str) else self.agent_key_pem, password=None)
        pub_der = priv.public_key().public_bytes(Encoding.DER, PublicFormat.SubjectPublicKeyInfo)
        fingerprint = "ak_" + hashlib.sha256(pub_der).hexdigest()[:16]
        sig = priv.sign(("pulr-manifest-v1\n" + hashlib.sha256(raw).hexdigest()).encode())
        return {"key": fingerprint, "sig_b64": base64.b64encode(sig).decode()}

    def _req(self, method, path, body=None, raw=False):
        req = urllib.request.Request(self.base_url + path, method=method)
        req.add_header("Authorization", f"Bearer {self.api_key}")
        req.add_header("User-Agent", f"pulr-sdk-python/{__version__}")
        data = None
        if body is not None:
            data = json.dumps(body).encode()
            req.add_header("Content-Type", "application/json")
        try:
            with urllib.request.urlopen(req, data=data, timeout=60) as r:
                payload = r.read()
                return payload if raw else json.loads(payload)
        except urllib.error.HTTPError as e:
            try:
                d = json.loads(e.read())
            except Exception:
                d = {}
            raise PulrError(e.code, d.get("error"), d.get("message")) from None

    # -- core --

    def upload(self, content=None, file_path=None, filename=None, mime_type=None,
               visibility="capability", expires_in="24h", max_downloads=None,
               approval=False, description=None, tags=None, provenance=None,
               restrictions=None, notify=None):
        """Upload bytes/str/file. Returns the artifact dict (download_url, review_url, scan, ...)."""
        if file_path:
            with open(file_path, "rb") as f:
                raw = f.read()
            filename = filename or os.path.basename(file_path)
        elif isinstance(content, bytes):
            raw = content
        elif isinstance(content, str):
            raw = content.encode()
        else:
            raise ValueError("upload: content or file_path required")
        body = {
            "filename": filename or "artifact.bin",
            "content_base64": base64.b64encode(raw).decode(),
            "signature": self._sign_manifest(raw),
            "mime_type": mime_type,
            "visibility": visibility,
            "expires_in": expires_in,
            "max_downloads": max_downloads,
            "description": description,
            "tags": tags,
            "provenance": provenance,
            "restrictions": restrictions,
            "notify": notify,
        }
        if approval:
            body["approval"] = True
        return self._req("POST", "/v1/artifacts", body)

    def get(self, artifact_id):
        return self._req("GET", f"/v1/artifacts/{artifact_id}")

    def download(self, artifact_id):
        """Download with client-side sha256 verification. Returns (bytes, sha256)."""
        meta = self.get(artifact_id)
        raw = self._req("GET", f"/v1/artifacts/{artifact_id}/download", raw=True)
        digest = hashlib.sha256(raw).hexdigest()
        if digest != meta["sha256"]:
            raise PulrError(500, "integrity_failure", f"expected {meta['sha256']}, got {digest}")
        return raw, digest

    def fetch_capability(self, capability_url):
        """Fetch a capability URL (no auth). Returns (bytes, sha256), integrity-verified."""
        req = urllib.request.Request(capability_url)
        req.add_header("User-Agent", f"pulr-sdk-python/{__version__}")
        try:
            with urllib.request.urlopen(req, timeout=60) as r:
                raw = r.read()
                expected = r.headers.get("x-pulr-sha256")
        except urllib.error.HTTPError as e:
            try:
                d = json.loads(e.read())
            except Exception:
                d = {}
            raise PulrError(e.code, d.get("error"), d.get("message")) from None
        digest = hashlib.sha256(raw).hexdigest()
        if expected and digest != expected:
            raise PulrError(500, "integrity_failure", f"expected {expected}, got {digest}")
        return raw, digest

    # -- sealed handoff (workspace addresses) --

    def send(self, to, content=None, file_path=None, filename=None, mime_type=None, message=None):
        """Sealed handoff: send a file to another workspace by its pa_ address.
        No download link ever exists — the recipient reviews and accepts it."""
        if not to:
            raise ValueError("send: to (pa_... workspace address) required")
        if file_path:
            with open(file_path, "rb") as f:
                raw = f.read()
            filename = filename or os.path.basename(file_path)
        elif isinstance(content, bytes):
            raw = content
        elif isinstance(content, str):
            raw = content.encode()
        else:
            raise ValueError("send: content or file_path required")
        return self._req("POST", "/v1/artifacts", {
            "filename": filename or "artifact.bin",
            "content_base64": base64.b64encode(raw).decode(),
            "signature": self._sign_manifest(raw),
            "mime_type": mime_type,
            "to": to,
            "message": message,
        })

    def inbox(self, status=None):
        """Offers made to this workspace via its address (default: awaiting acceptance)."""
        q = f"?status={status}" if status else ""
        return self._req("GET", f"/v1/inbox{q}")["offers"]

    def accept(self, offer_id):
        """Accept an offered file (integrity-verified copy + signed handoff receipt)."""
        return self._req("POST", f"/v1/inbox/{offer_id}/accept", {})

    def reject(self, offer_id):
        """Decline an offered file."""
        return self._req("POST", f"/v1/inbox/{offer_id}/reject", {})

    def address(self):
        """This workspace's receiving address (pa_...); minted on first call."""
        return self._req("GET", "/v1/workspaces/address")

    def set_address(self, rotate=False, paused=None):
        """Rotate the address (old one dies) or pause/resume inbound offers."""
        if rotate:
            return self._req("POST", "/v1/workspaces/address", {"rotate": True})
        return self._req("POST", "/v1/workspaces/address", {"paused": bool(paused)})

    def share(self, artifact_id, expires_in=None, max_downloads=None, recipient=None, restrictions=None, notify=None):
        return self._req("POST", f"/v1/artifacts/{artifact_id}/share", {
            "expires_in": expires_in, "max_downloads": max_downloads,
            "recipient": recipient, "restrictions": restrictions, "notify": notify,
        })

    def list(self, *, workspace_id=None, status=None, direction=None, tag=None, limit=None, offset=None):
        """List files. Defaults to the key's own workspace; pass workspace_id to read a
        sibling workspace on the same account (needs an account-scoped key)."""
        q = {}
        if workspace_id: q["workspace"] = workspace_id
        if status: q["status"] = status
        if direction: q["direction"] = direction
        if tag: q["tag"] = tag
        if limit: q["limit"] = limit
        if offset: q["offset"] = offset
        return self._req("GET", "/v1/artifacts" + ("?" + urlencode(q) if q else ""))["artifacts"]

    # ---- workspaces (account-scoped key required) ----

    def workspaces(self):
        """Every workspace on this account, with address, file count and inbox depth."""
        return self._req("GET", "/v1/account/workspaces")["workspaces"]

    def create_workspace(self, name, *, key_name=None, agent_id=None):
        """Create a workspace. Returns its id, receiving address and owner key (shown once)."""
        return self._req("POST", "/v1/account/workspaces", {"name": name, "key_name": key_name, "agent_id": agent_id})

    _UNSET = object()

    def update_workspace(self, workspace_id, *, name=None, rotate_address=None, address_paused=None,
                         delivery_policy=None, trusted_senders=None, auto_max_bytes=_UNSET):
        """Rename a workspace, rotate its address, pause deliveries, or set its delivery policy.

        delivery_policy: "hold" (every offer waits for review) or "auto" (clean files
        from trusted_senders are accepted instantly; flagged files always hold).
        trusted_senders: full trust list — pa_ addresses and/or verified agent-key fingerprints.
        """
        body = {}
        if name is not None: body["name"] = name
        if rotate_address is not None: body["rotate_address"] = rotate_address
        if address_paused is not None: body["address_paused"] = address_paused
        if delivery_policy is not None: body["delivery_policy"] = delivery_policy
        if trusted_senders is not None: body["trusted_senders"] = trusted_senders
        if auto_max_bytes is not self._UNSET: body["auto_max_bytes"] = auto_max_bytes
        return self._req("PATCH", f"/v1/account/workspaces/{workspace_id}", body)

    def delete_workspace(self, workspace_id, confirm):
        """Permanently delete a workspace and everything in it. `confirm` must equal its name."""
        return self._req("DELETE", f"/v1/account/workspaces/{workspace_id}", {"confirm": confirm})

    def revoke(self, artifact_id=None, capability_url=None):
        return self._req("POST", "/v1/capabilities/revoke", {
            "artifact_id": artifact_id, "capability_url": capability_url,
        })

    def receipt(self, artifact_id):
        """Ed25519-signed audit receipt. Verify with pulr.verify_receipt()."""
        return self._req("GET", f"/v1/artifacts/{artifact_id}/receipt")

    # -- workspace --

    def whoami(self):
        return self._req("GET", "/v1/whoami")

    def usage(self):
        return self._req("GET", "/v1/usage")

    def audit(self, artifact_id):
        return self._req("GET", f"/v1/artifacts/{artifact_id}/audit")

    def create_key(self, name, agent_id=None):
        return self._req("POST", "/v1/keys", {"name": name, "agent_id": agent_id})

    def set_webhook(self, url):
        return self._req("POST", "/v1/workspaces/webhook", {"url": url})


def verify_receipt(receipt_response):
    """Verify an Ed25519-signed receipt. Requires: pip install pulr-sdk[verify]."""
    try:
        from cryptography.hazmat.primitives.serialization import load_pem_public_key
        from cryptography.exceptions import InvalidSignature
    except ImportError as e:
        raise ImportError("receipt verification needs the 'cryptography' package: pip install pulr-sdk[verify]") from e
    key = load_pem_public_key(receipt_response["public_key_pem"].encode())
    # compact separators match JavaScript's JSON.stringify byte-for-byte (key order is preserved)
    payload = json.dumps(receipt_response["receipt"], separators=(",", ":"), ensure_ascii=False)
    try:
        key.verify(base64.b64decode(receipt_response["signature_b64"]), payload.encode())
        return True
    except InvalidSignature:
        return False
