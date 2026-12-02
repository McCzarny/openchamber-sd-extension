# Live API smoke test

Read-only checks against the installed OpenChamber desktop app on 2026-11-27. No prompts were
sent, no input was answered, nothing was archived, and no deep links were opened.

Discovery: `~/.config/openchamber/settings.json` contained `"desktopLocalPort": 57123`. The
desktop app did not create a `run/openchamber-<port>.json` file (only
`run/instances/<pid>/...`), which is why `settings.json` is the primary desktop source.

## `GET /health`

```json
{
  "status": "ok",
  "timestamp": "2026-11-27T09:18:39.031Z",
  "openchamberVersion": "2.8.1",
  "runtime": "desktop",
  "compatibility": { "apiVersion": 1, "minClientApiVersion": 1 },
  "serverId": "Nmi3…",
  "openCodePort": 53138,
  "openCodeRunning": true,
  "apiOnly": false
}
```

## `GET /api/version`

```json
{
  "status": "ok",
  "openchamberVersion": "2.8.1",
  "runtime": "desktop",
  "startedAt": "2026-11-27T07:06:18.423Z",
  "serverId": "Nmi3…"
}
```

## `GET /api/system/info`

```json
{ "openchamberVersion": "2.8.1", "runtime": "desktop", "pid": 81215, "port": 57123, "tunnelUrl": null }
```

## `GET /api/session`

Returns a global cross-project list. A record (title redacted, long fields trimmed):

```json
{
  "data": [
    {
      "id": "ses_de3c75b7dffe9WnT83CKpTqBzx",
      "projectID": "9ebc4c44…",
      "location": { "directory": "/Users/…/opencode-sd-extension" },
      "title": "OpenChamber Stream Deck plugin",
      "agent": "build",
      "model": { "id": "deepseek-v4.1-flash", "providerID": "opencode-go" },
      "outcome": "succeeded",
      "time": { "created": 1795769803953, "updated": 1795771117407, "busy": 1795771018490, "idle": 1795771117398, "viewed": 1795771117398 },
      "metadata": { "openchamber": { "work": { "state": "open" } } }
    }
  ]
}
```

The list includes archived records (`time.archived`) and child/operator sessions. The plugin keeps
all non-archived sessions, hides child sessions by default, and lets the scope setting hide
non-active ones.

### Subagent lineage

Subagent sessions carry `parentID`; the record otherwise has the same shape:

```json
{
  "id": "ses_e01efcc9fffe…",
  "parentID": "ses_e3e4d7954ffe…",
  "title": "Audit campaign and economy loops",
  "agent": "explore",
  "outcome": "succeeded",
  "time": { "updated": 1795266688439, "idle": 1795266688457, "viewed": 1795266688457 }
}
```

The same ids can appear in `/api/session/active` (`type: "running"`) and
`/api/sessions/status` (`status: "busy" | "retry"`, or a `pending` bucket). In the 58-session page
the plugin requested on 2026-11-27, 11 sessions had a `parentID` and 5 top-level sessions owned
children (2, 4, 3, 1 and 1). Every child's parent was present in that page; no child was active at
the moment of the check. The plugin hides child views by default, counts all non-archived
descendants on the top-level ancestor, and drops a child whose parent is not in the page.

A later check that day found a second lineage form. Operator and workflow children have
`parentID: null` and carry the link in metadata instead:

```json
{
  "id": "ses_de37c0f9dffenHeS7zhJTqxekn",
  "title": "Prioritize sessions needing input",
  "parentID": null,
  "metadata": { "openchamber": { "kind": "operator-child", "parentID": "ses_de3c75b7dffe9WnT83CKpTqBzx" } }
}
```

`workflow-agent` uses the same shape. The parent record (the lead session) has no `parentID` and
`metadata.openchamber.lead` instead. The plugin resolves parentage from a top-level `parentID` first,
then from metadata only for those two kinds, matching OpenChamber's server helper.

## `GET /api/session/:sessionID/message?type=user&limit=1&order=desc`

Used only for slot ordering. It returns the newest user message for the session:

```json
{
  "data": [
    {
      "id": "msg_21cd739430011K8WWXbeNucV83",
      "time": { "created": 1795780196678 },
      "text": "Also, if it's possible try to sort sessions not by creation time, but based on the last user message.",
      "type": "user"
    }
  ],
  "cursor": { "previous": "…", "next": "…" }
}
```

`time.created` is the sort key. A session with no matching message returns `{ "data": [] }`. The
installed `@opencode/client` 2.4.2 exposes it as
`client.message.list({ sessionID, type: "user", limit: 1, order: "desc" })`; despite the route name,
the group is `message` (`client.session.message` only has `get`). The plugin follows that live shape.
The request took about 2 ms in the check, which makes the batched first lookup cheap.

## `GET /api/session/active`

```json
{ "data": { "ses_de3c02baeffeq8Bdh059ZuWigF": { "type": "running" } } }
```

## `GET /api/sessions/status`

```json
{
  "sessions": {
    "ses_de3c75b7dffe9WnT83CKpTqBzx": { "status": "idle", "lastUpdateAt": 1795771117400, "metadata": {}, "turnStartedAt": 1795771018490 },
    "ses_de3c02baeffeq8Bdh059ZuWigF": { "status": "busy", "lastUpdateAt": 1795771115151, "metadata": {}, "turnStartedAt": 1795770274994 },
    "ses_de3b3ba0bffeaCZcGpxkyi0Gfb": { "status": "retry", "lastUpdateAt": 1795771116901, "metadata": {} }
  },
  "pending": {
    "ses_example": {
      "permissions": [{ "id": "per_…" }],
      "forms": [],
      "pages": [{ "id": "call_…", "sessionID": "ses_example", "title": "Approve" }]
    }
  },
  "context": {
    "ses_de3c75b7dffe9WnT83CKpTqBzx": { "state": "measured", "tokens": 171853 }
  },
  "serverTime": 1795771119054
}
```

