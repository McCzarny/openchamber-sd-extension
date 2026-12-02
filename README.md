# OpenChamber Sessions for Stream Deck

A Stream Deck plugin that shows your OpenChamber agent sessions and provider usage limits. Put one
key per session on your deck and watch them run; add a usage key to see how much of your OpenCode Go
allowance is left.

```
┌───────────────┐  ┌───────────────┐  ┌───────────────┐  ┌───────────────┐
│ ● RUNNING  🤖1│  │ ● WAITING     │  │ ● UNREAD      │  │ ● GO · 5H      │
│ Stream Deck   │  │ Refactor auth │  │ Battle UI     │  │          43%  │
│ plugin        │  │ middleware    │  │ icons         │  │ ████░░░░░     │
│ webapp · build│  │ webapp · 2 …  │  │ explore · e5f │  │ 57% left · 2h │
└───────────────┘  └───────────────┘  └───────────────┘  └───────────────┘
```

## What it shows

- **Session keys** — one key per OpenChamber session: a status colour, the session title, and a
  subtitle with the project folder, agent, or number of pending prompts. A session that spawned
  subagents leads with their live state instead of its agent name: `1/8 running` while a child works
  (`1 running` when there is only one child), `1 waiting` when only a child is blocked, or
  `1/8 running · 1 waiting` when both are true. With no live child it shows the total, for example
  `2 agents`. The folder follows only when it fits, so a long project name never hides the state.
  While subagents are active, a 2× vector robot and an `11px` bold active count also sit at the
  top-right of the key (for example a robot followed by `2`), leaving the subtitle unchanged. The
  robot is 16×18.4px and the count is right-aligned with a 2px gap, so the icon does not change size
  between one- and two-digit counts. The status label's tracking is tightened to `-0.13px` so
  `RUNNING` keeps at least 2px clear of the widest two-digit count (`88`).
  The badge is hidden when nothing is running and capped at `99`; placeholder, empty, and offline
  keys never show it.
- **Subagents stay on the parent** — OpenCode subagent sessions (`parentID`) and OpenChamber
  operator/workflow child sessions (`metadata.openchamber.parentID` with kind `operator-child` or
  `workflow-agent`) are hidden by default, so they do not take slots or appear as their own `UNREAD`
  keys. Their parent reads `RUNNING` while any child is running, retrying, or waiting, and the
  subtitle names the active count. A running shell command or background job counts too, even after
  its turn has ended: the key says `1 command`, `2 cmds`, or `1 job` (for non-shell jobs). A parent
  whose hidden child is waiting on input is moved to the front like any other waiting session, so
  the prompt cannot stall invisibly. Turn on **Show subagent sessions** on a key to restore the old
  one-key-per-child behaviour.
- **Usage keys** — a provider quota window (rolling five hours by default, or weekly/monthly), with
  a percentage bar, used/remaining percentage, and reset time.
- **No setup for the common case** — keys claim slots from their physical position on the deck, so
  a row of Session keys lines up with the first, second, third … session automatically. You can also
  pin a key to one session.
- **Your current conversation first** — slot order follows the latest user message: the session you
  wrote to most recently comes first. A session with no user message falls back to creation order.
  Lookups never block a render, and a running session's assistant output does not reorder keys.
  Choose **Stable (creation order)** or **Recent activity** for the older rules.
- **Needs input first** — on by default, sessions waiting for a permission, form, or answer are
  placed ahead of the rest, so the prompt is on the first keys. Answering it returns the session to
  its normal slot.
- **Press to open** — by default a press focuses that session in the OpenChamber desktop app using
  `openchamber://session/<id>`. Set the key to **Refresh only** if you do not want the deck to open
  the app.
- **Live state** — the plugin polls the local OpenChamber server every two seconds for sessions and
  pending input, and every minute for quota while a usage key is visible.

### Status values

| Status        | Meaning                                                              |
| ------------- | -------------------------------------------------------------------- |
| `RUNNING`     | The session (or one of its subagents) is busy, retrying, or has a running command/job. |
| `WAITING`     | A permission, form, or page is waiting on you (`pending` count > 0). |
| `UNREAD`      | The latest idle transition has not been viewed yet.                  |
| `FAILED`      | The last turn's outcome is `failed`.                                 |
| `STOPPED`     | The last turn's outcome is `interrupted`.                            |
| `DONE`        | The last turn succeeded and has been viewed.                         |
| `IDLE`        | No outcome recorded yet.                                             |
| `OFFLINE`     | The plugin cannot reach OpenChamber.                                 |
| `NO SESSION`  | The slot is empty or the pinned session is gone.                     |

