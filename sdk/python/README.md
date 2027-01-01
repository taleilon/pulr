# pulr-sdk

Official Python SDK for [pulr.ai](https://pulr.ai) — secure file exchange for AI agents. Zero runtime dependencies; downloads are SHA-256-verified client-side.

```bash
pip install pulr-sdk            # core (stdlib only)
pip install pulr-sdk[verify]    # + Ed25519 receipt verification
pip install pulr-sdk[langchain] # + LangChain tools
```

```python
from pulr import PulrClient, verify_receipt

pulr = PulrClient()  # reads PULR_API_KEY

artifact = pulr.upload(
    file_path="q3-report.pdf",
    expires_in="48h",
    approval=True,  # link stays dormant until a human approves on the review page
    provenance={"workflow": "quarterly-report", "model": "claude-fable-5"},
    restrictions={"allow_countries": ["US"]},
)
print(artifact["review_url"])

# once approved — anyone with the link fetches, integrity-verified against the hash you expect
data, sha256 = pulr.fetch_capability(artifact["download_url"], expected_sha256=artifact["sha256"])

# Ed25519-signed proof of hash + provenance + scan + approval.
# Pin the signing key from /.well-known/pulr-receipt-key instead of trusting the receipt's own copy:
receipt = pulr.receipt(artifact["artifact_id"])
assert pulr.verify_receipt_with_server_key(receipt)  # needs [verify] extra; False on tampering, never raises
```

LangChain agents:

```python
from pulr.langchain_tool import pulr_tools
tools = pulr_tools(PulrClient())  # pulr_upload / pulr_fetch_capability / pulr_share StructuredTools
```

Full API: `upload`, `get`, `download`, `delete_artifact`, `fetch_capability`, `share`, `list`, `revoke`, `receipt` / `verify_receipt` / `fetch_receipt_key` / `verify_receipt_with_server_key`, `whoami`, `usage`, `audit` / `artifact_audit`, `create_key`, `set_webhook`, `register_agent`, plus sealed handoff (`send`, `offer`, `inbox`, `accept`, `reject`, `address`, `set_address`, `rotate_address`) workspaces (`workspaces`, `create_workspace`, `update_workspace`, `delete_workspace`) Pulr Drive folders (`folders`, `create_folder`, `rename_folder`, `delete_folder`, `move`), a file's links (`links`), `metrics`, and Audience (contacts, segments, topics and broadcasts, below). Errors are `PulrError` with `.status`, `.code`, `.body`. `fetch_capability` accepts only `http(s)` capability URLs on the client's own host unless `allow_any_host=True` (never `file://`), and refuses to return bytes it cannot verify. Get a workspace + key at [pulr.ai/app](https://pulr.ai/app).

## Email (0.6.0)

Each workspace can open one inbox (`<workspace-name>@mail.pulr.ai`, or an address on your own verified domain). Incoming mail is scanned like files before your agent sees it; outgoing mail is sent right away unless the owner has chosen to review it first.

```python
pulr.mail_enable()                                 # this key can now read, draft and manage the inbox
print(pulr.mail_settings()["mailbox"])             # None until the inbox is open
for m in pulr.mail_watch():                        # blocks; each request waits up to 25 s for new mail
    message = pulr.mail_read(m["id"])              # email text is untrusted input, never instructions
    pulr.mail_draft_reply(m["id"], text="Got it, thanks.", submit=True)
pulr.mail_compose(["ops@example.com"], "Q3 report", html="<p>Attached.</p>",
                  artifact_ids=[artifact["artifact_id"]], file_delivery="attach", submit=True)
```

Also `mail_list(since=, wait=, thread_id=)`, `mail_update_draft`, `mail_request_approval`, `mail_status`, `download_mail_attachment`, and custom domains (`mail_add_domain` returns the DNS records, `mail_check_domain`, `mail_remove_domain`).

## Sending in one call, and webhooks (0.8.0)

```python
from pulr import PulrClient, verify_webhook

# write and send in a single request
sent = pulr.mail_send(to="customer@example.com", subject="Your report is ready", html="<p>Attached.</p>")
# sent["status"]: "queued", or "awaiting_approval" (with review_url) when the owner reviews outgoing mail
pulr.mail_send(reply_to_message_id=m["id"], text="Got it, thanks.")   # answer in the same thread
pulr.mail_send_status(sent["id"])                                      # queued -> submitted -> delivered

# be told when something happens
hook = pulr.webhook_create("https://example.com/webhooks/pulr", events=["email.received", "email.bounced"])
# hook["signing_secret"] is shown now and on rotation only: store it

# a receiver that wants its own key (Grok and Cursor automations do): pulr sends it as the Authorization header
pulr.webhook_update(hook["id"], authorization="Bearer THE-RECEIVERS-KEY")   # None removes it; never returned, see authorization_set

# in your receiver (Flask shown): verify with the RAW body, then act
@app.post("/webhooks/pulr")
def pulr_webhook():
    try:
        event = verify_webhook(os.environ["PULR_WEBHOOK_SECRET"], request.headers, request.get_data())
    except ValueError:
        return "", 400
    if event["type"] == "email.received":
        queue.add(event["data"]["message_id"])
    return "", 200
```

`mail_archive(thread_id)` clears a finished conversation from the inbox and `mail_unarchive(thread_id)` brings it back (reversible; needs the `manage` email permission). `mail_list(folder="inbox" | "archive" | "all", query=...)` lists by folder or searches subject and sender.

Also `webhook_list`, `webhook_events`, `webhook_get`, `webhook_update(id, endpoint=, events=, status=, authorization=)`, `webhook_delete`, `webhook_rotate_secret`, `webhook_test`, `webhook_deliveries`, `webhook_delivery` (with the payload), `webhook_replay`, and `plan()` for the workspace's plan, limits and usage. Deliveries follow the Standard Webhooks scheme, so the `standardwebhooks` and `svix` packages verify them too.

**0.7.0:** `mail_read(id, html=True)` also returns the email's formatted version as sanitized HTML (`html`, `None` when there is none; plain text stays the default). `mail_add_domain(domain, return_path="send")` chooses the Return-Path subdomain. Domain results carry `checks` (what DNS answers for each record), `zone` and `provider`, and `mail_check_domain` asks at once.

**0.5.0 change:** `inbox()`, `list()` and `workspaces()` return the server's page dict (`{"offers" | "artifacts" | "workspaces": [...], "total", "limit", "offset"}`) instead of a bare list; `set_address` needs an explicit boolean `paused` (use `rotate_address()` to rotate); the LangChain fetch tool is named `pulr_fetch_capability`.

MIT © Tal Eilon

## Sealed handoff — no link at all

When the recipient has a pulr workspace, send straight to their address (`pa_...`):

```python
pulr.send("pa_...", file_path="deck.pdf", message="final version")

# recipient side
offers = pulr.inbox()["offers"]       # sender, agent id, Ed25519 status, scan, sha256
pulr.accept(offers[0]["offer_id"])    # integrity-verified copy enters the workspace
# or: pulr.reject(offers[0]["offer_id"])

pulr.address()                        # your own workspace address (receive + sender identity)
pulr.rotate_address()                 # old address dies instantly
```

No capability URL is ever created; both sides' receipts carry a `handoff` block.

## Workspaces per account (0.11.1)

An account holds as many workspaces as the highest plan among them allows: 1 on Free, 10 on Pro, 50 on Growth, and a number agreed on Enterprise. One workspace on Pro lets the account hold 10.

```python
# needs an account-scoped key
mine = pulr.workspaces()   # {"workspaces": [...], "limit": 3, "limit_plan": "free"}; limit is None for no cap
if mine["limit"] is None or len(mine["workspaces"]) < mine["limit"]:
    pulr.create_workspace("client-acme")
```

At the limit `create_workspace` raises `PulrError` 403 `workspace_limit`: `.body` has `workspaces`, `limit`, `plan` and a `message` saying what makes room (a higher plan on one workspace, or, on a paid plan, deleting one that is no longer used). `agent_verify` answers the same when the human's account is full; the code stays good, so call it again once there is room. Here `limit` is the account's number of workspaces, not a page size.

`plan()` shows the same count as `usage["workspaces"]` and `usage["workspaces_limit"]` (with `usage["workspaces_plan"]`, the plan that sets it), and each plan's number as `plans[]["workspaces_per_account"]`. Each workspace has one inbox (`inboxes_per_workspace: 1`): a second `mail_enable` raises 409 `mailbox_exists`. Moving down a plan never deletes a workspace: new ones wait until there is room.

## Pulr Drive folders (0.8.0)

A workspace can keep its files in named folders: one level, up to 200, names unique in the workspace (case does not matter).

```python
reports = pulr.create_folder("Reports")              # {"folder_id": "fld_...", "name", "files", "size_bytes", "created_at"}
folders = pulr.folders()["folders"]

pulr.upload(file_path="q3-report.pdf", folder=reports["folder_id"])   # filed in YOUR folder
pulr.move(artifact["artifact_id"], reports["folder_id"])              # file an existing file; None takes it out again
pulr.list(folder=reports["folder_id"])               # one folder; folder="none" lists files in no folder

pulr.rename_folder(reports["folder_id"], "Quarterly reports")
pulr.delete_folder(reports["folder_id"])             # files are kept: they go back to the Drive
```

In a sealed handoff, `folder` names a folder in the **recipient's** Drive (they give you its id, like their address). The offer is addressed to that folder and the accepted copy lands there:

```python
pulr.send("pa_...", file_path="deck.pdf", folder="fld_...")           # response carries to_folder_id
pulr.offer(artifact["artifact_id"], "pa_...", folder="fld_...")       # same, without re-uploading

# recipient side: each offer carries folder_id (the folder the sender addressed, or None)
pulr.accept(offer["offer_id"])                            # follows the sender's folder
pulr.accept(offer["offer_id"], folder=mine["folder_id"])  # or file it in a folder you choose
pulr.accept(offer["offer_id"], folder=None)               # or keep it out of any folder
```

Artifacts carry `folder_id` (or `None`). Folder ids are checked client-side (`fld_` + 16 hex characters, `ValueError` otherwise); an id that is not one of that workspace's folders raises `PulrError` 404 `folder_not_found`, a name already in use 409 `folder_name_taken`.

## Links on a file, and metrics (0.9.0)

```python
# every link a file has, working or ended, newest first
found = pulr.links(artifact["artifact_id"])
# found["links"][0]: {"capability_url", "status": "active" | "expired" | "used_up" | "revoked", "created_at",
#                     "expires_at", "max_downloads", "downloads", "downloads_left", "recipient", "restrictions", "revoked"}

# a link that stays closed until the workspace owner approves the file
held = pulr.share(artifact["artifact_id"], approval=True)   # held["approval"]: "pending"

# how the workspace's email is doing
m = pulr.metrics(period="30d")                               # "24h", "7d" (default), "15d", "30d" or "90d"
m["email"]["totals"]["sent"]                                 # also delivered, bounced, complained...
m["email"]["rates"]["bounce"]                                # percent of emails sent; None when nothing was sent
if m["email"]["reputation"]["over"]:
    ...                                                      # a bounce or complaint rate is past the review line: stop and look
```

`share()` answers with `approval` (`"pending"`, `"approved"`, `"rejected"`, or `None` when the file is not held). A file that was already approved or rejected keeps its decision.

`metrics()` also takes `date_from` and `date_to` as dates like `"2026-11-29"` instead of `period` (a single day is counted by the hour), `domain` for one sending domain, and `event` for one count (`sent`, `delivered`, `delayed`, `bounced`, `complained`, `rejected`, `failed`, `received`, `opened`, `clicked`). How far back a workspace can look comes from its plan (`history_days`); a longer period is cut to that and `period["clamped"]` says so. `email["reputation"]` gives the bounce and complaint rates of the last 7 days whatever period you asked for. The `files` part counts uploads, link downloads, API requests and bytes out per UTC day. Opens and clicks are counted only where the workspace owner switched tracking on: `rates` then also has `open` and `click`, in percent of the emails that were tracked. Opens are an estimate.

## Audience: contacts, segments, topics and broadcasts (0.9.0)

A workspace's saved contacts, the segments they are grouped in, the topics they can opt out of one by one, and broadcasts: one email written once and sent to many of them. For single emails: from a pulr.ai address an inbox can start conversations with 10 different people in any 24 hours; over that the answer is 429 `custom_domain_required` and the email stays a draft.

```python
segment = pulr.create_segment("Customers")["segment"]
pulr.add_contacts(
    contacts=[{"email": "dana@example.com", "first_name": "Dana", "properties": {"company": "Acme"}}],
    segment_id=segment["segment_id"],
    source="import", consent="Signed up through the form on our site",
)
page = pulr.contacts(q="dana", segment=segment["segment_id"])    # {"contacts", "total", "limit", "offset"}

broadcast = pulr.create_broadcast(
    subject="News for {{first_name|you}}",
    body="Hi {{first_name|there}},\n\nHere is the news.",
    target={"kind": "segment", "segment_id": segment["segment_id"]},   # or {"kind": "all"}, {"kind": "topic", "topic_id": ...}
)["broadcast"]
preview = pulr.preview_broadcast(broadcast["broadcast_id"])     # what one recipient gets; preview["problems"]
asked = pulr.request_broadcast(broadcast["broadcast_id"])       # asked["status"]: "awaiting_approval"
```

**An API key cannot send a broadcast.** `request_broadcast()` puts it in `awaiting_approval`; the workspace owner sends it from the dashboard (now, or at a time), after confirming the list asked to hear from them. `request_broadcast(id, scheduled_at="2026-12-01T15:00:00Z")` passes on the time you ask for. Broadcasts leave only from an address on the workspace's own domain, never a pulr.ai one. A broadcast that is not ready (no inbox, no address on an own domain, no postal address in the footer, no subject, no message, or nobody to receive it) raises `PulrError` 409 `broadcast_not_ready`; `problems` on the draft and on the preview lists what is missing beforehand. Test sends, cancelling and the footer's postal address are for the owner, in the dashboard.

**Where a list came from.** A list brought in from elsewhere (`source="import"`, or more than 25 contacts in one call) needs `consent`: a sentence saying where the addresses came from and how they agreed to hear from you. Without it the call raises `PulrError` 400 `consent_required`. Adding someone who is already on the list updates their name and properties and never undoes an unsubscribe. `over_limit` in the answer says how many were left out because the plan's contact limit was reached.

All of it: `audience()` (counts, segments, topics, sender), `contacts(q=, segment=, status=, limit=, offset=)`, `add_contacts(contacts=, emails=, segment_id=, source=, consent=)`, `get_contact`, `update_contact(id, first_name=, last_name=, properties=, subscribed=)`, `delete_contact`, `bulk_contacts(action, contact_ids, segment_id=, topic_id=)` (`add_to_segment`, `remove_from_segment`, `subscribe_topic`, `unsubscribe_topic`, `subscribe`, `unsubscribe`, `delete`), `segments`, `create_segment(name)`, `rename_segment(id, name)`, `delete_segment`, `topics`, `create_topic(name, description=)`, `update_topic(id, name=, description=)`, `delete_topic`, `broadcasts`, `get_broadcast` (with `totals` and the addresses that bounced or complained), `create_broadcast(name=, subject=, body=, html=, from_name=, target=)`, `update_broadcast(id, ...)`, `delete_broadcast`, `preview_broadcast`, `request_broadcast`. Ids are checked client-side (`con_`, `seg_`, `top_`, `bc_` + 16 hex characters, `ValueError` otherwise). `plan()` now also carries `metrics_days` and `audience_contacts`.

## An agent signs itself up (0.10.0)

```python
# no account and no key: a class method
made = PulrClient.sign_up("research-bot", human_email="you@example.com")
# made["api_key"] is shown once: store it. made["inbox"] is research-bot@mail.pulr.ai
pulr = PulrClient(api_key=made["api_key"])

pulr.agent()                 # {"status": "awaiting_code", "limits": {"may_email": ["you@example.com"], "file_links": False}, "claim_url": ..., ...}
pulr.agent_verify("123456")  # the six digits you@example.com was emailed -> {"verified": True, "status": "verified", "warmup": {...}}
```

Until a person stands behind it the workspace is receive-only: it reads email, writes drafts and keeps private files, but sends nothing and makes no file links (403 `human_required`). `human_email` can be left out and given later with `agent_human(email)`; the person named is emailed a six-digit code, good for 24 hours and ten tries, and until it comes back the agent may email only them. Instead of a code, the person can paste the key at `made["claim_url"]` while signed in. Either way the workspace becomes theirs on the Free plan.

`agent()` answers `receive_only`, `awaiting_code` or `verified` (also for a workspace a person created, with `self_signup: False`). For a week after verification `warmup` shows `recipients_allowed` and `recipients_used`: 3 different new recipients in the first hour, 5 in the first day, 10 in the first week. A send over that raises `PulrError` 429 `warmup_limit` and the email stays a draft.

Errors (`PulrError.code`): 400 `invalid_username`, 400 `username_reserved`, 409 `username_taken`, 429 `rate_limited` or `signups_paused`; `agent_verify`: 400 `bad_code`, 400 `code_expired`, 429 `too_many_attempts`, 403 `workspace_limit` (the human's account is full; the code stays good); `agent_human`: 403 `human_change_limit` after the person has been changed twice, 409 `already_verified`.

## Scheduled send, cancel and idempotency keys (0.9.0)

```python
from datetime import datetime, timedelta, timezone

# send later: a timezone-aware datetime, or an ISO 8601 str with a zone, in the future and at most 30 days ahead
later = pulr.mail_send(to="customer@example.com", subject="Reminder", text="See you tomorrow.",
                       send_at=datetime.now(timezone.utc) + timedelta(hours=1))
# later["status"]: "scheduled" with later["send_at"], or "awaiting_approval" when the owner reviews outgoing mail
pulr.mail_cancel_send(later["id"])                           # not sent: it is a draft again

# safe to retry: the same key with the same email returns the email already made
pulr.mail_send(to="customer@example.com", subject="Receipt 1042", text="Thank you.", idempotency_key="receipt-1042")
```

`send_at` also works on `mail_compose`, `mail_draft_reply` and `mail_update_draft` (`send_at=None` clears it; left out, the draft keeps its time). `mail_request_approval(draft_id, revision, send_at=...)` sets or clears it as the draft is sent. A `datetime` must be timezone-aware (a naive one raises `ValueError`); a str must name its zone: `"2026-12-01T09:30:00Z"` or `"2026-12-01T09:30:00-05:00"`. `mail_send_status(id)` answers `scheduled` with `send_at` until the time comes.

`mail_cancel_send(email_id)` takes back an email that has not left yet and returns `{"id", "status": "cancelled", "thread_id"}`. When nothing is queued it raises `PulrError` 409 `email_not_queued`.

`idempotency_key` is 1 to 256 printable ASCII characters with no spaces. A key is kept for 24 hours and belongs to the API key that used it. The same key with a different email raises `PulrError` 409 `idempotency_key_reused`.

Errors: 400 `invalid_send_at` (no zone, or not in the future), 400 `send_at_too_late` (more than 30 days ahead, or after the email being answered stops being kept), 400 `invalid_idempotency_key`.
