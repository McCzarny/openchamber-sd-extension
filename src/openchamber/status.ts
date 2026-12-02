import type { SessionOrder } from "../settings.js";
import { EMPTY_JOB_COUNTS, type RunningJobCounts } from "./jobs.js";

/**
 * Lifecycle status shown for a session on the Stream Deck key.
 */
export type SessionStatus = "running" | "waiting" | "attention" | "error" | "interrupted" | "done" | "idle";

/** The subset of an OpenChamber/OpenCode session record the plugin relies on. */
export type SessionRecord = {
	readonly id: string;
	/** Set by OpenCode for subagent sessions; `null` when the API has no parent. */
	readonly parentID?: string | null;
	readonly title?: string;
	readonly agent?: string;
	readonly location?: { readonly directory?: string };
	readonly outcome?: string;
	readonly time?: {
		readonly created?: number;
		readonly updated?: number;
		/** Set when a turn starts; still ahead of `idle` while that turn is running. */
		readonly busy?: number;
		readonly idle?: number;
		readonly viewed?: number;
		readonly archived?: number;
	};
	readonly metadata?: unknown;
};

export type SessionActive = {
	readonly type?: string;
};

export type PendingBuckets = {
	readonly permissions?: readonly unknown[];
	readonly forms?: readonly unknown[];
	readonly pages?: readonly unknown[];
};

export type SessionsStatus = {
	readonly sessions?: Record<string, { readonly status?: string } | undefined>;
	readonly pending?: Record<string, PendingBuckets | undefined>;
	readonly context?: Record<string, { readonly state?: string; readonly tokens?: number } | undefined>;
	readonly serverTime?: number;
};

/** How many subagent sessions belong to a session, how many are live, and how many need input. */
export type SubagentSummary = {
	/** Non-archived descendants, including nested subagents. */
	readonly total: number;
	/** Descendants that are running a turn, retrying, or waiting on input. */
	readonly active: number;
	/**
	 * Descendants with pending input. The parent key still reports `RUNNING`, not `WAITING`, but
	 * the hidden prompt marks the parent as needing input for slot ordering.
	 */
	readonly waiting: number;
	/** Running shell commands owned by descendants; absent when zero. */
	readonly commands?: number;
	/** Other running jobs owned by descendants; absent when zero. */
	readonly jobs?: number;
};

/**
 * A flattened, render-ready view of a session. All optional API fields are resolved here so the
 * renderer and actions never have to guess.
 */
export type SessionView = {
	readonly id: string;
	/** Set when this record is a child session; resolved by {@link resolveParentID}. */
	readonly parentID?: string;
	readonly title: string;
	readonly directory: string;
	readonly folder: string;
	readonly agent?: string;
	readonly status: SessionStatus;
	readonly active: boolean;
	readonly pending: number;
	readonly pendingPermissions: number;
	readonly pendingForms: number;
	readonly pendingPages: number;
	readonly unread: boolean;
	readonly contextTokens?: number;
	/** Present on a session that has non-archived subagents. */
	readonly subagents?: SubagentSummary;
	/** Running shell commands owned by this session or any descendant; absent when zero. */
	readonly runningCommands?: number;
	/** Other running jobs owned by this session or any descendant; absent when zero. */
	readonly runningJobs?: number;
	/** Creation time in epoch milliseconds; 0 when the API did not supply a usable value. */
	readonly created: number;
	readonly updated: number;
	/**
	 * Creation time of the session's latest user message, in epoch milliseconds. Absent until the
	 * lookup resolves, when the session has no user message yet, or when the lookup failed; ordering
	 * then falls back to {@link created}.
	 */
	readonly lastUserMessageAt?: number;
};

