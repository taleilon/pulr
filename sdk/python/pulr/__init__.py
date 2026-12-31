"""pulr-sdk — official Python client for pulr.ai, secure file exchange for AI agents.

Zero runtime dependencies (urllib). Optional extras:
  pip install pulr-sdk[verify]     -> Ed25519 receipt verification + agent key generation (cryptography)
  pip install pulr-sdk[langchain]  -> LangChain tools (see pulr.langchain_tool)

Environment: PULR_API_KEY (api key), PULR_API_URL (base URL, default https://pulr.ai).
"""

import base64
import datetime
import hashlib
import hmac
import json
import os
import re
import time
import urllib.error
import urllib.request
from urllib.parse import quote, urlencode, urlsplit

__version__ = "0.11.1"
__all__ = ["PulrClient", "PulrError", "verify_receipt", "verify_webhook", "DEFAULT_BASE_URL"]

DEFAULT_BASE_URL = "https://pulr.ai"

# Same extension map as @pulr/sdk and mcp-server-pulr.
_MIME_BY_EXT = {
    ".md": "text/markdown", ".txt": "text/plain", ".csv": "text/csv", ".json": "application/json",
    ".pdf": "application/pdf", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
    ".gif": "image/gif", ".webp": "image/webp", ".svg": "image/svg+xml", ".html": "text/html",
    ".xml": "application/xml", ".yaml": "application/x-yaml", ".yml": "application/x-yaml",
    ".zip": "application/zip", ".js": "text/javascript", ".ts": "text/typescript", ".py": "text/x-python",
}

_ID_RE = {
    "email": (re.compile(r"^em_[a-f0-9]{32}$"), "em_ followed by 32 hex characters"),
    "draft": (re.compile(r"^dr_[a-f0-9]{32}$"), "dr_ followed by 32 hex characters"),
    "artifact": (re.compile(r"^art_[A-Za-z0-9]+$"), "art_..."),
    "offer": (re.compile(r"^off_[A-Za-z0-9]+$"), "off_..."),
    "workspace": (re.compile(r"^ws_[A-Za-z0-9]+$"), "ws_..."),
    "address": (re.compile(r"^pa_[a-f0-9]{32}$"), "pa_ followed by 32 hex characters"),
    "webhook": (re.compile(r"^wh_[a-f0-9]{8,40}$"), "wh_..."),
    "thread": (re.compile(r"^(?:em|dr)_[a-f0-9]{32}$"), "the thread_id of an email (em_... or dr_...)"),
    "delivery": (re.compile(r"^msg_[a-f0-9]{8,40}$"), "msg_..."),
    "folder": (re.compile(r"^fld_[a-f0-9]{16}$"), "fld_ followed by 16 hex characters"),
    "contact": (re.compile(r"^con_[a-f0-9]{16}$"), "con_ followed by 16 hex characters"),
    "segment": (re.compile(r"^seg_[a-f0-9]{16}$"), "seg_ followed by 16 hex characters"),
    "topic": (re.compile(r"^top_[a-f0-9]{16}$"), "top_ followed by 16 hex characters"),
    "broadcast": (re.compile(r"^bc_[a-f0-9]{16}$"), "bc_ followed by 16 hex characters"),
}
_CAP_PATH_RE = re.compile(r"^/a/cap_[A-Za-z0-9_-]+$")


def verify_webhook(secret, headers, payload, tolerance=300, now=None):
    """Verify a webhook pulr sent you and return its parsed event ({"type", "created_at", "data"}).

    secret is the endpoint's signing secret (whsec_...), headers the request's headers (any mapping; names are
    matched without regard to case) and payload the RAW request body (bytes or str), not a re-serialized
    object. Raises ValueError when the signature does not match or the timestamp is more than `tolerance`
    seconds old."""
    lowered = {str(k).lower(): v for k, v in dict(headers).items()}
    pick = lambda name: str(lowered.get("webhook-" + name) or lowered.get("svix-" + name) or "")
    msg_id, ts, given = pick("id"), pick("timestamp"), pick("signature")
    if not isinstance(secret, str) or not secret:
        raise ValueError("pulr webhook: no signing secret given")
    if not msg_id or not ts.isdigit() or not given:
        raise ValueError("pulr webhook: missing signature headers")
    if abs((time.time() if now is None else now) - int(ts)) > tolerance:
        raise ValueError("pulr webhook: timestamp outside the allowed window")
    body = payload if isinstance(payload, (bytes, bytearray)) else str(payload).encode()
    key = base64.b64decode(secret[len("whsec_"):] if secret.startswith("whsec_") else secret)
    want = "v1," + base64.b64encode(hmac.new(key, f"{msg_id}.{ts}.".encode() + bytes(body), hashlib.sha256).digest()).decode()
    if not any(hmac.compare_digest(want, g) for g in given.split(" ")):
        raise ValueError("pulr webhook: signature does not match")
    return json.loads(bytes(body).decode())


def _require_id(kind, value, name):
    v = value.strip() if isinstance(value, str) else ""
    pattern, example = _ID_RE[kind]
    if not pattern.match(v):
        raise ValueError(f"{name} must look like {example} (got {value!r})")
    return v


def _seg(kind, value, name):
    """Validated, URL-encoded path segment."""
    return quote(_require_id(kind, value, name), safe="")


_IDEMPOTENCY_KEY_RE = re.compile(r"^[\x21-\x7e]{1,256}$")


