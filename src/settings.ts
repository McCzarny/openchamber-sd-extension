/**
 * Which sessions a slot-mode key is allowed to show.
 */
export type SessionScope = "active" | "all";

/**
 * How a slot-mode key picks its index.
 *
 * - `position` — derived from the key's place on the deck, so several Session keys line up with
 *   the first, second, third … session without any per-key configuration.
 * - `number` — an explicit slot index configured in the property inspector.
 */
export type SlotMode = "position" | "number";

/**
 * What pressing a session key does.
 *
 * - `open` — focus the session in the OpenChamber desktop app.
 * - `refresh` — only refresh the key; never open OpenChamber.
 */
export type SessionPressAction = "open" | "refresh";

/**
 * How a slot-mode key orders sessions.
 *
 * - `last-user-message` — newest latest user message first. A session with no user message yet falls
 *   back to its creation time; the session id breaks ties. This is the default, so a key follows the
 *   conversation you are actively working on.
 * - `stable` — newest created first, with older sessions shifting down when a session is created.
 *   Activity never moves a session, so slots do not jump while work is running.
 * - `activity` — most recently updated first. This is the previous behaviour; sessions change
 *   places whenever their `time.updated` changes.
 *
 * Pinned keys ignore the order because they address one session directly.
 */
export type SessionOrder = "last-user-message" | "stable" | "activity";

/**
 * Settings for the `session` key action.
 */
export type SessionSettings = {
	/** Whether the key follows a live slot, or a pinned session. */
	mode?: "auto" | "pinned";
	/** How the slot index is chosen when in `auto` mode. */
	slotMode?: SlotMode;
	/** One-based session number when `slotMode` is `number` (1 = the first session). */
	slot?: number;
	/** Session identifier when in `pinned` mode. */
	sessionID?: string;
	/** Which sessions are considered when in `auto` mode. */
	scope?: SessionScope;
	/** Whether subagent sessions appear as their own keys. Off by default; counted on the parent. */
	showSubagents?: boolean;
	/** How slot-mode sessions are ordered. Last user message by default; pinned keys ignore it. */
	order?: SessionOrder;
	/**
	 * Whether sessions are grouped by status priority ahead of the chosen order. On by default.
	 *
	 * `WAITING`, `UNREAD`, and unread `FAILED` come first, then `RUNNING`, then the remaining
	 * statuses. Each tier keeps the selected last-user-message/stable/activity order, so only a status
	 * change moves a key. A session whose subagent is waiting counts as needing input (the parent key
	 * itself keeps its `RUNNING` indicator). Pinned keys ignore it.
	 */
	groupByPriority?: boolean;
	/** What a key press does. */
	pressAction?: SessionPressAction;
};

export const DEFAULTS = {
	mode: "auto" as const,
	slotMode: "position" as SlotMode,
	slot: 1,
	scope: "all" as SessionScope,
	showSubagents: false,
	order: "last-user-message" as SessionOrder,
	groupByPriority: true,
	pressAction: "open" as SessionPressAction,
};

/**
 * Which usage window a usage key displays.
 *
 * - `rolling` — the provider's rolling five-hour window (`5h` in the quota API).
 * - `weekly` — the current week.
 * - `monthly` — the current month.
 */
export type UsageWindow = "rolling" | "weekly" | "monthly";

/**
 * Settings for the `usage` key action.
 */
export type UsageSettings = {
	/** Provider id from `/api/quota/providers`, e.g. `opencode-go`. */
	provider?: string;
	/** Which limit window to show. */
	window?: UsageWindow;
};

export const USAGE_DEFAULTS = {
	provider: "opencode-go",
	window: "rolling" as UsageWindow,
};

/**
 * Plugin-wide settings, shared by every action and edited from any property inspector.
 */
export type GlobalSettings = {
	/** Optional explicit base URL, e.g. `http://127.0.0.1:57123`. Blank means auto-discover. */
	baseUrl?: string;
};