export type BuildSessionInput = {
	/** Sessions that may occupy a key slot, in the order the API returned them. */
	readonly sessions: readonly SessionRecord[];
	/**
	 * Every non-archived session fetched for lineage, including descendants that are not in
	 * {@link sessions}. A busy or waiting descendant outside the slot page still rolls up into its
	 * exposed ancestor. Defaults to {@link sessions} when omitted.
	 */
	readonly lineage?: readonly SessionRecord[];
	readonly active?: Record<string, SessionActive | undefined>;
	readonly status?: SessionsStatus;
	/**
	 * Running shell/background jobs counted per owning session id, from the connection's cached job
	 * snapshot. A job keeps its session, and every ancestor, out of `DONE`.
	 */
	readonly runningJobs?: ReadonlyMap<string, RunningJobCounts>;
	/** Latest user message times keyed by session id, from the connection's lookup cache. */
	readonly lastUserMessages?: ReadonlyMap<string, number | undefined>;
};

/** Metadata kinds OpenChamber uses to attach a child session without a top-level `parentID`. */
const LINEAGE_KINDS = new Set(["operator-child", "workflow-agent"]);

/**
 * Resolves the parent of a session the way OpenChamber's own server helper does.
 *
 * A top-level `parentID` always wins, including when metadata names a different parent. Otherwise
 * OpenChamber's operator and workflow children carry their lineage in
 * `metadata.openchamber.parentID` with `metadata.openchamber.kind` set to `operator-child` or
 * `workflow-agent`. Any other metadata shape (including an arbitrary `parentID` under a different
 * kind) is ignored, so a plain session is never mistaken for a child. The lead record has no
 * `parentID` and no lineage kind, so it stays top-level.
 */
export function resolveParentID(record: Pick<SessionRecord, "parentID" | "metadata">): string | undefined {
	const explicit = typeof record.parentID === "string" ? record.parentID.trim() : "";

	if (explicit) {
		return explicit;
	}

	const openchamber = openchamberMetadata(record.metadata);
	const kind = typeof openchamber?.kind === "string" ? openchamber.kind : undefined;

	if (!kind || !LINEAGE_KINDS.has(kind)) {
		return undefined;
	}

	const parentID = typeof openchamber?.parentID === "string" ? openchamber.parentID.trim() : "";

	return parentID || undefined;
}

function openchamberMetadata(metadata: unknown): Record<string, unknown> | undefined {
	if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) {
		return undefined;
	}

	const openchamber = (metadata as { openchamber?: unknown }).openchamber;

	if (!openchamber || typeof openchamber !== "object" || Array.isArray(openchamber)) {
		return undefined;
	}

	return openchamber as Record<string, unknown>;
}

/**
 * Turns the API responses into the sorted list a deck key can address by slot.
 *
 * Every session in `sessions` is returned, including subagents, so the per-key "Show subagent
 * sessions" setting can filter them later without rebuilding the list. Slots always index this same
 * sorted list, so hiding subagents only removes entries; it never reorders the remaining sessions.
 *
 * `lineage` may carry a superset of those records (the full paginated list). Descendants found only
 * there still roll their activity and counts up into an exposed ancestor, but they never become
 * addressable slots themselves. This is what keeps a parent `RUNNING` when its child is older than
 * the slot page but still working.
 *
 * The list is in stable creation order by default: newest `time.created` first, then by id. Activity
 * updates (`time.updated`, status, pending input, unread, context, subagent counts) never change a
 * session's place. A key that asks for another order re-sorts with {@link orderSessions} after its
 * subagent and scope filters: `last-user-message` is the plugin default, and `activity` and
 * `stable` remain available. Every order can additionally group sessions by status priority with
 * that function's `groupByPriority` option.
 */