def _send_at(value):
    """When an email should leave, as the API takes it: a timezone-aware datetime becomes ISO 8601 (UTC,
    milliseconds); a str is passed as it is and must be ISO 8601 with a zone. None stays None."""
    if value is None or isinstance(value, str):
        return value
    if isinstance(value, datetime.datetime):
        if value.tzinfo is None or value.utcoffset() is None:
            raise ValueError("send_at must be timezone-aware, e.g. datetime.now(timezone.utc) + timedelta(hours=1)")
        return value.astimezone(datetime.timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")
    raise TypeError("send_at must be a timezone-aware datetime or an ISO 8601 string with a zone")


def _idempotency_headers(key):
    """The Idempotency-Key header: 1 to 256 printable ASCII characters, no spaces."""
    if key is None:
        return None
    if not isinstance(key, str) or not _IDEMPOTENCY_KEY_RE.fullmatch(key):
        raise ValueError("idempotency_key must be 1 to 256 printable ASCII characters with no spaces")
    return {"Idempotency-Key": key}


def _infer_mime(filename, fallback="application/octet-stream"):
    _, ext = os.path.splitext(filename or "")
    return _MIME_BY_EXT.get(ext.lower(), fallback)


def _pem_to_der(pem):
    if isinstance(pem, bytes):
        pem = pem.decode("ascii", "replace")
    body = "".join(line.strip() for line in pem.strip().splitlines()
                   if line.strip() and not line.strip().startswith("-----"))
    return base64.b64decode(body)


def _key_fingerprint(public_key_pem):
    """ak_ + first 16 hex chars of sha256(SPKI DER) — the same fingerprint the server computes."""
    return "ak_" + hashlib.sha256(_pem_to_der(public_key_pem)).hexdigest()[:16]


def _http_only_opener():
    """An opener that speaks only http(s): no file://, ftp:// or data: handlers, even after a redirect."""
    opener = urllib.request.OpenerDirector()
    for handler in (urllib.request.ProxyHandler(), urllib.request.UnknownHandler(), urllib.request.HTTPHandler(),
                    urllib.request.HTTPDefaultErrorHandler(), urllib.request.HTTPRedirectHandler(),
                    urllib.request.HTTPErrorProcessor()):
        opener.add_handler(handler)
    if hasattr(urllib.request, "HTTPSHandler"):
        opener.add_handler(urllib.request.HTTPSHandler())
    return opener


class PulrError(Exception):
    """Raised for non-2xx responses and client-side integrity failures.

    .status   HTTP status (0 for client-side failures such as an integrity mismatch)
    .code     the server's error code when the body was JSON, else None
    .message  the server's human message (or the body text snippet)
    .body     the parsed JSON body (dict) or the raw response text
    str(e)    "pulr <status>: <error code or text>"
    """

    def __init__(self, status, code=None, message=None, body=None):
        if code and message:
            detail = f"{code} — {message}"
        else:
            detail = code or message or "request failed"
        super().__init__(f"pulr {status}: {detail}")
        self.status = status
        self.code = code
        self.message = message
        self.body = body

    @classmethod
    def from_http_error(cls, e):
        try:
            text = e.read().decode("utf-8", "replace")
        except Exception:
            text = ""
        try:
            data = json.loads(text) if text else {}
        except ValueError:
            data = None
        if isinstance(data, dict):
            return cls(e.code, data.get("error") or data.get("code"), data.get("message"), body=data)
        snippet = " ".join(text.split())[:200]
        return cls(e.code, None, snippet or getattr(e, "reason", None) or "request failed", body=text)


class PulrClient:
    _UNSET = object()  # "argument left out", where None has a meaning of its own

    def __init__(self, api_key=None, base_url=None, agent_key_pem=None, timeout=60):
        """api_key defaults to $PULR_API_KEY; base_url to $PULR_API_URL, then https://pulr.ai.

        agent_key_pem: Ed25519 private key (PKCS8 PEM) registered with the workspace (see
        register_agent); when set, uploads are signed automatically -> provenance.verified: true.
        Signing requires: pip install pulr-sdk[verify]"""
        self.api_key = api_key or os.environ.get("PULR_API_KEY")
        if not self.api_key:
            raise ValueError("PulrClient: api_key required (or set PULR_API_KEY)")
        base_url = base_url or os.environ.get("PULR_API_URL") or DEFAULT_BASE_URL
        self.base_url = str(base_url).rstrip("/")
        parts = urlsplit(self.base_url)
        if parts.scheme not in ("http", "https") or not parts.netloc:
            raise ValueError(f"PulrClient: base_url must be an http(s) URL, got {base_url!r}")
        self.agent_key_pem = agent_key_pem
        self.timeout = timeout
        self._opener = _http_only_opener()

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

    def _req(self, method, path, body=None, raw=False, headers=None):
        req = urllib.request.Request(self.base_url + path, method=method)
        for name, value in (headers or {}).items():
            req.add_header(name, value)
        req.add_header("Authorization", f"Bearer {self.api_key}")
        req.add_header("User-Agent", f"pulr-sdk-python/{__version__}")
        data = None
        if body is not None:
            data = json.dumps(body).encode()
            req.add_header("Content-Type", "application/json")
        try:
            with self._opener.open(req, data=data, timeout=self.timeout) as r:
                payload = r.read()
                status = r.status
        except urllib.error.HTTPError as e:
            raise PulrError.from_http_error(e) from None
        if raw:
            return payload
        text = payload.decode("utf-8", "replace") if payload else ""
        if not text:
            return {}
        try:
            return json.loads(text)
        except ValueError:
            raise PulrError(status, "non_json_response", " ".join(text.split())[:200], body=text) from None

    def mail_settings(self):
        """Email inbox: address, this key's permissions, the owner's sending policy, custom domains."""
        return self._req("GET", "/v1/mailbox")

    def mail_enable(self, local_part=None):
        """Open this workspace's email inbox; the calling key can then read, draft and manage it."""
        body = {"enable": True}
        if local_part:
            body["local_part"] = local_part
        return self._req("POST", "/v1/mailbox", body)

    def mail_list(self, limit=50, offset=0, since=None, wait=0, thread_id=None, folder=None, query=None):
        """List mail. With since (the previous cursor) and wait (<= 25 s) the call waits for new mail."""
        q = {"limit": limit, "offset": offset}
        if since:
            q["since"] = since
        if wait:
            q["wait"] = min(25, int(wait))
        if thread_id:
            q["thread_id"] = thread_id
        if folder:
            q["folder"] = folder
        if query:
            q["q"] = query
        return self._req("GET", "/v1/email/messages?" + urlencode(q))

    def mail_watch(self, since=None):
        """Yield new messages as they arrive (blocks; each request waits up to 25 s)."""
        import datetime
        cursor = since or datetime.datetime.now(datetime.timezone.utc).isoformat()
        while True:
            page = self.mail_list(since=cursor, wait=25, limit=100)
            for m in page["messages"]:
                yield m
            cursor = page.get("cursor") or cursor

    def mail_read(self, message_id, html=False):
        """Plain text by default; html=True also returns the sanitized HTML version (None when the email has none)."""
        return self._req("GET", "/v1/email/messages/" + _seg("email", message_id, "message_id") + ("?include=html" if html else ""))

    def mail_status(self):
        return self._req("GET", "/v1/email/drafts")

    @staticmethod
    def _drop_none(body):
        return {k: v for k, v in body.items() if v is not None}

    def mail_draft_reply(self, message_id, text=None, artifact_ids=None, html=None, file_delivery=None, submit=False, send_at=None):
        """Reply to a message. submit=True freezes it for sending (sent at once if the owner's policy allows).
        send_at (a timezone-aware datetime, or an ISO 8601 str with a zone, up to 30 days ahead) is when it
        should leave once submitted."""
        saved = self._req("POST", "/v1/email/drafts", self._drop_none({"message_id": _require_id("email", message_id, "message_id"), "text": text, "html": html, "artifact_ids": artifact_ids, "file_delivery": file_delivery, "send_at": _send_at(send_at)}))
        return self.mail_request_approval(saved["draft"]["id"], saved["draft"]["revision"]) if submit else saved

    def mail_compose(self, to, subject, text=None, html=None, cc=None, artifact_ids=None, file_delivery=None, submit=False, send_at=None):
        """Write a new email (to + cc <= 10). Files go as links, or as attachments with file_delivery="attach".
        send_at (a timezone-aware datetime, or an ISO 8601 str with a zone, up to 30 days ahead) is when it
        should leave once submitted."""
        saved = self._req("POST", "/v1/email/drafts", self._drop_none({"to": list(to), "cc": list(cc) if cc else None, "subject": subject, "text": text, "html": html, "artifact_ids": artifact_ids, "file_delivery": file_delivery, "send_at": _send_at(send_at)}))
        return self.mail_request_approval(saved["draft"]["id"], saved["draft"]["revision"]) if submit else saved

    def mail_update_draft(self, draft_id, revision, text=None, artifact_ids=None, html=None, to=None, cc=None, subject=None, file_delivery=None, send_at=_UNSET):
        """Edit a draft (fields left out keep their value) and reset its approval. send_at sets when the
        email should leave; send_at=None clears it; left out, the draft keeps its time."""
        body = self._drop_none({"revision": revision, "text": text, "html": html, "to": to, "cc": cc, "subject": subject, "artifact_ids": artifact_ids, "file_delivery": file_delivery})
        if send_at is not self._UNSET:
            body["send_at"] = _send_at(send_at)
        return self._req("PUT", "/v1/email/drafts/" + _seg("draft", draft_id, "draft_id"), body)

    def mail_add_domain(self, domain, return_path=None):
        """Add a custom email domain (needs the "manage" email permission); returns the DNS records to publish.
        return_path is one DNS label for the bounce subdomain (default "bounce"), e.g. "send" for send.<domain>."""
        body = {"domain": domain}
        if return_path:
            body["return_path"] = return_path
        return self._req("POST", "/v1/mailbox/domains", body)

    def mail_check_domain(self, domain):
        return self._req("POST", "/v1/mailbox/domains/" + quote(domain, safe="") + "/check", {})

    def mail_remove_domain(self, domain):
        return self._req("DELETE", "/v1/mailbox/domains/" + quote(domain, safe=""))

    def mail_request_approval(self, draft_id, revision, send_at=_UNSET):
        """Send a draft. send_at sets when it should leave (a timezone-aware datetime or an ISO 8601 str with
        a zone); send_at=None clears a time the draft had; left out, the draft's own time stands."""
        body = {"revision": revision}
        if send_at is not self._UNSET:
            body["send_at"] = _send_at(send_at)
        return self._req("POST", "/v1/email/drafts/" + _seg("draft", draft_id, "draft_id") + "/request-approval", body)

    def download_mail_attachment(self, message_id, attachment_id):
        message = self.mail_read(message_id)["message"]
        attachment = next((a for a in message["attachments"] if a["id"] == attachment_id), None)
        if not attachment or not re.fullmatch(r"att_\d+", attachment_id):
            raise ValueError("email attachment not found")
        data = self._req("GET", "/v1/email/messages/" + _seg("email", message_id, "message_id") + "/attachments/" + attachment_id, raw=True)
        if hashlib.sha256(data).hexdigest() != attachment["sha256"]:
            raise PulrError(0, "integrity_failure", "email attachment digest mismatch")
        return {"bytes": data, "sha256": attachment["sha256"], "filename": attachment["filename"], "mime_type": attachment["mime_type"]}

    @staticmethod
    def _materialize(content, file_path, filename, mime_type, who):
        fallback = "application/octet-stream"
        if file_path:
            with open(file_path, "rb") as f:
                raw = f.read()
            filename = filename or os.path.basename(file_path)
        elif isinstance(content, bytes):
            raw = content
        elif isinstance(content, str):
            raw = content.encode()
            fallback = "text/plain"  # a str is text even when the name does not say so
        else:
            raise ValueError(f"{who}: content or file_path required")
        filename = filename or "artifact.bin"
        return raw, filename, (mime_type or _infer_mime(filename, fallback))

    # -- core --

    def upload(self, content=None, file_path=None, filename=None, mime_type=None,
               visibility="capability", expires_in="24h", max_downloads=None,
               approval=False, description=None, tags=None, provenance=None,
               restrictions=None, recipient=None, notify=None, folder=None):
        """Upload bytes/str/file. Returns the artifact dict (download_url, review_url, scan, ...).
        mime_type is inferred from the filename extension when omitted.
        folder: fld_... id of one of this workspace's Pulr Drive folders to file the upload in."""
        raw, filename, mime_type = self._materialize(content, file_path, filename, mime_type, "upload")
        body = {
            "filename": filename,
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
            "recipient": recipient,
            "notify": notify,
        }
        if approval:
            body["approval"] = True
        if folder is not None:
            body["folder"] = _require_id("folder", folder, "upload: folder")
        return self._req("POST", "/v1/artifacts", body)

    def get(self, artifact_id):
        return self._req("GET", f"/v1/artifacts/{_seg('artifact', artifact_id, 'artifact_id')}")

    def download(self, artifact_id):
        """Download with client-side sha256 verification. Returns (bytes, sha256)."""
        seg = _seg("artifact", artifact_id, "artifact_id")
        meta = self._req("GET", f"/v1/artifacts/{seg}")
        raw = self._req("GET", f"/v1/artifacts/{seg}/download", raw=True)
        digest = hashlib.sha256(raw).hexdigest()
        if digest != meta["sha256"]:
            raise PulrError(0, "integrity_failure", f"expected {meta['sha256']}, got {digest}")
        return raw, digest

    def fetch_capability(self, capability_url, expected_sha256=None, allow_any_host=False):
        """Fetch a capability URL (no auth). Returns (bytes, sha256), integrity-verified.

        The URL must be http(s) and — unless allow_any_host — on this client's host with a /a/cap_... path.
        Bytes are verified against expected_sha256 when given, else the x-pulr-sha256 response header;
        raises PulrError('unverifiable') if neither is available — unverified bytes are never returned."""
        parts = urlsplit(str(capability_url))
        if parts.scheme not in ("http", "https"):
            raise ValueError(f"fetch_capability: unsupported URL scheme {parts.scheme!r} (http/https only)")
        if not allow_any_host:
            base = urlsplit(self.base_url)
            if parts.netloc.lower() != base.netloc.lower():
                raise ValueError(f"fetch_capability: host {parts.netloc!r} does not match the client's {base.netloc!r} "
                                 "(pass allow_any_host=True to override)")
            if not _CAP_PATH_RE.match(parts.path):
                raise ValueError(f"fetch_capability: not a pulr capability URL (expected a /a/cap_... path, got {parts.path!r})")
        req = urllib.request.Request(str(capability_url))
        req.add_header("User-Agent", f"pulr-sdk-python/{__version__}")
        try:
            with self._opener.open(req, timeout=self.timeout) as r:
                raw = r.read()
                header = r.headers.get("x-pulr-sha256")
        except urllib.error.HTTPError as e:
            raise PulrError.from_http_error(e) from None
        digest = hashlib.sha256(raw).hexdigest()
        expected = str(expected_sha256 or header or "").strip().lower()
        if not expected:
            raise PulrError(0, "unverifiable", "no expected_sha256 given and the response carried no x-pulr-sha256 header — refusing unverified bytes")
        if digest != expected:
            raise PulrError(0, "integrity_failure", f"expected {expected}, got {digest}")
        return raw, digest

    # -- sealed handoff (workspace addresses) --

    def send(self, to, content=None, file_path=None, filename=None, mime_type=None, message=None, folder=None):
        """Sealed handoff: send a file to another workspace by its pa_ address.
        The handoff issues no download link — the recipient reviews and accepts it.
        folder: fld_... id of a folder in the RECIPIENT's Drive; the offer is addressed to it and the
        accepted copy lands there."""
        to = _require_id("address", to, "send: to (pa_... workspace address)")
        raw, filename, mime_type = self._materialize(content, file_path, filename, mime_type, "send")
        body = {
            "filename": filename,
            "content_base64": base64.b64encode(raw).decode(),
            "signature": self._sign_manifest(raw),
            "mime_type": mime_type,
            "to": to,
            "message": message,
        }
        if folder is not None:
            body["folder"] = _require_id("folder", folder, "send: folder")
        return self._req("POST", "/v1/artifacts", body)

    def offer(self, artifact_id, to, message=None, folder=None):
        """Offer an existing (outgoing) artifact to another workspace by its pa_ address — no re-upload.
        folder: fld_... id of a folder in the RECIPIENT's Drive, as in send()."""
        seg = _seg("artifact", artifact_id, "artifact_id")
        to = _require_id("address", to, "offer: to (pa_... workspace address)")
        body = {"to": to, "message": message}
        if folder is not None:
            body["folder"] = _require_id("folder", folder, "offer: folder")
        return self._req("POST", f"/v1/artifacts/{seg}/offer", body)

    def inbox(self, status=None, limit=None, offset=None):
        """Offers made to this workspace via its address (default: awaiting acceptance).
        Returns the server dict: {offers, total, limit, offset}."""
        q = {}
        if status: q["status"] = status
        if limit is not None: q["limit"] = limit
        if offset is not None: q["offset"] = offset
        return self._req("GET", "/v1/inbox" + ("?" + urlencode(q) if q else ""))

    def accept(self, offer_id, folder=_UNSET):
        """Accept an offered file (integrity-verified copy + signed handoff receipt).
        folder: fld_... id of one of your own folders to file the copy in, or None to keep it out of any
        folder; leave it out to follow the folder the sender addressed (the offer's folder_id), if any."""
        seg = _seg("offer", offer_id, "offer_id")
        body = {}
        if folder is not self._UNSET:
            body["folder"] = None if folder is None else _require_id("folder", folder, "accept: folder")
        return self._req("POST", f"/v1/inbox/{seg}/accept", body)

    def reject(self, offer_id):
        """Decline an offered file."""
        return self._req("POST", f"/v1/inbox/{_seg('offer', offer_id, 'offer_id')}/reject", {})

    def address(self):
        """This workspace's receiving address (pa_...); minted on first call."""
        return self._req("GET", "/v1/workspaces/address")

    def set_address(self, rotate=False, paused=None):
        """Pause/resume inbound offers (paused must be an explicit bool) or rotate the address (rotate=True;
        the old one dies immediately). See also rotate_address()."""
        if not isinstance(rotate, bool):
            raise TypeError("set_address: rotate must be a bool")
        if rotate:
            return self.rotate_address()
        if not isinstance(paused, bool):
            raise TypeError("set_address: paused must be an explicit bool (True pauses inbound offers, False resumes); "
                            "use rotate=True to mint a new address")
        return self._req("POST", "/v1/workspaces/address", {"paused": paused})

    def rotate_address(self):
        """Mint a new receiving address; the old one stops working immediately (irreversible)."""
        return self._req("POST", "/v1/workspaces/address", {"rotate": True})

    def share(self, artifact_id, expires_in=None, max_downloads=None, recipient=None, restrictions=None, notify=None, approval=None):
        """New capability URL with its own TTL/limits/restrictions.
        approval=True keeps every link to this file closed until the workspace owner approves it; the answer's
        "approval" says where that stands ("pending", "approved", "rejected", or None when the file is not held).
        A file that was already approved or rejected keeps its decision."""
        body = {
            "expires_in": expires_in, "max_downloads": max_downloads,
            "recipient": recipient, "restrictions": restrictions, "notify": notify,
        }
        if approval:
            body["approval"] = True
        return self._req("POST", f"/v1/artifacts/{_seg('artifact', artifact_id, 'artifact_id')}/share", body)

    def links(self, artifact_id):
        """Every link this file has, working or ended, newest first: what each allows, what is left of it and
        its status ("active", "expired", "used_up" or "revoked"). Returns {artifact_id, approval, links}."""
        return self._req("GET", f"/v1/artifacts/{_seg('artifact', artifact_id, 'artifact_id')}/links")

    def list(self, *, workspace_id=None, status=None, direction=None, tag=None, limit=None, offset=None, folder=None):
        """List files. Defaults to the key's own workspace; pass workspace_id to read a
        sibling workspace on the same account (needs an account-scoped key).
        folder lists one folder (fld_... id), or "none" for files in no folder.
        Returns the server dict: {artifacts, total, limit, offset}."""
        q = {}
        if workspace_id: q["workspace"] = _require_id("workspace", workspace_id, "workspace_id")
        if status: q["status"] = status
        if direction: q["direction"] = direction
        if tag: q["tag"] = tag
        if folder is not None: q["folder"] = "none" if folder == "none" else _require_id("folder", folder, "list: folder")
        if limit is not None: q["limit"] = limit
        if offset is not None: q["offset"] = offset
        return self._req("GET", "/v1/artifacts" + ("?" + urlencode(q) if q else ""))

    def delete_artifact(self, artifact_id):
        """Permanently delete an artifact; its capability URLs stop working immediately."""
        return self._req("DELETE", f"/v1/artifacts/{_seg('artifact', artifact_id, 'artifact_id')}")

    # ---- Pulr Drive folders: one level of named folders per workspace ----

    def folders(self):
        """This workspace's folders, each with its file count and size. Returns {folders: [...], limit}."""
        return self._req("GET", "/v1/folders")

    def create_folder(self, name):
        """Create a folder. Names are 1-60 characters, without "/" or a backslash, and unique in the
        workspace (case does not matter)."""
        return self._req("POST", "/v1/folders", {"name": name})

    def rename_folder(self, folder_id, name):
        """Rename a folder."""
        return self._req("PATCH", f"/v1/folders/{_seg('folder', folder_id, 'folder_id')}", {"name": name})

    def delete_folder(self, folder_id):
        """Delete a folder. Its files are never deleted: they go back to the Drive (no folder).
        Returns {deleted, folder_id, files_moved}."""
        return self._req("DELETE", f"/v1/folders/{_seg('folder', folder_id, 'folder_id')}")

    def move(self, artifact_id, folder_id):
        """File one of this workspace's files in a folder, or pass None to take it out of its folder.
        Returns the artifact dict."""
        seg = _seg("artifact", artifact_id, "artifact_id")
        folder = None if folder_id is None else _require_id("folder", folder_id, "folder_id")
        return self._req("POST", f"/v1/artifacts/{seg}/move", {"folder": folder})

    # ---- workspaces (account-scoped key required) ----

    def workspaces(self):
        """Every workspace on this account, with address, file count and inbox depth. Returns {workspaces: [...], limit,
        limit_plan}: limit is how many workspaces the account may hold (3 on Free, 10 on Pro, 50 on Growth, None for no cap)."""
        return self._req("GET", "/v1/account/workspaces")

    def create_workspace(self, name, *, key_name=None, agent_id=None):
        """Create a workspace. Returns its id, receiving address and owner key (shown once).
        PulrError 403 workspace_limit when the account already holds as many as its highest plan allows."""
        return self._req("POST", "/v1/account/workspaces", {"name": name, "key_name": key_name, "agent_id": agent_id})

    def update_workspace(self, workspace_id, *, name=None, rotate_address=None, address_paused=None,
                         delivery_policy=None, trusted_senders=None, auto_max_bytes=_UNSET):
        """Rename a workspace, rotate its address, pause deliveries, or set its delivery policy.

        delivery_policy: "hold" (every offer waits for review) or "auto" (clean files
        from trusted_senders are accepted instantly; flagged files always hold).
        trusted_senders: full trust list — pa_ addresses and/or verified agent-key fingerprints.
        auto_max_bytes: size cap for auto-accept; None clears it.
        """
        body = {}
        if name is not None: body["name"] = name
        if rotate_address is not None: body["rotate_address"] = rotate_address
        if address_paused is not None: body["address_paused"] = address_paused
        if delivery_policy is not None: body["delivery_policy"] = delivery_policy
        if trusted_senders is not None: body["trusted_senders"] = trusted_senders
        if auto_max_bytes is not self._UNSET: body["auto_max_bytes"] = auto_max_bytes
        return self._req("PATCH", f"/v1/account/workspaces/{_seg('workspace', workspace_id, 'workspace_id')}", body)

    def delete_workspace(self, workspace_id, confirm):
        """Permanently delete a workspace and everything in it. `confirm` must equal its name."""
        return self._req("DELETE", f"/v1/account/workspaces/{_seg('workspace', workspace_id, 'workspace_id')}", {"confirm": confirm})

    def revoke(self, artifact_id=None, capability_url=None):
        if not artifact_id and not capability_url:
            raise ValueError("revoke: artifact_id or capability_url required")
        return self._req("POST", "/v1/capabilities/revoke", {
            "artifact_id": _require_id("artifact", artifact_id, "artifact_id") if artifact_id else None,
            "capability_url": capability_url,
        })

    def receipt(self, artifact_id):
        """Ed25519-signed audit receipt. Verify with pulr.verify_receipt() or verify_receipt_with_server_key()."""
        return self._req("GET", f"/v1/artifacts/{_seg('artifact', artifact_id, 'artifact_id')}/receipt")

    def fetch_receipt_key(self):
        """The server's current receipt-signing key: {kid, algorithm: 'Ed25519', public_key_pem}."""
        return self._req("GET", "/.well-known/pulr-receipt-key")

    def verify_receipt_with_server_key(self, receipt_response, expected_sha256=None, expected_artifact_id=None):
        """Verify a receipt against the key published at /.well-known/pulr-receipt-key (not the key embedded
        in the receipt). Returns False when the signature, kid or expectations don't match; a network failure
        fetching the key raises."""
        server_key = self.fetch_receipt_key()
        if not isinstance(server_key, dict) or not isinstance(server_key.get("public_key_pem"), str):
            return False
        kid = None
        if isinstance(receipt_response, dict):
            kid = receipt_response.get("kid")
            if kid is None and isinstance(receipt_response.get("receipt"), dict):
                kid = receipt_response["receipt"].get("kid")
        if kid is not None and server_key.get("kid") is not None and kid != server_key.get("kid"):
            return False
        return verify_receipt(receipt_response, public_key_pem=server_key["public_key_pem"],
                              expected_sha256=expected_sha256, expected_artifact_id=expected_artifact_id)

    # -- agent identity --

    def register_agent(self, agent_id=None, private_key_pem=None, public_key_pem=None):
        """Register an Ed25519 agent key with this workspace and start signing uploads with it.

        - no key given: a fresh keypair is generated (needs `cryptography`: pip install pulr-sdk[verify])
        - private_key_pem (PKCS8 PEM): its public half is derived (needs `cryptography`) and registered
        - public_key_pem (SPKI PEM): registered as-is, no extra dependency (pass private_key_pem too if this
          client should sign with it)
        Returns {fingerprint, agent_id, private_key_pem, public_key_pem}. Keep the private key secret."""
        if public_key_pem is None:
            try:
                from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
                from cryptography.hazmat.primitives.serialization import (
                    Encoding, NoEncryption, PrivateFormat, PublicFormat, load_pem_private_key)
            except ImportError as e:
                raise ImportError("register_agent needs the 'cryptography' package to generate or derive a key "
                                  "(pip install pulr-sdk[verify]) — or pass public_key_pem (and private_key_pem) yourself") from e
            if private_key_pem is None:
                priv = Ed25519PrivateKey.generate()
                private_key_pem = priv.private_bytes(Encoding.PEM, PrivateFormat.PKCS8, NoEncryption()).decode()
            else:
                priv = load_pem_private_key(private_key_pem.encode() if isinstance(private_key_pem, str) else private_key_pem, password=None)
                if not isinstance(priv, Ed25519PrivateKey):
                    raise ValueError("register_agent: private_key_pem must be an Ed25519 key")
            public_key_pem = priv.public_key().public_bytes(Encoding.PEM, PublicFormat.SubjectPublicKeyInfo).decode()
        if isinstance(public_key_pem, bytes):
            public_key_pem = public_key_pem.decode()
        d = self._req("POST", "/v1/agents/register", {"public_key_pem": public_key_pem, "agent_id": agent_id})
        if private_key_pem is not None:
            self.agent_key_pem = private_key_pem
        return {
            "fingerprint": d.get("fingerprint") or _key_fingerprint(public_key_pem),
            "agent_id": d.get("agent_id"),
            "private_key_pem": private_key_pem,
            "public_key_pem": public_key_pem,
        }

    # -- sending in one call --

    def mail_send(self, to=None, subject=None, text=None, html=None, cc=None, artifact_ids=None, file_delivery=None, reply_to_message_id=None, send_at=None, idempotency_key=None):
        """Write an email and send it in one request. Returns {id, status, ...}: status is "queued", or
        "awaiting_approval" (with review_url) when the workspace owner reviews outgoing mail. Pass
        reply_to_message_id instead of to and subject to answer an email in its thread.

        send_at (a timezone-aware datetime, or an ISO 8601 str with a zone, in the future and at most 30 days
        ahead) sends it later: status is then "scheduled", with send_at. A naive datetime raises ValueError.
        idempotency_key (1 to 256 printable ASCII characters, no spaces) makes the call safe to repeat: for
        24 hours the same key with the same email returns the email already made instead of sending another;
        with a different email it raises PulrError 409 idempotency_key_reused."""
        many = lambda v: None if v is None else [v] if isinstance(v, str) else list(v)
        head = {"reply_to_message_id": _require_id("email", reply_to_message_id, "reply_to_message_id")} if reply_to_message_id else {"to": many(to), "cc": many(cc), "subject": subject}
        return self._req("POST", "/v1/emails", self._drop_none({**head, "text": text, "html": html, "artifact_ids": artifact_ids, "file_delivery": file_delivery, "send_at": _send_at(send_at)}),
                         headers=_idempotency_headers(idempotency_key))

    def mail_cancel_send(self, email_id):
        """Take back an email that has not left yet (a scheduled one, or one still queued). It becomes a
        draft again. Returns {id, status: "cancelled", thread_id}; PulrError 409 email_not_queued when there
        is nothing to take back."""
        return self._req("POST", "/v1/emails/" + _seg("draft", email_id, "email_id") + "/cancel", {})

    def mail_archive(self, thread_id):
        """Archive a conversation (by the thread_id of any email in it): reversible, deletes nothing.
        Needs the "manage" email permission."""
        return self._req("POST", "/v1/email/threads/" + _seg("thread", thread_id, "thread_id") + "/folder", {"folder": "archive"})

    def mail_unarchive(self, thread_id):
        """Move an archived conversation back to the inbox."""
        return self._req("POST", "/v1/email/threads/" + _seg("thread", thread_id, "thread_id") + "/folder", {"folder": "inbox"})

    def mail_send_status(self, email_id):
        """Where one sent email is now: scheduled (with send_at), queued, submitted, delivered, bounced..."""
        return self._req("GET", "/v1/emails/" + _seg("draft", email_id, "email_id"))

    # -- plan --

    def plan(self):
        """The workspace's plan, its limits and what has been used (usage.workspaces of usage.workspaces_limit on the account)."""
        return self._req("GET", "/v1/billing")

    # -- webhooks: endpoints, the events each one gets, the delivery log --

    def webhook_events(self):
        return self._req("GET", "/v1/webhooks/events")

    def webhook_list(self):
        return self._req("GET", "/v1/webhooks")

    def webhook_create(self, endpoint, events=None, authorization=None):
        """Register an HTTPS endpoint. Leave events out for every event. The answer carries signing_secret,
        shown only now and on rotation.

        authorization: the whole Authorization header value a receiver asks for (e.g. "Bearer abc123"),
        sent with every delivery next to the signature. It is stored encrypted and never returned:
        answers say authorization_set."""
        return self._req("POST", "/v1/webhooks", self._drop_none({"endpoint": endpoint, "events": events, "authorization": authorization}))

    def webhook_get(self, webhook_id):
        return self._req("GET", "/v1/webhooks/" + _seg("webhook", webhook_id, "webhook_id"))

    def webhook_update(self, webhook_id, endpoint=None, events=None, status=None, authorization=_UNSET):
        """Change the URL, the events, the status ("enabled" or "disabled"), or the receiver's authorization
        (a str sets it, None removes it, left out keeps it; a new URL removes it)."""
        body = self._drop_none({"endpoint": endpoint, "events": events, "status": status})
        if authorization is not self._UNSET:
            body["authorization"] = authorization
        return self._req("PATCH", "/v1/webhooks/" + _seg("webhook", webhook_id, "webhook_id"), body)

    def webhook_delete(self, webhook_id):
        return self._req("DELETE", "/v1/webhooks/" + _seg("webhook", webhook_id, "webhook_id"))

    def webhook_rotate_secret(self, webhook_id):
        return self._req("POST", "/v1/webhooks/" + _seg("webhook", webhook_id, "webhook_id") + "/rotate-secret", {})

    def webhook_test(self, webhook_id):
        """Sends a webhook.test event to the endpoint."""
        return self._req("POST", "/v1/webhooks/" + _seg("webhook", webhook_id, "webhook_id") + "/test", {})

    def webhook_deliveries(self, webhook_id, limit=25, offset=0):
        return self._req("GET", "/v1/webhooks/" + _seg("webhook", webhook_id, "webhook_id") + "/deliveries?" + urlencode({"limit": limit, "offset": offset}))

    def webhook_delivery(self, webhook_id, delivery_id):
        """One delivery with its payload."""
        return self._req("GET", "/v1/webhooks/" + _seg("webhook", webhook_id, "webhook_id") + "/deliveries/" + _seg("delivery", delivery_id, "delivery_id"))

    def webhook_replay(self, webhook_id, delivery_id):
        """Sends a stored delivery again, as a new message with the same payload."""
        return self._req("POST", "/v1/webhooks/" + _seg("webhook", webhook_id, "webhook_id") + "/deliveries/" + _seg("delivery", delivery_id, "delivery_id") + "/replay", {})

    # -- workspace --

    def whoami(self):
        return self._req("GET", "/v1/whoami")

    # -- an agent that signs itself up --

    @classmethod
    def sign_up(cls, username, human_email=None, base_url=None, timeout=60):
        """An agent opens a workspace and an email inbox for itself: no account and no API key needed, so
        this is a class method. username (3 to 40 characters: lowercase letters, digits, single hyphens)
        becomes the workspace name and the first part of the inbox address. The answer carries api_key,
        shown once: store it, then use PulrClient(api_key=...).

        Until a person stands behind the workspace it is receive-only: it reads email, writes drafts and
        keeps private files, but sends nothing and makes no file links. Pass human_email (or call
        agent_human() later) to have that person emailed a six-digit code for agent_verify(); or they
        paste the key at claim_url while signed in. base_url defaults to $PULR_API_URL, then https://pulr.ai."""
        if not isinstance(username, str) or not username.strip():
            raise ValueError("sign_up: username required")
        base_url = str(base_url or os.environ.get("PULR_API_URL") or DEFAULT_BASE_URL).rstrip("/")
        parts = urlsplit(base_url)
        if parts.scheme not in ("http", "https") or not parts.netloc:
            raise ValueError(f"sign_up: base_url must be an http(s) URL, got {base_url!r}")
        body = {"username": username.strip()}
        if human_email:
            body["human_email"] = human_email
        req = urllib.request.Request(base_url + "/v1/agent/sign-up", method="POST")
        req.add_header("User-Agent", f"pulr-sdk-python/{__version__}")
        req.add_header("Content-Type", "application/json")
        try:
            with _http_only_opener().open(req, data=json.dumps(body).encode(), timeout=timeout) as r:
                payload = r.read()
                status = r.status
        except urllib.error.HTTPError as e:
            raise PulrError.from_http_error(e) from None
        text = payload.decode("utf-8", "replace") if payload else ""
        try:
            return json.loads(text)
        except ValueError:
            raise PulrError(status, "non_json_response", " ".join(text.split())[:200], body=text) from None

    def agent(self):
        """Where this workspace stands with its owner: status is "receive_only", "awaiting_code" or
        "verified" (also the answer for a workspace a person created), with the inbox, limits (who it may
        email, whether it may make file links), claim_url while nobody owns it, and warmup during the
        first week after verification."""
        return self._req("GET", "/v1/agent")

    def agent_human(self, human_email):
        """Name the person this agent works for, on a workspace it opened with sign_up(). They are emailed
        a six-digit code (good for 24 hours) for agent_verify(); until then the agent may email only them.
        Naming someone else replaces the earlier name, twice at most."""
        return self._req("POST", "/v1/agent/human", {"human_email": human_email})

    def agent_verify(self, otp_code):
        """Finish sign-up with the code the human was emailed. The workspace becomes theirs and the
        receive-only limits end. PulrError 403 workspace_limit when their account is full: the code stays
        good, so call again once there is room."""
        return self._req("POST", "/v1/agent/verify", {"otp_code": str(otp_code)})

    def usage(self):
        """Storage and activity counters for this workspace."""
        return self._req("GET", "/v1/usage")

    def metrics(self, period=None, date_from=None, date_to=None, domain=None, event=None):
        """How this workspace's email is doing over a period, with its files and API use beside it. Counts
        and rates only.

        period is "24h" (by the hour), "7d" (the default), "15d", "30d" or "90d" (by UTC day); or give
        date_from and date_to as dates like "2026-11-29" (sent as from and to). domain narrows to one sending
        domain and event to one count (sent, delivered, delayed, bounced, complained, rejected, failed,
        received, opened, clicked). A period longer than the plan keeps is cut to history_days, and period["clamped"] says so.
        email["reputation"] holds the bounce and complaint rates of the last 7 days and lists in "over" the
        ones past the review line."""
        q = self._drop_none({"period": period, "from": date_from, "to": date_to, "domain": domain, "event": event})
        return self._req("GET", "/v1/metrics" + ("?" + urlencode(q) if q else ""))

    def audit(self, artifact_id=None, *, limit=None, offset=None):
        """Workspace audit log, newest first: audit(limit=..., offset=...) -> {events, total, limit, offset}.
        Passing an artifact_id (legacy form) returns that artifact's own events — see artifact_audit()."""
        if artifact_id:
            return self.artifact_audit(artifact_id)
        q = {}
        if limit is not None: q["limit"] = limit
        if offset is not None: q["offset"] = offset
        return self._req("GET", "/v1/audit" + ("?" + urlencode(q) if q else ""))

    def artifact_audit(self, artifact_id):
        """Audit events for one artifact: {artifact_id, events}."""
        return self._req("GET", f"/v1/artifacts/{_seg('artifact', artifact_id, 'artifact_id')}/audit")

    def create_key(self, name, agent_id=None):
        return self._req("POST", "/v1/keys", {"name": name, "agent_id": agent_id})

    def set_webhook(self, url):
        return self._req("POST", "/v1/workspaces/webhook", {"url": url})

    # -- Audience: saved contacts, the segments and topics they belong to, and broadcasts (one email to many of them) --
    # An API key manages the list and prepares broadcasts. It cannot send one: see request_broadcast().

    def audience(self):
        """The counts, segments, topics, sender address and footer address in one call."""
        return self._req("GET", "/v1/audience")

    def contacts(self, q=None, segment=None, status=None, limit=None, offset=None):
        """List contacts, newest first. q searches email and name, segment is a seg_... id, status is
        "subscribed" or "unsubscribed"; limit is at most 200 (default 50).
        Returns {contacts, total, limit, offset}."""
        p = {}
        if q: p["q"] = q
        if segment: p["segment"] = _require_id("segment", segment, "contacts: segment")
        if status: p["status"] = status
        if limit is not None: p["limit"] = limit
        if offset is not None: p["offset"] = offset
        return self._req("GET", "/v1/audience/contacts" + ("?" + urlencode(p) if p else ""))

    def add_contacts(self, contacts=None, emails=None, segment_id=None, source=None, consent=None):
        """Add contacts, up to 5,000 in one call. Give contacts (dicts like {"email", "first_name",
        "last_name", "properties"}, or plain addresses) or emails (one str with commas, spaces or new lines
        between addresses, or a list). segment_id also puts them in that segment. Someone already on the
        list has their name and properties updated, and an unsubscribe is never undone. source is "api"
        (the default), "manual" or "import".

        A list brought in from elsewhere (source "import", or more than 25 contacts in one call) needs
        consent: a sentence saying where the addresses came from and how they agreed to hear from you.
        Returns {added, updated, over_limit, invalid, invalid_more, limit, contact_ids}."""
        if emails is not None and not isinstance(emails, str):
            emails = ",".join(emails)
        return self._req("POST", "/v1/audience/contacts", self._drop_none({
            "contacts": list(contacts) if contacts is not None else None, "emails": emails,
            "segment_id": _require_id("segment", segment_id, "add_contacts: segment_id") if segment_id is not None else None,
            "source": source, "consent": consent,
        }))

    def get_contact(self, contact_id):
        """One contact, with the segments it is in and the topics it opted out of. Returns {contact}."""
        return self._req("GET", "/v1/audience/contacts/" + _seg("contact", contact_id, "contact_id"))

    def update_contact(self, contact_id, first_name=None, last_name=None, properties=None, subscribed=None):
        """Change a contact: first_name, last_name, properties (replaces them all) and subscribed (True or
        False). Arguments left out keep their value; pass "" to clear a name. Returns {contact}."""
        return self._req("PATCH", "/v1/audience/contacts/" + _seg("contact", contact_id, "contact_id"),
                         self._drop_none({"first_name": first_name, "last_name": last_name, "properties": properties, "subscribed": subscribed}))

    def delete_contact(self, contact_id):
        """Delete a contact. Returns {action: "delete", changed, asked}."""
        return self._req("DELETE", "/v1/audience/contacts/" + _seg("contact", contact_id, "contact_id"))

    def bulk_contacts(self, action, contact_ids, segment_id=None, topic_id=None):
        """One action over many contacts (up to 5,000). action is "add_to_segment" or "remove_from_segment"
        (with segment_id), "subscribe_topic" or "unsubscribe_topic" (with topic_id), "subscribe",
        "unsubscribe" or "delete". Returns {action, changed, asked}."""
        if isinstance(contact_ids, str) or not contact_ids:
            raise ValueError("bulk_contacts: contact_ids must be a list of contact ids")
        return self._req("POST", "/v1/audience/contacts/bulk", self._drop_none({
            "action": action,
            "contact_ids": [_require_id("contact", c, "bulk_contacts: contact_ids") for c in contact_ids],
            "segment_id": _require_id("segment", segment_id, "bulk_contacts: segment_id") if segment_id is not None else None,
            "topic_id": _require_id("topic", topic_id, "bulk_contacts: topic_id") if topic_id is not None else None,
        }))

    def segments(self):
        """This workspace's segments, each with how many contacts are in it. Returns {segments}."""
        return self._req("GET", "/v1/audience/segments")

    def create_segment(self, name):
        """Create a segment. Names are 1-60 characters and unique in the workspace (case does not matter).
        Returns {segment}."""
        return self._req("POST", "/v1/audience/segments", {"name": name})

    def rename_segment(self, segment_id, name):
        """Rename a segment. Returns {segment}."""
        return self._req("PATCH", "/v1/audience/segments/" + _seg("segment", segment_id, "segment_id"), {"name": name})

    def delete_segment(self, segment_id):
        """Delete a segment. Its contacts stay on the list. Returns {deleted}."""
        return self._req("DELETE", "/v1/audience/segments/" + _seg("segment", segment_id, "segment_id"))

    def topics(self):
        """This workspace's topics, each with how many contacts opted out of it. Everyone subscribed receives
        a topic until they opt out of it. Returns {topics}."""
        return self._req("GET", "/v1/audience/topics")

    def create_topic(self, name, description=None):
        """Create a topic. Returns {topic}."""
        return self._req("POST", "/v1/audience/topics", self._drop_none({"name": name, "description": description}))

    def update_topic(self, topic_id, name=None, description=None):
        """Change a topic's name or description (pass "" to clear the description). Returns {topic}."""
        return self._req("PATCH", "/v1/audience/topics/" + _seg("topic", topic_id, "topic_id"), self._drop_none({"name": name, "description": description}))

    def delete_topic(self, topic_id):
        """Delete a topic. Returns {deleted}."""
        return self._req("DELETE", "/v1/audience/topics/" + _seg("topic", topic_id, "topic_id"))

    def broadcasts(self):
        """Every broadcast of this workspace, newest first. Returns {broadcasts}."""
        return self._req("GET", "/v1/audience/broadcasts")

    def get_broadcast(self, broadcast_id):
        """One broadcast with its totals, what still stands in the way of sending it ("problems"), and the
        addresses that bounced, complained or failed ("trouble"). Returns {broadcast, trouble}."""
        return self._req("GET", "/v1/audience/broadcasts/" + _seg("broadcast", broadcast_id, "broadcast_id"))

    def create_broadcast(self, name=None, subject=None, body=None, html=None, from_name=None, target=None):
        """Write a broadcast as a draft. body is plain text; html is an optional formatted version. target
        says who it is for: {"kind": "all"} (the default), {"kind": "segment", "segment_id": ...} or
        {"kind": "topic", "topic_id": ...}. {{first_name}}, {{last_name}}, {{email}} and any custom property
        are filled in for each person; {{first_name|there}} says what to write when it is empty.
        Returns {broadcast}, whose "problems" lists what still stands in the way of sending it."""
        return self._req("POST", "/v1/audience/broadcasts", self._drop_none({"name": name, "subject": subject, "body": body, "html": html, "from_name": from_name, "target": target}))

    def update_broadcast(self, broadcast_id, name=None, subject=None, body=None, html=None, from_name=None, target=None):
        """Change a draft: the same arguments as create_broadcast(), and those left out keep their value
        (pass "" to clear name, html or from_name). A change after request_broadcast() makes it a draft
        again, so it has to be asked for again. Returns {broadcast}."""
        return self._req("PATCH", "/v1/audience/broadcasts/" + _seg("broadcast", broadcast_id, "broadcast_id"),
                         self._drop_none({"name": name, "subject": subject, "body": body, "html": html, "from_name": from_name, "target": target}))

    def delete_broadcast(self, broadcast_id):
        """Delete a draft, or a broadcast still awaiting approval. One that is scheduled, sending or sent
        raises PulrError 409. Returns {deleted}."""
        return self._req("DELETE", "/v1/audience/broadcasts/" + _seg("broadcast", broadcast_id, "broadcast_id"))

    def preview_broadcast(self, broadcast_id):
        """What one recipient would get: {subject, text, html, from, to, recipients, problems}."""
        return self._req("GET", "/v1/audience/broadcasts/" + _seg("broadcast", broadcast_id, "broadcast_id") + "/preview")

    def request_broadcast(self, broadcast_id, scheduled_at=None):
        """Ask for a broadcast to be sent. An API key cannot send one: the broadcast becomes
        "awaiting_approval" and the workspace owner sends it from the dashboard, after confirming the list
        asked to hear from them. scheduled_at (an ISO date and time) is the time asked for. A broadcast that
        is not ready (no inbox, no postal address, no subject, no message or nobody to receive it) raises
        PulrError 409 broadcast_not_ready. Returns {broadcast, status: "awaiting_approval"}."""
        return self._req("POST", "/v1/audience/broadcasts/" + _seg("broadcast", broadcast_id, "broadcast_id") + "/send",
                         self._drop_none({"scheduled_at": scheduled_at}))


def verify_receipt(receipt_response, public_key_pem=None, expected_sha256=None, expected_artifact_id=None):
    """Verify an Ed25519-signed receipt. Returns True/False and never raises on malformed input.

    public_key_pem (preferred, e.g. from PulrClient.fetch_receipt_key()) overrides the key embedded in the
    response. When expected_sha256 / expected_artifact_id are given, the receipt's artifact block must match.
    Requires: pip install pulr-sdk[verify] (ImportError otherwise — a setup problem, not a verification result)."""
    try:
        from cryptography.hazmat.primitives.serialization import load_pem_public_key
        from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey
    except ImportError as e:
        raise ImportError("receipt verification needs the 'cryptography' package: pip install pulr-sdk[verify]") from e
    try:
        if not isinstance(receipt_response, dict):
            return False
        receipt = receipt_response.get("receipt")
        sig_b64 = receipt_response.get("signature_b64")
        pem = public_key_pem or receipt_response.get("public_key_pem")
        algorithm = receipt_response.get("algorithm")
        if not isinstance(receipt, dict) or not isinstance(sig_b64, str) or not isinstance(pem, (str, bytes)):
            return False
        if algorithm is not None and algorithm != "Ed25519":
            return False
        key = load_pem_public_key(pem.encode() if isinstance(pem, str) else pem)
        if not isinstance(key, Ed25519PublicKey):
            return False
        sig = base64.b64decode(sig_b64, validate=True)
        if len(sig) != 64:
            return False
        # compact separators match JavaScript's JSON.stringify byte-for-byte (key order is preserved)
        payload = json.dumps(receipt, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
        key.verify(sig, payload)  # raises InvalidSignature
        art = receipt.get("artifact")
        if expected_sha256 is not None:
            if not isinstance(art, dict) or str(art.get("sha256") or "").lower() != str(expected_sha256).strip().lower():
                return False
        if expected_artifact_id is not None:
            if not isinstance(art, dict) or art.get("artifact_id") != expected_artifact_id:
                return False
        return True
    except Exception:  # InvalidSignature, binascii.Error, UnicodeEncodeError, ValueError, TypeError, ...
        return False