Status precedence follows OpenChamber: pending input → running/retry → failed → unread →
interrupted → succeeded → idle. A session is running when its own record's `time.busy` is ahead of
`time.idle` (or `idle` is still absent), when it appears as running/busy/retrying in
`/api/session/active` or `/api/sessions/status`, or when it owns a running shell command or
background job. The record's own timestamps are authoritative: the two server maps are recent or
in-memory views, so a long-lived child can be missing from them. A command can outlive its turn, so
it is fetched separately from `/api/experimental/job?status=running`; that is what keeps a key
`RUNNING` while a command the user can still see is alive. A parent's own pending input and failed
outcome keep priority; when neither applies, live subagent activity or a running job makes an
otherwise idle or finished parent read `RUNNING`. The key's subtitle then says so explicitly, for
example `1/8 running`, `1 command`, or `1 command · 8 agents`, instead of only reporting the total. The
parent's own `time.idle` / `time.viewed` remain the only source of `UNREAD`; a subagent's unread
state never propagates. A child waiting on input is counted as active too, which keeps its parent
`RUNNING`; the child's pending prompt does not make the parent `WAITING`. With **Needs input first**
on, that parent is nevertheless ordered as needing input, so the hidden prompt reaches the front of
the deck.

## Requirements

- Stream Deck 7.1 or newer.
- The OpenChamber desktop app with its local server running. Verified against OpenChamber **2.8.1**
  on macOS.