export function buildSessionViews({
	sessions,
	lineage,
	active,
	status,
	runningJobs,
	lastUserMessages,
}: BuildSessionInput): SessionView[] {
	const allRecords = mergeRecords(sessions, lineage);
	const jobCounts = runningJobs ?? new Map<string, RunningJobCounts>();
	const activeIDs = new Set<string>();

	// The session record itself is the most reliable running flag: OpenCode sets `time.busy` when a
	// turn starts and leaves it ahead of `time.idle` until the turn ends. `/api/session/active` and
	// `/api/sessions/status` are recent/in-memory views that can lag or drop a long-lived session.
	for (const session of allRecords) {
		if (isBusyTime(session.time)) {
			activeIDs.add(session.id);
		}
	}

	for (const [id, entry] of Object.entries(active ?? {})) {
		if (entry?.type === "running") {
			activeIDs.add(id);
		}
	}

	for (const [id, entry] of Object.entries(status?.sessions ?? {})) {
		if (entry?.status === "busy" || entry?.status === "retry") {
			activeIDs.add(id);
		}
	}

	const visible = sessions.filter((session) => session.time?.archived === undefined);
	const allVisible = allRecords.filter((session) => session.time?.archived === undefined);
	const byID = new Map(allVisible.map((session) => [session.id, session]));
	const childrenByParent = new Map<string, string[]>();

	for (const session of allVisible) {
		const parentID = resolveParentID(session);

		if (!parentID || !byID.has(parentID)) {
			continue;
		}

		const children = childrenByParent.get(parentID) ?? [];
		children.push(session.id);
		childrenByParent.set(parentID, children);
	}

	const views = visible.map((session) =>
		toView(
			session,
			activeIDs.has(session.id),
			status,
			summarizeSubagents(session.id, childrenByParent, activeIDs, status, jobCounts),
			messageTime(lastUserMessages?.get(session.id)),
			jobCounts.get(session.id) ?? EMPTY_JOB_COUNTS,
		),
	);

	return orderSessions(views, "stable");
}

/** Every record once, exposed records winning over their lineage copy; insertion order is kept. */
function mergeRecords(
	sessions: readonly SessionRecord[],
	lineage: readonly SessionRecord[] | undefined,
): SessionRecord[] {
	if (!lineage || lineage.length === 0) {
		return [...sessions];
	}

	const byID = new Map<string, SessionRecord>();

	for (const session of lineage) {
		byID.set(session.id, session);
	}

	for (const session of sessions) {
		byID.set(session.id, session);
	}

	return [...byID.values()];
}

/**
 * Whether a session record says a turn is still running. `time.busy` is written when a turn starts;
 * it stays ahead of `time.idle` while the turn runs, and `idle` may be absent for a first turn.
 * A zero or non-finite value is treated as missing, matching the other timestamp helpers here.
 */
export function isBusyTime(time: SessionRecord["time"]): boolean {
	const busy = time?.busy;

	if (!isFiniteNumber(busy) || busy <= 0) {
		return false;
	}

	const idle = time?.idle;

	return !isFiniteNumber(idle) || busy > idle;
}

/**
 * Returns the views with fresh latest-user-message times. The connection fills its cache after the
 * non-blocking lookup and repaints with this, so keys show created-order fallbacks first and then
 * settle into last-user-message order. Passed for every current session; a missing or invalid time
 * clears the field and therefore falls back to {@link SessionView.created}.
 */
export function withLastUserMessageTimes(
	sessions: readonly SessionView[],
	times: ReadonlyMap<string, number | undefined>,
): SessionView[] {
	return sessions.map((session) => {
		const lastUserMessageAt = messageTime(times.get(session.id));

		if (lastUserMessageAt === session.lastUserMessageAt) {
			return session;
		}

		return { ...session, lastUserMessageAt };
	});
}

/**
 * Orders already-built views for slot addressing. `stable` keeps creation order; `activity` restores
 * the previous most-recently-updated-first order; `last-user-message` puts the session whose latest
 * user message is newest first, falling back to `created` for a session with no user message. All
 * use the session id as a deterministic tiebreak, so equal timestamps never swap places between
 * polls. Any unknown value (including a malformed persisted setting) falls back to stable order, and
 * the comparators only see finite timestamps, so they cannot produce NaN.
 *
 * `updated` is deliberately not a last-user-message fallback: OpenChamber bumps it on every activity
 * tick, including assistant output, so it would make the list jump during a turn.
 *
 * With `groupByPriority`, the sorted list is split into three status tiers and the tiers are
 * returned highest first: `WAITING` and `UNREAD`, then `RUNNING`, then everything else (see
 * {@link statusPriority}). The split happens after sorting, so each tier keeps the chosen order and
 * its id tiebreak: only a session changing status tier moves a key.
 */