The installed build had no pending items during the check; the shape above is what the server sends
when input is waiting.

## `GET /api/quota/opencode-go`

```json
{
  "providerId": "opencode-go",
  "providerName": "OpenCode Go",
  "ok": true,
  "configured": true,
  "usage": {
    "windows": {
      "5h": {
        "usedPercent": 43.038684333333336,
        "remainingPercent": 56.961315666666664,
        "windowSeconds": null,
        "resetAfterSeconds": 8960,
        "resetAt": 1795780085000,
        "resetAtFormatted": "12:48 PM"
      },
      "weekly": { "usedPercent": 40.4207917, "remainingPercent": 59.5792083, "resetAt": 1795996800000 },
      "monthly": { "usedPercent": 65.79305613333334, "remainingPercent": 34.20694386666666, "resetAt": 1796823011000 },
      "credits_balance": { "usedPercent": null, "valueLabel": "$0.00" }
    }
  },
  "fetchedAt": 1795771124434,
  "accountLabel": "Default"
}
```

Important detail: the window timestamp field is **`resetAt`**, not `resetsAt`. The first
implementation used the OpenCode plugin's field name; the live smoke test caught it and the parser
now accepts `resetAt` (and keeps `resetsAt` as an internal name).

## `GET /api/quota/providers`

```json
{ "providers": ["github-copilot", "github-copilot-addon", "opencode-go", "opencode"] }
```

## Other provider shapes

`github-copilot` exposes a `premium_interactions` window, and `opencode` exposes `daily`, `weekly`
and `monthly` with `usedPercent: null` entries plus a `value` object. The plugin's window setting is
fixed to 5h / weekly / monthly, so a selected window that a provider does not expose is shown as
`No data` by design.

## `GET /api/quota/bogus`

```json
{ "providerId": "bogus", "providerName": "bogus", "ok": false, "configured": false, "usage": null, "error": "Unsupported provider" }
```

HTTP status is still `200`; the plugin treats `ok: false` / `configured: false` as unavailable.

## 2026-11-30: record-level activity and lineage beyond the slot page

A read-only poll between 12:29 and 12:39 UTC on OpenChamber 2.8.1 fetched
`/api/session?limit=300&order=desc`, `/api/session/active` and `/api/sessions/status` once per
second. The first sample had **174** session records, **1** running entry in the active map, and
**23** entries in the status map. The lead session `OpenChamber Stream Deck plugin` owned **10**
non-archived descendants, **5 of them outside the 60 most-recently-updated records**; the lead
`Phase 3 features` owned 10 descendants with 7 outside. So the old `limit=60` page could not resolve
the full lineage, and the status map covered only about an eighth of the sessions.

The record below was running in the same sample. Its own `time.busy` is present and `time.idle` is
absent; it was also in both server maps:

```json
{
  "id": "ses_dd392a860ffeDAH4R30e55YkB9",
  "parentID": "ses_de3c75b7dffe9WnT83CKpTqBzx",
  "title": "Fix DONE while subagent runs",
  "outcome": null,
  "time": { "created": 1796041693087, "updated": 1796041857703, "busy": 1796041693181 }
}
```

Across the poll every record with `time.busy > time.idle` was also present in both maps, so the exact
DONE-while-child-running frame was not replayed. The structural gap was still demonstrated by the
page and map coverage above; it is the case the fix covers. The final smoke run showed the parent
`running` with `1/9 running`, and a second lead with `2/6 running`, while the session count exposed
to keys stayed at 60.

`GET /api/session` also paginates with `cursor.next`. A short page (fewer records than `limit`) is
the last page even when `cursor.next` is still present, so the plugin stops on either condition.

## `GET /api/experimental/job?status=running`

A `sleep 120` command started from session `ses_dd392a860ffeDAH4R30e55YkB9` produced:

```json
{
  "data": [
    {
      "kind": "shell",
      "id": "sh_22c7f39080014GyXSrezuImUj7",
      "sessionID": "ses_dd392a860ffeDAH4R30e55YkB9",
      "status": "running",
      "title": "sleep 120",
      "time": { "started": 1796042864911 },
      "shellID": "sh_22c7f39080014GyXSrezuImUj7",
      "command": "sleep 120"
    }
  ]
}
```

The owning session's own record was idle-and-viewed with `outcome: "succeeded"`, and neither
`/api/session/active` nor `/api/sessions/status` named it. With only this job entry, the session
resolved `RUNNING` with `runningCommands: 1` and subtitle `1 command`; its lead resolved `RUNNING`
with `subagents: { total: 9, active: 0, commands: 1 }` and subtitle `1 command · 9 agents`. After the
command was killed, the endpoint returned `{"data":[]}` and both resolved `DONE`.

OpenChamber's `session-activity.js` reads the same endpoint and drops `kind: "image"` jobs older than
31 minutes; the plugin mirrors that. Every other kind counts while `status` is `running`, including a
shell started before the latest turn — a deliberate difference from the 30-minute auto-review hint
window in `session-work/runtime.js`, because the deck should not say `DONE` while a command is still
alive. The `/api/shell` endpoint exposes the same shells per directory and would need one request per
directory, so the plugin uses the single global job request instead.


