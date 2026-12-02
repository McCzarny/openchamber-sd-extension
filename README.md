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

- **Session keys** — one key per session, with a status colour, the title, and a subtitle naming the
  project, agent, or pending prompts.
- **Subagents stay on the parent** — child sessions are folded into their parent key by default, which
  reports their activity instead of taking up extra slots.
- **Usage keys** — a provider quota window (5 hours, weekly, or monthly) with a bar, percentage, and
  reset time.
- **No setup for the common case** — keys claim sessions from their position on the deck; pin a key
  to a single session if you prefer.
- **Order that makes sense** — keys group by status priority: `WAITING`, `UNREAD`, and unread
  `FAILED` sessions come first, then `RUNNING`, then the rest, each group in your chosen order.
- **Press to open** — a press focuses the session in the OpenChamber app, or just refreshes the key.

| Status       | Meaning                                                        |
| ------------ | -------------------------------------------------------------- |
| `RUNNING`    | Busy, retrying, or has a running command/job (including a subagent). |
| `WAITING`    | A permission, form, or page needs your input.                  |
| `UNREAD`     | The session finished and has not been viewed yet.              |
| `FAILED`     | The last turn failed.                                          |
| `STOPPED`    | The last turn was interrupted.                                 |
| `DONE`       | The last turn succeeded and has been viewed.                   |
| `IDLE`       | No outcome recorded yet.                                       |
| `OFFLINE`    | The plugin cannot reach OpenChamber.                           |
| `NO SESSION` | The slot is empty or the pinned session is gone.               |

## Requirements

- Stream Deck 7.1 or newer.
- The OpenChamber desktop app with its local server running (verified against 2.8.1 on macOS).
- An unauthenticated loopback setup (no UI password, tunnel, or remote instance).
- Node.js 20+ to build from source.

## Install from source

```sh
npm install
npm run build
npx streamdeck link ai.openchamber.streamdeck.sdPlugin
```

Or copy `ai.openchamber.streamdeck.sdPlugin` into:

- macOS: `~/Library/Application Support/com.elgato.StreamDeck/Plugins/`
- Windows: `%appdata%\Elgato\StreamDeck\Plugins\`

## Using it

1. Drag a **Session** key from the **OpenChamber Sessions** category.
2. In the property inspector choose the source (live slot or pinned session), scope, slot source,
   ordering, whether priority groups come first, whether subagent sessions get their own keys, and
   what a press does (open in OpenChamber or refresh only).
3. Drag a **Usage** key and choose the provider (blank means `opencode-go`) and window.
4. Press any key to refresh immediately.

Leave **Base URL** blank to auto-discover the desktop app. Set it only to point at a specific
unauthenticated loopback instance, for example `http://127.0.0.1:57123`. No passwords or tokens are
stored.

## Development

```sh
npm run watch          # rebuild on change and restart the plugin
npm run typecheck
npm test
npm run validate
npm run smoke          # read-only live API check; requires OpenChamber
npm run pack           # writes dist/ai.openchamber.streamdeck.streamDeckPlugin
```

The plugin polls the local OpenChamber HTTP server (sessions every 2s, quota every 60s while a usage
key is visible). The API is internal and may change between OpenChamber versions; captured responses
are in [`docs/live-api-smoke.md`](docs/live-api-smoke.md).

## Limitations

- **Read-only.** Pending permissions, forms, and pages show as `WAITING` but cannot be answered from
  the deck.
- **No authentication.** A UI password, tunnel, or remote instance is not supported.
- **Fixed quota windows.** Providers exposing different window names show `No data`.
- **Polling, not push.** Status updates arrive on the poll interval, not instantly.
- **Stream Deck cannot add or remove keys at runtime.** Slots and pinning are the layout mechanism.
- **Opening a session marks it viewed**, so use **Refresh only** if you want to keep `UNREAD`.
- **Platform support.** macOS, Windows, and Linux openers exist; only macOS was exercised.

## License

MIT