export function orderSessions(
	sessions: readonly SessionView[],
	order: SessionOrder = "stable",
	groupByPriority = false,
): SessionView[] {
	const sorted = [...sessions].sort(comparatorFor(order));

	if (!groupByPriority) {
		return sorted;
	}

	const tiers: SessionView[][] = [[], [], []];

	for (const session of sorted) {
		tiers[statusPriority(session) - 1]!.push(session);
	}

	return [...tiers[0]!, ...tiers[1]!, ...tiers[2]!];
}

/**
 * The key order tier of a session. Sessions that need the user come first, then live work, then
 * everything else. A parent whose hidden child is waiting counts as needing the user even though its
 * key still renders `RUNNING`: the prompt would otherwise stall off the deck. An unread `FAILED`
 * session also belongs in the first tier, since its failure has not been seen yet.
 */
export function statusPriority(session: SessionView): 1 | 2 | 3 {
	if (needsInput(session) || session.status === "attention" || (session.status === "error" && session.unread)) {
		return 1;
	}

	if (session.status === "running") {
		return 2;
	}

	return 3;
}

/**
 * Whether a session needs the user. A parent whose hidden child is blocked counts too: the user does
 * not watch subagents, so otherwise the prompt could stall invisibly. The parent's own status
 * precedence is untouched — it keeps `RUNNING` and the subtitle's agent count.
 */
export function needsInput(session: SessionView): boolean {
	return session.status === "waiting" || (session.subagents?.waiting ?? 0) > 0;
}

function comparatorFor(order: SessionOrder): (left: SessionView, right: SessionView) => number {
	switch (order) {
		case "activity":
			return byActivity;
		case "last-user-message":
			return byLastUserMessage;
		default:
			return byCreation;
	}
}

function byCreation(left: SessionView, right: SessionView): number {
	return right.created - left.created || compareIDs(left.id, right.id);
}

function byActivity(left: SessionView, right: SessionView): number {
	return right.updated - left.updated || compareIDs(left.id, right.id);
}

/**
 * Newest user message first. A session that has not been messaged yet, or whose lookup failed, has
 * no message time and falls back to creation time, so it keeps a predictable place among sessions
 * that do. The id breaks equal times, as in every other order.
 */
function byLastUserMessage(left: SessionView, right: SessionView): number {
	return (
		(right.lastUserMessageAt ?? right.created) - (left.lastUserMessageAt ?? left.created) ||
		compareIDs(left.id, right.id)
	);
}

function compareIDs(left: string, right: string): number {
	return left < right ? -1 : left > right ? 1 : 0;
}

/**
 * Counts every non-archived descendant reachable through the parent links, not only direct
 * children. Intermediate subagents are hidden on the deck by default, so a nested grandchild would
 * otherwise be invisible; rolling the whole lineage into the top-level ancestor keeps it visible.
 */
function summarizeSubagents(
	rootID: string,
	childrenByParent: Map<string, string[]>,
	activeIDs: Set<string>,
	status?: SessionsStatus,
	jobCounts?: ReadonlyMap<string, RunningJobCounts>,
): SubagentSummary | undefined {
	const seen = new Set<string>();
	const queue = [...(childrenByParent.get(rootID) ?? [])];
	let active = 0;
	let waiting = 0;
	let commands = 0;
	let jobs = 0;

	while (queue.length > 0) {
		const id = queue.pop()!;

		if (seen.has(id)) {
			continue;
		}

		seen.add(id);

		if (isActiveRecord(id, activeIDs, status)) {
			active += 1;
		}

		if (hasPendingInput(id, status)) {
			waiting += 1;
		}

		const counts = jobCounts?.get(id);

		if (counts) {
			commands += counts.commands;
			jobs += counts.jobs;
		}

		queue.push(...(childrenByParent.get(id) ?? []));
	}

	if (seen.size === 0) {
		return undefined;
	}

	return {
		total: seen.size,
		active,
		waiting,
		...(commands > 0 ? { commands } : {}),
		...(jobs > 0 ? { jobs } : {}),
	};
}

