import test from "node:test";
import assert from "node:assert/strict";
import {
	LAST_USER_MESSAGE_THROTTLE_MS,
	lastUserMessageTimes,
	lookupLastUserMessages,
	readLastUserMessageAt,
	selectLastUserMessageFetches,
	type LastUserMessageCacheEntry,
} from "../src/openchamber/lastUserMessage.js";
import { orderSessions } from "../src/openchamber/status.js";
import { buildSessionViews, withLastUserMessageTimes } from "../src/openchamber/status.js";
import type { SessionRecord } from "../src/openchamber/status.js";

const NOW = 1_700_000_000_000;

function session(overrides: Partial<SessionRecord> & { id: string }): SessionRecord {
	return {
		location: { directory: "/Users/me/repositories/demo" },
		title: "Demo session",
		time: { created: NOW - 60_000, updated: NOW },
		...overrides,
	};
}

function entry(overrides: Partial<LastUserMessageCacheEntry> = {}): LastUserMessageCacheEntry {
	return { at: NOW - 10_000, updated: NOW, fetchedAt: NOW, failed: false, ...overrides };
}

test("last user message order puts the newest user message first and ignores creation time", () => {
	const views = buildSessionViews({
		sessions: [
			session({ id: "ses_a", time: { created: 100, updated: 100 } }),
			session({ id: "ses_b", time: { created: 200, updated: 200 } }),
			session({ id: "ses_c", time: { created: 300, updated: 300 } }),
		],
		lastUserMessages: new Map([
			["ses_a", 500],
			["ses_b", 900],
			["ses_c", 700],
		]),
	});

	assert.deepEqual(
		orderSessions(views, "last-user-message").map((view) => view.id),
		["ses_b", "ses_c", "ses_a"],
	);
});

test("a session with no user message falls back to created, not updated", () => {
	const views = buildSessionViews({
		sessions: [
			// Oldest creation but by far the newest activity: updated must not lift it.
			session({ id: "ses_old", time: { created: 100, updated: 9_999 } }),
			session({ id: "ses_middle", time: { created: 300, updated: 300 } }),
			session({ id: "ses_new", time: { created: 500, updated: 500 } }),
		],
		lastUserMessages: new Map([["ses_new", 600]]),
	});

	assert.deepEqual(
		orderSessions(views, "last-user-message").map((view) => view.id),
		["ses_new", "ses_middle", "ses_old"],
	);
});

test("equal last user message times break ties by id, then fall back to created time", () => {
	const views = buildSessionViews({
		sessions: [
			session({ id: "ses_c", time: { created: 100, updated: 100 } }),
			session({ id: "ses_b", time: { created: 200, updated: 200 } }),
			session({ id: "ses_a", time: { created: 300, updated: 300 } }),
			session({ id: "ses_d", time: { created: 400, updated: 400 } }),
		],
		lastUserMessages: new Map([
			["ses_a", 800],
			["ses_b", 800],
			["ses_c", 800],
		]),
	});

	assert.deepEqual(
		orderSessions(views, "last-user-message").map((view) => view.id),
		["ses_a", "ses_b", "ses_c", "ses_d"],
	);
});

test("stable and activity orders still ignore last user message times", () => {
	const views = buildSessionViews({
		sessions: [
			session({ id: "ses_a", time: { created: 100, updated: 900 } }),
			session({ id: "ses_b", time: { created: 300, updated: 500 } }),
			session({ id: "ses_c", time: { created: 200, updated: 700 } }),
		],
		lastUserMessages: new Map([
			["ses_a", 100],
			["ses_b", 300],
			["ses_c", 200],
		]),
	});

	assert.deepEqual(
		orderSessions(views, "stable").map((view) => view.id),
		["ses_b", "ses_c", "ses_a"],
	);
	assert.deepEqual(
		orderSessions(views, "activity").map((view) => view.id),
		["ses_a", "ses_c", "ses_b"],
	);
});