- The default loopback setup needs no authentication. A UI password, tunnel, or remote instance is
  not supported yet (see [Limitations](#limitations)).
- Node.js 20+ to build from source.

## Install from source

```sh
npm install
npm run build          # generate icons and bundle bin/plugin.js
npx streamdeck link ai.openchamber.streamdeck.sdPlugin
```

Or copy `ai.openchamber.streamdeck.sdPlugin` into:

- macOS: `~/Library/Application Support/com.elgato.StreamDeck/Plugins/`
- Windows: `%appdata%\Elgato\StreamDeck\Plugins\`

For development:

```sh
npm run watch          # rebuild on change and restart the plugin
```

Build a distributable `.streamDeckPlugin`:

```sh
npm run pack           # writes dist/ai.openchamber.streamdeck.streamDeckPlugin
```

Run the checks:

```sh
npm run typecheck
npm test
npm run validate
npm run smoke          # read-only live API check; requires OpenChamber
npm run smoke:runtime  # loads the built plugin against a fake Stream Deck; requires OpenChamber
```

`npm run smoke` never sends a prompt, answers input, archives anything, or opens a deep link.
`npm run smoke:runtime` also never opens a deep link: it sends a refresh-only key press.

## Using it

1. Drag a **Session** key from the **OpenChamber Sessions** category.
2. In its property inspector choose:
   - **Source** — **Live slot** (default) or **Pinned session**.
   - **Scope** — **All sessions** or **Running / waiting only**.
   - **Slot source** — **By key position** (default) or **Manual number**. With position slots the
     top-left key is session 1 and each key to the right takes the next session; pinned keys do not
     consume a slot. Slots always count top-level sessions, so hidden subagents never shift them.
   - **Order** — **Last user message** (default), **Stable (creation order)**, or **Recent
     activity**. Last user message puts the session whose latest user message is newest first, with
     the session id as a tiebreak; a session without a user message, or whose lookup failed, falls
     back to `time.created`. Stable puts the newest session first and keeps every existing session in
     place while it runs, waits, or changes status; only creating a session shifts older ones down.
     Recent activity restores the oldest behaviour of floating the most recently updated session to
     the top. Pinned keys ignore the order.
   - **Needs input first** — on by default. Sessions with a `WAITING` status are moved ahead of the
     chosen order. Inside the waiting and non-waiting groups the selected order still applies, so
     waiting sessions do not shuffle among themselves on every activity tick. A parent whose hidden
     subagent is waiting is moved up too; its key still says `RUNNING`. Turn it off for the pure
     last-user-message, stable, or activity order.
   - **Show subagent sessions** — off by default. When off, child sessions are folded into their
     parent key and a pinned child shows `Subagent hidden`. Turn it on to give every subagent its
     own key again.
   - **On press** — **Open in OpenChamber** (default) or **Refresh only**.
3. Drag a **Usage** key. Choose the provider (blank means `opencode-go`) and the window:
   **Rolling 5 hours** (default), **This week**, or **This month**. The inspector lists the
   providers the local server reports.
4. Press any key to refresh immediately. A successful refresh or open shows OK; a failure shows an
   alert and logs the reason.

**Last user message** is the default order. OpenChamber moves a session's `time.updated` on every
activity tick, so sorting by it made running sessions trade places every couple of seconds. The
plugin instead reads `GET /api/session/:sessionID/message?type=user&limit=1&order=desc`, takes
`time.created` from the returned message, and sorts newest first with the session id as a tiebreak. A
session with no user message yet, or whose lookup failed, falls back to `time.created`; `time.updated`
is deliberately never the fallback. Newest-first creation order remains available as **Stable**.

Lookups never block a key. The plugin renders the list first with creation-time fallbacks, then
returns the same list with the message times and repaints. On connect it looks up every current
non-archived session once, with a concurrency limit of four and a four-second per-request timeout.
After that a session is refreshed when it is new, when its `time.updated` changed and its cache entry
is at least six seconds old, or immediately when it transitions from idle to active — the usual sign
of a just-sent message. An unchanged entry is not re-fetched, so assistant output does not cause a
lookup. Individual failures are ignored (that session keeps its creation-time fallback until the next
successful refresh), entries for disappeared sessions are pruned, and a failed entry is retried after
the throttle.

**Needs input first** is a final priority tier on top of any order. After subagent and scope
filtering, sessions that need input form the first group and everything else follows. A session
needs input when its own status is `WAITING`, or when one of its subagents has a pending permission,
form, or page. Each group keeps the chosen last-user-message, stable, or activity order and the id
tiebreak, so two waiting sessions keep their relative order and non-waiting sessions never shuffle
just because a waiting key was answered. A session moves to the front when it starts waiting and
returns to its normal slot when it is answered; slot N is always the Nth visible session, and pinned
keys ignore the setting. Turn it off to restore the pure selected order. A parent whose hidden child
is waiting is in the first group, but its key still shows `RUNNING` (with the active/waiting state,
such as `1/8 running` or `1 waiting`, in the subtitle), because the parent itself is not waiting.

### Connection settings

Leave **Base URL** blank to auto-discover the desktop app. The plugin reads
`OPENCHAMBER_DATA_DIR` (default `~/.config/openchamber`), then `settings.json` →
`desktopLocalPort`, then CLI instance files under `run/openchamber-<port>.json`, then the last base
URL that worked. It never scans the ephemeral port range.

Set a base URL only when you need to point at a specific **unauthenticated loopback** instance, for
example `http://127.0.0.1:57123`. The value is stored in Stream Deck's plugin global settings; no
passwords or tokens are stored.

## How it works

- `src/openchamber/discovery.ts` parses settings/instance files and builds candidate base URLs.
  Instance files are read only for `port`, `host`, and `startedAt`; `uiPassword` is ignored.
- `src/openchamber/connection.ts` probes `/health`, creates an `@opencode/client` client for the
  typed session/active/message calls, and uses plain `fetch` for OpenChamber-specific endpoints. It
  paginates `/api/session` through its cursor so the full non-archived lineage is available, keeps
  the first 60 records as the only addressable slots, and merges the paginated records with
  `/api/session/active` and `/api/sessions/status` into `SessionView`s. A single global
  `/api/experimental/job?status=running` request refreshes the command/job snapshot without blocking
  the session poll; keys repaint when it changes, and a failed fetch keeps the last good snapshot
  instead of clearing it (fail open). The latest-user-message cache stays non-blocking too.
- `src/openchamber/jobs.ts` parses that job list, counts shells separately from other job kinds, and
  applies OpenChamber's 31-minute lifetime to running image jobs. Shells and other kinds count while
  the endpoint reports them running, even when they started before the session's latest turn; unlike
  OpenChamber's 30-minute auto-review hint window, a command the user can still see keeps the key
  out of `DONE`. A deliberately left dev server therefore keeps its session `RUNNING` until it is
  stopped.
- `src/openchamber/lastUserMessage.ts` decides which sessions need a latest-user-message lookup,
  runs those requests with a small concurrency limit and a timeout, parses the response, and maps the
  cache into view fields. A failed lookup is reported, never thrown.
- `src/openchamber/status.ts` holds the pure status precedence, unread rule, pending aggregation,
  context-token parsing, subagent lineage/counts, record-level busy detection, running-command
  roll-up, ordering, and subtitle logic. `resolveParentID` mirrors OpenChamber's server helper: it prefers a top-level `parentID`,
  then falls back to `metadata.openchamber.parentID` only when `metadata.openchamber.kind` is
  `operator-child` or `workflow-agent`. Every non-archived descendant is counted on its top-level
  ancestor so nested grandchildren stay visible when intermediate keys are hidden, including
  descendants beyond the 60-record slot page supplied separately as lineage. `buildSessionViews`
  returns stable creation order (newest `time.created` first, id tiebreak, unusable timestamps last)
  and accepts cached last-user-message times; `orderSessions` applies the per-key
  `last-user-message`/`stable`/`activity` choice, plus the optional waiting-first partition, without
  touching the underlying records.
- `src/target.ts` filters hidden subagents out of slots and pins (unless **Show subagent sessions**
  is on), applies **Needs input first**, and selects the empty-key reason, including `Subagent
  hidden` for a pinned child.
- `src/openchamber/quota.ts` parses `/api/quota/:provider` and maps the `rolling` setting to the
  API's `5h` window. Missing windows become `No data`; `ok: false` / `configured: false` becomes
  unavailable.
- `src/openchamber/deeplink.ts` builds `openchamber://session/<id>` and selects the platform opener.
- `src/render.ts` draws every key as an SVG data URL; no image libraries or network assets.
- `src/actions/session.ts` and `src/actions/usage.ts` implement slot/pin behaviour, press handling,
  property-inspector updates, and OK/alert feedback.
- `ai.openchamber.streamdeck.sdPlugin/ui/*` contains the two property inspectors.

There is no `Service.ensure()`, no plugin-launched OpenCode server, and no direct connection to
OpenCode's bundled API. The deck talks to OpenChamber's local HTTP server.

## API mapping

| What the deck needs            | OpenChamber endpoint / mechanism                                    |
| ------------------------------ | ------------------------------------------------------------------- |
| Server and version             | `GET /health` (`status`, `openchamberVersion`, `runtime`)            |
| Session list (all projects)    | `GET /api/session?limit=200&order=desc` plus `cursor` pages; first 60 records are deck slots, the rest supply lineage |
| Latest user message            | `GET /api/session/:sessionID/message?type=user&limit=1&order=desc` → `{ data: [message] }` |
| Subagent sessions              | Top-level `parentID`, or `metadata.openchamber.parentID` for `kind: operator-child` / `workflow-agent`; ids also appear in status/active maps |
| Live/running sessions          | Each record's `time.busy > time.idle` (or `idle` absent), plus `GET /api/session/active` → `{ data: { id: { type } } }` |
| Running commands/jobs          | `GET /api/experimental/job?status=running` → `{ data: [{ kind, sessionID, time.started, ... }] }` |
| Busy/retry, pending, context   | `GET /api/sessions/status` → `sessions`, `pending`, `context`        |
| Provider list                  | `GET /api/quota/providers` → `{ providers: [...] }`                  |
| Provider quota                 | `GET /api/quota/:providerId` → `usage.windows["5h"｜weekly｜monthly]` |
| Open a session                 | `openchamber://session/<sessionID>`                                  |
| Discovery                      | `~/.config/openchamber/settings.json` and `run/*.json`              |

The local API is **internal and undocumented**. It is what OpenChamber's own clients use, and it can
change between OpenChamber versions. This plugin treats every response defensively: missing fields
are ignored, malformed quota windows are omitted, bad settings JSON is skipped, and unsupported
http statuses produce a readable connection error.

### Verified live detail

The installed 2.8.1 build names the quota reset timestamp **`resetAt`**. The first implementation
used `resetsAt` (the OpenCode plugin's field name); the live smoke test caught the mismatch. The
parser now accepts `resetAt` as the primary field and keeps `resetsAt` as an internal name. See
[`docs/live-api-smoke.md`](docs/live-api-smoke.md) for the captured responses.

A live check on 2026-11-27 also confirmed that `/api/session` records carry **`parentID`** for
subagent sessions, and that `/api/session/active` and `/api/sessions/status` can contain those child
ids. In the 60-session page the plugin requests, 58 sessions were non-archived, 11 had a `parentID`,
and 5 top-level parents reported children. All 11 children matched a parent in the same page; none
were active at that moment. The default key list dropped from 58 to 47 sessions, with every child
excluded and each parent carrying its `subagents` counts.

A live check on 2026-11-27 also confirmed that the latest user message is available at
`GET /api/session/:sessionID/message?type=user&limit=1&order=desc`, returning one message whose
`time.created` is the sort key. In `@opencode/client` 2.4.2 the call is
`client.message.list({ sessionID, type: "user", limit: 1, order: "desc" })` — the client groups this
route under `message`, not under `session.message` — so the plugin follows that live shape.

A later live check that day found two sessions visible on the deck that belong to the lead session`OpenChamber Stream Deck plugin` but have **`parentID: null`**. Their records use OpenChamber's
operator lineage instead:

```json
{
  "id": "ses_de37c0f9dffenHeS7zhJTqxekn",
  "title": "Prioritize sessions needing input",
  "parentID": null,
  "metadata": { "openchamber": { "kind": "operator-child", "parentID": "ses_de3c75b7dffe9WnT83CKpTqBzx" } }
}
```

The lead record itself has no `parentID` and carries `metadata.openchamber.lead`, so it stays
top-level. `resolveParentID` now reads both lineage forms with the same precedence as OpenChamber:
top-level `parentID` first, then a recognised metadata kind. Untyped metadata is ignored.

A live check on **2026-11-30** found the slot page was no longer a complete lineage view. The
installed app returned **174** session records, while the plugin's 60-record page showed 53
subagents. The lead session `OpenChamber Stream Deck plugin` owned **10** descendants, **5 of them
outside the 60-record page**; another lead, `Phase 3 features`, owned 10 with 7 outside. The
`/api/sessions/status` map held only **22–23** entries at the same time. All busy records sampled
that morning were still present in both maps, so the reported DONE state could not be replayed live;
what the data does show is that a busy child can sit outside both the slot page and the status map,
where the old code could not link it to its parent. The plugin now reads `time.busy`/`time.idle` from
each record and paginates the session list for lineage, so those descendants still roll up. A live
parent key with a running child rendered `RUNNING` with `1/9 running` (and a second lead with
`2/6 running`) after the change.

The same check isolated the command signal the user reported. A `sleep` command was started from a
session, and its `/api/experimental/job?status=running` entry carried `kind: "shell"`, `sessionID`
of the owner and `time.started`. With the owner's record settled to `outcome: "succeeded"` and its
busy/idle pair idle-and-viewed (the DONE baseline the user saw), the owner resolved `RUNNING` with
`runningCommands: 1` and subtitle `1 command`; its lead resolved `RUNNING` with
`subagents: { total: 9, active: 0, commands: 1 }` and subtitle `1 command · 9 agents`. After the
command was killed and the job list returned `{"data":[]}`, both resolved `DONE` again. The live
plugin smoke during the command printed `runningCommands: 1` on the lead and the same subtitle.

## Limitations

- **Read-only.** The deck shows pending permissions, forms, and pages as `WAITING`, but cannot
  approve/deny or answer them. Pages can never be answered from a key.
- **No UI-password or tunnel authentication.** Loopback without a UI password is supported. If the
  local server requires auth, keys show an authentication error; no secret is stored or printed.
- **Polling, not push.** Sessions refresh every 2s, running jobs every 2s (one global request), quota
  every 60s while a usage key is visible.
- **Ordering lookups add small requests.** The first poll asks once per session in the 60-record slot
  page, four at a time and with a four-second timeout; later polls only refresh sessions that are
  new, changed after the six-second throttle, or just became active. A failed lookup leaves that
  session in creation-time fallback until the next successful refresh. Until the first batch
  finishes, keys render in creation-time fallback order.
- **Fixed quota windows.** The key asks for 5h/weekly/monthly. A provider that exposes different
  window names (for example `premium_interactions`) shows `No data` for the selected window.
- **Stream Deck cannot add or remove keys at runtime.** Slots and pinning are the layout mechanism.
- **Archived sessions are hidden** from slots (`time.archived` is set). A pinned archived session
  shows as not found.
- **Subagent detection covers both lineage forms.** A session is a child when it has a top-level
  `parentID`, or when `metadata.openchamber.kind` is `operator-child` or `workflow-agent` and
  `metadata.openchamber.parentID` is set. Lineage is resolved across paginated `/api/session` pages,
  not only the 60-record slot page, so a busy or waiting descendant still rolls up when it is older
  than the visible page. A child whose parent is archived or beyond the pagination cap (10 pages of
  200 records) is treated as an orphan and hidden by default, so its activity is not counted
  anywhere. The counts include nested descendants, not only direct children. Turn on **Show
  subagent sessions** to see orphans and every level again.
- **A subagent's unread state is ignored** on the deck. The parent's own `idle`/`viewed` timestamps
  remain the only source of `UNREAD`.
- **Running commands keep a key `RUNNING`.** Any shell command or background job that
  `/api/experimental/job` reports as running counts, even if it started before the latest turn and
  even if the turn already succeeded. A dev server left running after a task therefore keeps its
  session `RUNNING` until it is stopped. This deliberately differs from OpenChamber's 30-minute
  auto-review hint window, which only waits on shells started during the current turn. Running image
  jobs expire after 31 minutes, matching OpenChamber's activity probe; other kinds count until the
  endpoint stops listing them. If the job endpoint fails or returns malformed JSON, the plugin keeps
  its last good snapshot rather than briefly showing `DONE`.
- **Opening a session marks it viewed** in OpenChamber, so the `UNREAD` state clears. Use
  **Refresh only** to avoid that.
- **Platform openers** are implemented for macOS (`open`), Windows (`cmd /c start`), and Linux
  (`xdg-open`), but only the macOS path was exercised during development.
- **Windows discovery** uses `~/.config/openchamber` like the documented desktop layout; a
  platform-specific AppData location is not probed.

## Ideas beyond the current scope

- **Subagent details.** Aggregation into the parent key is implemented; a Stream Deck+ dial or a
  detail key could list the individual children, their agents, and their pending input.
- **Approve, deny, and answer from the deck.** Use the pending permission/form IDs in
  `/api/sessions/status` plus the typed client's permission/form reply endpoints, with a Stream
  Deck+ dial or a confirm key. Pages stay display-only.
- **Dynamic provider windows.** Read the window keys a provider actually exposes and let the
  inspector choose one (for example Copilot's `premium_interactions` or OpenCode Zen's `daily`).
- **Live updates over SSE/WebSocket.** Replace 2s polling with OpenChamber's realtime events for
  instant `RUNNING`/`WAITING` transitions and fewer requests.
- **Context and cost gauges.** Show `context.tokens`, `tokens`, and `cost` per session, or a
  compact context-fullness bar next to the status.
- **Scheduled-task and project actions.** Add keys for OpenChamber scheduled tasks, project
  switching, or a session picker on Stream Deck+ dials.
- **Usage history.** Keep a small ring buffer and draw a sparkline of the selected window over the
  last few hours/days.
- **Multi-instance chooser.** When several CLI/headless instances are running, let the inspector
  pick one instead of taking the first healthy candidate.
- **Auth support.** Store a UI password in the OS keychain and send it as a session cookie or
  Authorization header for remote/tunneled instances.
- **Sticky key-to-session assignment.** Stable order keeps slots from jumping during activity, but
  creating a session still shifts older ones down. A per-key sticky choice (remember the session a
  key showed until it disappears, or an explicit “always slot 3”) would keep a key bound to one
  session across new sessions.
- **Deck pages that follow sessions.** Combine Stream Deck pages with a published session layout so
  a page always maps to the current top N sessions.

## License

MIT