/** A subagent is active while it runs, retries, or waits for input; unread alone is not active. */
function isActiveRecord(id: string, activeIDs: Set<string>, status?: SessionsStatus): boolean {
	return activeIDs.has(id) || hasPendingInput(id, status);
}

function hasPendingInput(id: string, status?: SessionsStatus): boolean {
	const pending = status?.pending?.[id];

	return count(pending?.permissions) + count(pending?.forms) + count(pending?.pages) > 0;
}

function toView(
	session: SessionRecord,
	active: boolean,
	status?: SessionsStatus,
	subagents?: SubagentSummary,
	lastUserMessageAt?: number,
	ownJobs: RunningJobCounts = EMPTY_JOB_COUNTS,
): SessionView {
	const directory = session.location?.directory ?? "";
	const pending = status?.pending?.[session.id];
	const pendingPermissions = count(pending?.permissions);
	const pendingForms = count(pending?.forms);
	const pendingPages = count(pending?.pages);
	const pendingTotal = pendingPermissions + pendingForms + pendingPages;
	const unread = isUnread(session.time);
	const context = status?.context?.[session.id];
	const contextTokens =
		context?.state === "measured" && isFiniteNumber(context.tokens) && context.tokens > 0
			? Math.round(context.tokens)
			: undefined;
	const runningCommands = ownJobs.commands + (subagents?.commands ?? 0);
	const runningJobs = ownJobs.jobs + (subagents?.jobs ?? 0);

	return {
		id: session.id,
		parentID: resolveParentID(session),
		title: resolveTitle(session.title, directory, session.id),
		directory,
		folder: folderName(directory),
		agent: session.agent?.trim() ? session.agent.trim() : undefined,
		status: resolveStatus({
			active,
			pending: pendingTotal,
			subagentsActive: subagents?.active ?? 0,
			commands: runningCommands,
			jobs: runningJobs,
			outcome: session.outcome,
			time: session.time,
		}),
		active,
		pending: pendingTotal,
		pendingPermissions,
		pendingForms,
		pendingPages,
		unread,
		contextTokens,
		subagents,
		...(runningCommands > 0 ? { runningCommands } : {}),
		...(runningJobs > 0 ? { runningJobs } : {}),
		created: creationTime(session.time?.created),
		updated: finiteOrZero(session.time?.updated),
		lastUserMessageAt,
	};
}

export type StatusInput = {
	readonly active: boolean;
	readonly pending: number;
	/** Live descendants belonging to this session; makes an otherwise idle parent read RUNNING. */
	readonly subagentsActive?: number;
	/** Running shell commands owned by this session or its descendants. */
	readonly commands?: number;
	/** Other running background jobs owned by this session or its descendants. */
	readonly jobs?: number;
	readonly outcome?: string;
	readonly time?: SessionRecord["time"];
};

/**
 * Status precedence: pending input, then the session's own activity, then its failed outcome, then
 * live subagent activity or running commands/jobs, then unread, then the remaining outcome states.
 * The parent's own pending input and failed outcome stay visible even while a child is active.
 *
 * A waiting child does not make the parent `WAITING`; it counts as live subagent activity and keeps
 * the parent `RUNNING` here. A running shell command does the same, including one owned by a
 * descendant, so an idle parent whose child still runs a command is never `DONE`. Slot ordering
 * separately treats a waiting parent as needing input through {@link needsInput}, so the prompt
 * still reaches the front of the deck.
 */
export function resolveStatus({
	active,
	pending,
	subagentsActive = 0,
	commands = 0,
	jobs = 0,
	outcome,
	time,
}: StatusInput): SessionStatus {
	if (pending > 0) {
		return "waiting";
	}

	if (active) {
		return "running";
	}

	if (outcome === "failed") {
		return "error";
	}

	if (subagentsActive > 0 || commands > 0 || jobs > 0) {
		return "running";
	}

	if (isUnread(time)) {
		return "attention";
	}

	if (outcome === "interrupted") {
		return "interrupted";
	}

	if (outcome === "succeeded") {
		return "done";
	}

	return "idle";
}