test("Needs input first stays above last user message order and keeps it inside each tier", () => {
	const views = buildSessionViews({
		sessions: [
			session({ id: "ses_newest", time: { created: 300, updated: 300 } }),
			session({ id: "ses_middle", time: { created: 200, updated: 200 } }),
			session({ id: "ses_oldest", time: { created: 100, updated: 100 } }),
		],
		status: { pending: { ses_oldest: { permissions: [{ id: "p1" }] }, ses_middle: { forms: [{ id: "f1" }] } } },
		lastUserMessages: new Map([
			["ses_newest", 900],
			["ses_middle", 800],
			["ses_oldest", 700],
		]),
	});

	assert.deepEqual(
		orderSessions(views, "last-user-message", false).map((view) => view.id),
		["ses_newest", "ses_middle", "ses_oldest"],
	);
	// The two waiting sessions lead in last-user-message order, not creation order.
	assert.deepEqual(
		orderSessions(views, "last-user-message", true).map((view) => view.id),
		["ses_middle", "ses_oldest", "ses_newest"],
	);
});

test("selection fetches new sessions and changed sessions only once the throttle elapses", () => {
	const sessions = [
		{ id: "ses_new", updated: NOW },
		{ id: "ses_changed_fresh", updated: NOW + 5 },
		{ id: "ses_changed_stale", updated: NOW + 5 },
		{ id: "ses_unchanged", updated: NOW },
	];
	const cache = new Map<string, LastUserMessageCacheEntry>([
		["ses_changed_fresh", entry({ updated: NOW, fetchedAt: NOW - 1_000 })],
		["ses_changed_stale", entry({ updated: NOW, fetchedAt: NOW - LAST_USER_MESSAGE_THROTTLE_MS })],
		["ses_unchanged", entry({ updated: NOW, fetchedAt: NOW - 60_000 })],
	]);

	assert.deepEqual(
		selectLastUserMessageFetches(sessions, cache, { now: NOW }),
		["ses_new", "ses_changed_stale"],
	);
});

test("an idle to active transition bypasses the throttle immediately", () => {
	const sessions = [
		{ id: "ses_sent", updated: NOW },
		{ id: "ses_quiet", updated: NOW },
	];
	const cache = new Map<string, LastUserMessageCacheEntry>([
		["ses_sent", entry({ updated: NOW, fetchedAt: NOW })],
		["ses_quiet", entry({ updated: NOW, fetchedAt: NOW })],
	]);

	assert.deepEqual(
		selectLastUserMessageFetches(sessions, cache, { now: NOW, activated: new Set(["ses_sent"]) }),
		["ses_sent"],
	);
});

test("a failed lookup is retried after the throttle and never selected for a duplicate", () => {
	const sessions = [
		{ id: "ses_failed_fresh", updated: NOW },
		{ id: "ses_failed_stale", updated: NOW },
		{ id: "ses_failed_stale", updated: NOW },
	];
	const cache = new Map<string, LastUserMessageCacheEntry>([
		["ses_failed_fresh", entry({ at: undefined, failed: true, fetchedAt: NOW - 1_000 })],
		["ses_failed_stale", entry({ at: undefined, failed: true, fetchedAt: NOW - LAST_USER_MESSAGE_THROTTLE_MS })],
	]);

	assert.deepEqual(selectLastUserMessageFetches(sessions, cache, { now: NOW }), ["ses_failed_stale"]);
});

test("readLastUserMessageAt accepts the response envelope, a bare array, and picks the newest", () => {
	assert.equal(readLastUserMessageAt({ data: [{ time: { created: 123 } }] }), 123);
	assert.equal(readLastUserMessageAt([{ time: { created: 100 } }, { time: { created: 200 } }]), 200);
	assert.equal(readLastUserMessageAt({ data: [] }), undefined);
	assert.equal(readLastUserMessageAt({ data: [{ time: { created: Number.NaN } }] }), undefined);
	assert.equal(readLastUserMessageAt({ data: [{ time: { created: 0 } }] }), undefined);
	assert.equal(readLastUserMessageAt({ data: [{}] }), undefined);
	assert.equal(readLastUserMessageAt(undefined), undefined);
	assert.equal(readLastUserMessageAt("nope"), undefined);
});

