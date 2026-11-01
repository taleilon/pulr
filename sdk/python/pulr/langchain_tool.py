"""LangChain tools for pulr.ai. Requires: pip install pulr-sdk[langchain]

    from pulr import PulrClient
    from pulr.langchain_tool import pulr_tools

    tools = pulr_tools(PulrClient())   # reads PULR_API_KEY (and PULR_API_URL)
    # -> [pulr_upload, pulr_fetch_capability, pulr_share] StructuredTools for any agent

Note: the fetch tool is named pulr_fetch_capability — it takes a capability URL, unlike the
MCP server's pulr_fetch, which takes an artifact_id.
"""

import json

from . import PulrError


def pulr_tools(client):
    try:
        from langchain_core.tools import StructuredTool
    except ImportError as e:
        raise ImportError("LangChain tools need langchain-core: pip install pulr-sdk[langchain]") from e

    def upload(content: str, filename: str = "artifact.txt", expires_in: str = "24h",
               approval: bool = False, description: str = "") -> str:
        """Upload text content to pulr.ai. Returns JSON with download_url (capability link),
        review_url (human review page), sha256, and scan verdict. Set approval=True to hold
        the link until a human approves on the review page."""
        a = client.upload(content=content, filename=filename, expires_in=expires_in,
                          approval=approval, description=description or None)
        return json.dumps({k: a.get(k) for k in ("artifact_id", "download_url", "review_url", "sha256", "status")})

    def fetch_capability(capability_url: str) -> str:
        """Fetch a pulr.ai capability URL (https://pulr.ai/a/cap_...) and return its text content,
        sha256-verified. Only http(s) URLs on the configured pulr host with a /a/cap_... path are
        accepted; anything else is refused. Binary content is summarised, not returned."""
        try:
            raw, digest = client.fetch_capability(capability_url)
        except (ValueError, PulrError) as e:
            return f"error: {e}"
        try:
            return raw.decode()
        except UnicodeDecodeError:
            return f"<binary {len(raw)} bytes, sha256 {digest}>"

    def share(artifact_id: str, expires_in: str = "24h", max_downloads: int = 1) -> str:
        """Create a fresh capability URL for an existing pulr.ai artifact (defaults to burn-after-reading)."""
        return json.dumps(client.share(artifact_id, expires_in=expires_in, max_downloads=max_downloads))

    return [
        StructuredTool.from_function(upload, name="pulr_upload"),
        StructuredTool.from_function(fetch_capability, name="pulr_fetch_capability"),
        StructuredTool.from_function(share, name="pulr_share"),
    ]