/** A finished session whose latest idle transition has not been viewed yet. */
export function isUnread(time: SessionRecord["time"]): boolean {
	const idle = time?.idle;
	const viewed = time?.viewed;

	if (idle === undefined || !isFiniteNumber(idle)) {
		return false;
	}

	return viewed === undefined || !isFiniteNumber(viewed) || idle > viewed;
}

export function resolveTitle(title: string | undefined, directory: string, id: string): string {
	const trimmed = title?.trim();

	if (trimmed) {
		return trimmed;
	}

	return folderName(directory) || shortId(id);
}

/**
 * The subtitle is drawn at 11px in a single 144px key line; the renderer truncates past 24
 * characters. A subtitle built by {@link sessionSubtitle} stays within this budget, so the
 * active/waiting signal and its trailing word are never cut off.
 */
const SUBTITLE_MAX_CHARS = 24;

/**
 * A compact subagent indicator. While children are live it names the activity instead of only the
 * count: `1/8 running`, or `1 running` when there is just one child. With no live child it reports a
 * waiting prompt (`1 waiting`) or the idle total (`3 agents`).
 */
export function subagentLabel(subagents: SubagentSummary | undefined): string | undefined {
	if (!subagents || subagents.total <= 0) {
		return undefined;
	}

	if (subagents.active > 0) {
		return runningLabel(subagents.active, subagents.total);
	}

	if (subagents.waiting > 0) {
		return `${subagents.waiting} waiting`;
	}

	return agentCountLabel(subagents.total);
}

/**
 * The subtitle keeps the most useful context. Without subagents or running jobs it is the project
 * folder, then the waiting count or agent. A running command/job is named first (`1 command`,
 * `2 cmds`, `1 job`) because it explains why an otherwise idle key is `RUNNING`. With subagents,
 * the live state follows: `1/8 running`, `1 waiting`, or `3 agents`. Counts share the line when
 * both fit; otherwise the total and then the folder are dropped. The result always fits the
 * renderer's 24-character line.
 */
export function sessionSubtitle(
	directory: string,
	agent: string | undefined,
	pending: number,
	id: string,
	subagents?: SubagentSummary,
	runningJobs?: RunningJobCounts,
): string {
	const folder = folderName(directory);
	const parts = stateParts(subagents, pending, runningJobs ?? EMPTY_JOB_COUNTS);

	if (parts.length > 0) {
		if (folder && fits([...parts, folder])) {
			parts.push(folder);
		}

		return parts.join(" · ");
	}

	if (folder) {
		parts.push(folder);
	}

	if (pending > 0) {
		parts.push(`${pending} waiting`);
	} else if (agent?.trim()) {
		parts.push(agent.trim());
	}

	if (parts.length === 0) {
		parts.push(shortId(id));
	}

	return parts.join(" · ");
}

/**
 * Builds the leading state portion of the subtitle, putting running commands/jobs ahead of the
 * subagent counts. With no background work this is exactly {@link subagentParts}, so existing
 * labels are unchanged. When everything cannot fit, the command/job signal is kept with the most
 * actionable subagent state, and the idle agent total is what gets dropped.
 */
function stateParts(
	subagents: SubagentSummary | undefined,
	pending: number,
	jobs: RunningJobCounts,
): string[] {
	const agentParts = subagentParts(subagents, pending);
	const fullJobs = jobParts(jobs, false);

	if (fullJobs.length === 0) {
		return agentParts;
	}

	const full = [...fullJobs, ...agentParts];

	if (fits(full)) {
		return full;
	}

	const shortJobs = jobParts(jobs, true);
	const compact = [...shortJobs, ...agentParts];

	if (fits(compact)) {
		return compact;
	}

	const waiting = pending + (subagents?.waiting ?? 0);
	const active = subagents?.active ?? 0;
	const candidates = [
		[...shortJobs, ...(active > 0 ? [`${active} running`] : []), ...(waiting > 0 ? [`${waiting} waiting`] : [])],
		[...shortJobs, ...(waiting > 0 ? [`${waiting} waiting`] : [])],
		[...shortJobs, ...(active > 0 ? [`${active} running`] : [])],
		shortJobs,
		agentParts,
	];

	for (const candidate of candidates) {
		if (fits(candidate)) {
			return candidate;
		}
	}

	return [];
}