test("lookupLastUserMessages limits concurrency and isolates per-session failures", async () => {
	let active = 0;
	let peak = 0;
	const now = Date.now();
	const results = await lookupLastUserMessages(
		["ses_a", "ses_b", "ses_c", "ses_d", "ses_e"],
		async (id) => {
			active += 1;
			peak = Math.max(peak, active);
			await new Promise((resolve) => setTimeout(resolve, 5));
			active -= 1;

			if (id === "ses_b") {
				throw new Error("boom");
			}

			if (id === "ses_c") {
				return undefined;
			}

			return now;
		},
		{ concurrency: 2, timeoutMs: 1_000 },
	);

	assert.equal(peak, 2);
	assert.deepEqual(results.get("ses_b"), { ok: false });
	assert.deepEqual(results.get("ses_c"), { at: undefined, ok: true });
	assert.deepEqual(results.get("ses_a"), { at: now, ok: true });
	assert.equal(results.size, 5);
});

test("a timed out lookup reports failure instead of rejecting the batch", async () => {
	const results = await lookupLastUserMessages(
		["ses_slow", "ses_fast"],
		async (id) => {
			if (id === "ses_slow") {
				await new Promise((resolve) => setTimeout(resolve, 500));
			}

			return 123;
		},
		{ concurrency: 2, timeoutMs: 10 },
	);

	assert.deepEqual(results.get("ses_slow"), { ok: false });
	assert.deepEqual(results.get("ses_fast"), { at: 123, ok: true });
});

test("a failed or missing lookup keeps the created-time fallback in the rendered order", () => {
	const cache = new Map<string, LastUserMessageCacheEntry>([
		["ses_failed", { at: undefined, updated: NOW, fetchedAt: NOW, failed: true }],
		["ses_missing", { at: undefined, updated: NOW, fetchedAt: NOW, failed: false }],
		["ses_messaged", { at: NOW + 100, updated: NOW, fetchedAt: NOW, failed: false }],
	]);
	const views = buildSessionViews({
		sessions: [
			session({ id: "ses_failed", time: { created: 300, updated: NOW } }),
			session({ id: "ses_missing", time: { created: 200, updated: NOW } }),
			session({ id: "ses_messaged", time: { created: 100, updated: NOW } }),
		],
		lastUserMessages: lastUserMessageTimes(cache),
	});

	assert.equal(views.find((view) => view.id === "ses_messaged")?.lastUserMessageAt, NOW + 100);
	assert.equal(views.find((view) => view.id === "ses_failed")?.lastUserMessageAt, undefined);
	assert.equal(views.find((view) => view.id === "ses_missing")?.lastUserMessageAt, undefined);
	assert.deepEqual(
		orderSessions(views, "last-user-message").map((view) => view.id),
		["ses_messaged", "ses_failed", "ses_missing"],
	);
});

test("withLastUserMessageTimes repaints cached times without rebuilding the views", () => {
	const views = buildSessionViews({
		sessions: [
			session({ id: "ses_older", time: { created: 100, updated: 100 } }),
			session({ id: "ses_newer", time: { created: 200, updated: 200 } }),
		],
	});

	assert.equal(views.every((view) => view.lastUserMessageAt === undefined), true);
	const repainted = withLastUserMessageTimes(views, new Map([["ses_older", 900]]));

	assert.equal(repainted.find((view) => view.id === "ses_older")?.lastUserMessageAt, 900);
	assert.equal(repainted.find((view) => view.id === "ses_newer")?.lastUserMessageAt, undefined);
	assert.deepEqual(
		orderSessions(repainted, "last-user-message").map((view) => view.id),
		["ses_older", "ses_newer"],
	);
});
