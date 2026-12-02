/**
 * Latest-user-message lookup for slot ordering.
 *
 * OpenChamber's session record only carries `time.created` and `time.updated`; the latter moves on
 * every activity tick, so it cannot say when the user last wrote. The latest user message time comes
 * from `GET /api/session/:id/message?type=user&limit=1&order=desc`, one small request per session.
 *
 * The connection never waits for these requests: it renders with creation-time fallbacks first, then
 * repaints when the cache is filled. This module holds the pure lookup-selection rules, so they can
 * be tested without HTTP, and a small concurrency/timeout runner around an injected lookup function.
 */

/** Per-session cache entry. The timestamp is absent when the session has no user message or the fetch failed. */
export type LastUserMessageCacheEntry = {
	/** Latest user message time in epoch milliseconds; absent for "no user message" and failures. */
	readonly at?: number;
	/** The session's `time.updated` when this entry was recorded. */
	readonly updated: number;
	/** When the lookup finished, used for the per-session throttle. */
	readonly fetchedAt: number;
	/** True when the request itself failed. Failed entries are retried after the throttle. */
	readonly failed: boolean;
};

/** The fields of a session the selection needs. `SessionView` satisfies this shape. */
export type LastUserMessageCandidate = {
	readonly id: string;
	readonly updated: number;
};

export type LastUserMessageSelection = {
	/** Clock override for tests. Defaults to `Date.now()`. */
	readonly now?: number;
	/** Minimum delay before an entry whose session updated time changed is fetched again. */
	readonly throttleMs?: number;
	/**
	 * Sessions that just transitioned from idle to active. They are refreshed immediately, bypassing
	 * the throttle, because the user most likely just sent the message that caused the transition.
	 */
	readonly activated?: ReadonlySet<string>;
};

/** Per-session re-lookup throttle. A new user message also changes `time.updated`, so this only limits churn. */
export const LAST_USER_MESSAGE_THROTTLE_MS = 6_000;
export const LAST_USER_MESSAGE_CONCURRENCY = 4;
export const LAST_USER_MESSAGE_TIMEOUT_MS = 4_000;

/**
 * Decides which sessions need a latest-user-message request on this poll.
 *
 * A session is selected when:
 * - it has no cache entry (new session, first poll after connect, or a pruned entry);
 * - it just transitioned from idle to active — fetched immediately, even inside the throttle window;
 * - its `updated` time changed since the cached lookup and the entry is at least `throttleMs` old;
 * - its last lookup failed and the throttle has elapsed, so a transient error corrects itself.
 *
 * A successful entry whose `updated` did not change is never fetched again: only a user send moves the
 * latest user message, and that always changes `updated`. The input order is preserved, which keeps
 * the runner deterministic and lets tests assert exact batches.
 */
export function selectLastUserMessageFetches(
	sessions: readonly LastUserMessageCandidate[],
	cache: ReadonlyMap<string, LastUserMessageCacheEntry>,
	options: LastUserMessageSelection = {},
): string[] {
	const now = options.now ?? Date.now();
	const throttleMs = options.throttleMs ?? LAST_USER_MESSAGE_THROTTLE_MS;
	const activated = options.activated;
	const selected: string[] = [];
	const seen = new Set<string>();

	for (const session of sessions) {
		if (seen.has(session.id)) {
			continue;
		}

		seen.add(session.id);
		const entry = cache.get(session.id);

		if (!entry || activated?.has(session.id)) {
			selected.push(session.id);
			continue;
		}

		const stale = now - entry.fetchedAt >= throttleMs;

		if (entry.failed ? stale : stale && entry.updated !== session.updated) {
			selected.push(session.id);
		}
	}

	return selected;
}

/** One lookup result. `ok: false` covers timeout, network, auth, and malformed responses. */
export type LastUserMessageLookupResult = {
	readonly at?: number;
	readonly ok: boolean;
};

export type LastUserMessageRunnerOptions = {
	readonly concurrency?: number;
	readonly timeoutMs?: number;
};

/**
 * Runs `lookup` for every id with a small concurrency limit and a per-request timeout. Every id gets
 * a result; a failed lookup is `{ ok: false }` and never rejects the whole batch. Callers fall back to
 * creation time for those sessions.
 */
export async function lookupLastUserMessages(
	ids: readonly string[],
	lookup: (sessionID: string) => Promise<number | undefined>,
	options: LastUserMessageRunnerOptions = {},
): Promise<Map<string, LastUserMessageLookupResult>> {
	const results = new Map<string, LastUserMessageLookupResult>();
	const queue = [...ids];
	const concurrency = Math.max(1, Math.min(options.concurrency ?? LAST_USER_MESSAGE_CONCURRENCY, queue.length || 1));
	const timeoutMs = options.timeoutMs ?? LAST_USER_MESSAGE_TIMEOUT_MS;

	const worker = async (): Promise<void> => {
		for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
			results.set(id, await runOne(id, lookup, timeoutMs));
		}
	};

	await Promise.all(Array.from({ length: concurrency }, () => worker()));

	return results;
}

async function runOne(
	id: string,
	lookup: (sessionID: string) => Promise<number | undefined>,
	timeoutMs: number,
): Promise<LastUserMessageLookupResult> {
	let timer: ReturnType<typeof setTimeout> | undefined;

	try {
		const timeout = new Promise<never>((_, reject) => {
			timer = setTimeout(() => reject(new Error("last user message lookup timed out")), timeoutMs);
			// Do not hold a test process or plugin shutdown open for an abandoned request.
			timer.unref?.();
		});
		const at = await Promise.race([lookup(id), timeout]);

		return { at, ok: true };
	} catch {
		return { ok: false };
	} finally {
		if (timer) {
			clearTimeout(timer);
		}
	}
}

/**
 * Reads the message time from a `session.message.list` response. Accepts the documented
 * `{ data: [...] }` envelope or a bare array, and takes the newest usable `time.created` in case the
 * server ignores `limit`. Anything malformed yields undefined (treated as "no user message").
 */
export function readLastUserMessageAt(payload: unknown): number | undefined {
	const messages = Array.isArray(payload)
		? payload
		: payload && typeof payload === "object" && Array.isArray((payload as { data?: unknown }).data)
			? (payload as { data: unknown[] }).data
			: undefined;

	if (!messages) {
		return undefined;
	}

	let newest: number | undefined;

	for (const message of messages) {
		const created = (message as { time?: { created?: unknown } } | undefined)?.time?.created;

		if (typeof created !== "number" || !Number.isFinite(created) || created <= 0) {
			continue;
		}

		newest = newest === undefined ? created : Math.max(newest, created);
	}

	return newest;
}

/** Maps the cache to the plain id → time map `buildSessionViews` and `withLastUserMessageTimes` take. */
export function lastUserMessageTimes(
	cache: ReadonlyMap<string, LastUserMessageCacheEntry>,
): Map<string, number | undefined> {
	return new Map([...cache.entries()].map(([id, entry]) => [id, entry.at]));
}