/**
 * Builds the subagent portion of the subtitle. A waiting child and the parent's own prompt both
 * need the user, so they are summed into one waiting count instead of repeating the word.
 */
function subagentParts(subagents: SubagentSummary | undefined, pending: number): string[] {
	if (!subagents || subagents.total <= 0) {
		return [];
	}

	if (subagents.active > 0) {
		const withTotal = runningLabel(subagents.active, subagents.total);
		const waiting = pending + subagents.waiting;

		if (waiting > 0) {
			const combined = [withTotal, `${waiting} waiting`];

			if (fits(combined)) {
				return combined;
			}

			// The total made the line too long. The active count alone is still explicit, and the
			// waiting prompt is more important than the total, so drop the total before the waiting.
			const compact = [`${subagents.active} running`, `${waiting} waiting`];

			if (fits(compact)) {
				return compact;
			}
		}

		return [withTotal];
	}

	if (subagents.waiting > 0) {
		return [`${pending + subagents.waiting} waiting`];
	}

	const total = agentCountLabel(subagents.total);

	if (pending <= 0) {
		return [total];
	}

	const withWaiting = [total, `${pending} waiting`];

	// A parent's own prompt is more useful than the idle agent total when both cannot fit.
	return fits(withWaiting) ? withWaiting : [`${pending} waiting`];
}

function runningLabel(active: number, total: number): string {
	return total > 1 ? `${active}/${total} running` : `${active} running`;
}

/** Running commands first, then other background jobs. `compact` fits the combined label budget. */
function jobParts(jobs: RunningJobCounts, compact: boolean): string[] {
	const parts: string[] = [];

	if (jobs.commands > 0) {
		parts.push(compact ? commandShortLabel(jobs.commands) : commandLabel(jobs.commands));
	}

	if (jobs.jobs > 0) {
		parts.push(jobLabel(jobs.jobs));
	}

	return parts;
}

function commandLabel(count: number): string {
	return count === 1 ? "1 command" : `${count} commands`;
}

function commandShortLabel(count: number): string {
	return count === 1 ? "1 cmd" : `${count} cmds`;
}

function jobLabel(count: number): string {
	return count === 1 ? "1 job" : `${count} jobs`;
}

function agentCountLabel(total: number): string {
	return total === 1 ? "1 agent" : `${total} agents`;
}

function fits(parts: readonly string[]): boolean {
	return parts.join(" · ").length <= SUBTITLE_MAX_CHARS;
}

export function folderName(directory: string): string {
	return directory.split(/[\\/]/).filter(Boolean).pop() ?? "";
}

export function shortId(id: string): string {
	return id.replace(/^ses_/, "").slice(0, 8);
}

function count(items: readonly unknown[] | undefined): number {
	return Array.isArray(items) ? items.length : 0;
}

/**
 * A creation timestamp the ordering can always compare. A missing, zero, negative, or non-finite
 * `time.created` becomes 0, which sorts the session after every session with a real timestamp and
 * breaks the tie by id. That keeps such records at a fixed place instead of letting a later
 * `time.updated` move them; a NaN never reaches the comparator.
 */
function creationTime(value: unknown): number {
	return isFiniteNumber(value) && value > 0 ? value : 0;
}

/** A user message time the ordering can compare, or undefined when it must fall back to creation. */
function messageTime(value: unknown): number | undefined {
	return isFiniteNumber(value) && value > 0 ? value : undefined;
}

function finiteOrZero(value: unknown): number {
	return isFiniteNumber(value) ? value : 0;
}

function isFiniteNumber(value: unknown): value is number {
	return typeof value === "number" && Number.isFinite(value);
}
