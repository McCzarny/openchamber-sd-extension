import test from "node:test";
import assert from "node:assert/strict";
import {
	buildSessionViews,
	folderName,
	isBusyTime,
	isUnread,
	needsInput,
	orderSessions,
	resolveParentID,
	resolveStatus,
	resolveTitle,
	sessionSubtitle,
	shortId,
	subagentLabel,
	type SessionRecord,
} from "../src/openchamber/status.js";
import type { SessionOrder } from "../src/settings.js";
import type { RunningJobCounts } from "../src/openchamber/jobs.js";

const NOW = 1_700_000_000_000;

function session(overrides: Partial<SessionRecord> & { id: string }): SessionRecord {
	return {
		location: { directory: "/Users/me/repositories/demo" },
		title: "Demo session",
		agent: "build",
		time: { created: NOW - 60_000, updated: NOW, idle: NOW - 1_000, viewed: NOW },
		...overrides,
	};
}

test("resolveStatus follows OpenChamber's precedence", () => {
	assert.equal(resolveStatus({ active: true, pending: 2 }), "waiting");
	assert.equal(resolveStatus({ active: true, pending: 0 }), "running");
	assert.equal(resolveStatus({ active: false, pending: 0, outcome: "failed" }), "error");
	assert.equal(
		resolveStatus({ active: false, pending: 0, outcome: "failed", time: { idle: 10, viewed: 5 } }),
		"error",
	);
	assert.equal(
		resolveStatus({ active: false, pending: 0, outcome: "succeeded", time: { idle: 10, viewed: 5 } }),
		"attention",
	);
	assert.equal(resolveStatus({ active: false, pending: 0, outcome: "interrupted", time: { idle: 5, viewed: 10 } }), "interrupted");
	assert.equal(resolveStatus({ active: false, pending: 0, outcome: "succeeded", time: { idle: 5, viewed: 10 } }), "done");
	assert.equal(resolveStatus({ active: false, pending: 0 }), "idle");
});

test("isUnread handles missing fields and compares idle to viewed", () => {
	assert.equal(isUnread({ idle: 10, viewed: 5 }), true);
	assert.equal(isUnread({ idle: 10 }), true);
	assert.equal(isUnread({ idle: 5, viewed: 10 }), false);
	assert.equal(isUnread({ viewed: 10 }), false);
	assert.equal(isUnread(undefined), false);
	assert.equal(isUnread({ idle: Number.NaN, viewed: 0 }), false);
});

test("buildSessionViews merges active maps, retry states, pending buckets and context", () => {
	const sessions: SessionRecord[] = [
		session({ id: "ses_a", title: "A", time: { created: NOW - 5, updated: NOW - 5 } }),
		session({ id: "ses_b", title: "B", time: { created: NOW - 4, updated: NOW - 4 } }),
		session({ id: "ses_c", title: "C", time: { created: NOW - 3, updated: NOW - 3 } }),
		session({ id: "ses_d", title: "D", time: { created: NOW - 2, updated: NOW - 2 } }),
		session({ id: "ses_e", title: "E", outcome: "succeeded", time: { created: NOW - 1, updated: NOW - 1 } }),
	];

	const views = buildSessionViews({
		sessions,
		active: { ses_a: { type: "running" } },
		status: {
			sessions: {
				ses_b: { status: "retry" },
				ses_c: { status: "busy" },
				ses_d: { status: "idle" },
			},
			pending: {
				ses_c: { pages: [{ id: "page-1", sessionID: "ses_c", title: "Approve" }] },
				ses_d: { permissions: [{ id: "p1" }], forms: [{ id: "f1" }, { id: "f2" }] },
			},
			context: {
				ses_a: { state: "measured", tokens: 12_345.6 },
				ses_b: { state: "compacted" },
			},
		},
	});

	assert.deepEqual(
		views.map((view) => [view.id, view.status, view.active, view.pending]),
		[
			["ses_e", "done", false, 0],
			["ses_d", "waiting", false, 3],
			["ses_c", "waiting", true, 1],
			["ses_b", "running", true, 0],
			["ses_a", "running", true, 0],
		],
	);

	assert.equal(views.find((view) => view.id === "ses_c")?.pendingPages, 1);
	assert.equal(views.find((view) => view.id === "ses_d")?.pendingPermissions, 1);
	assert.equal(views.find((view) => view.id === "ses_d")?.pendingForms, 2);
	assert.equal(views.find((view) => view.id === "ses_a")?.contextTokens, 12_346);
	assert.equal(views.find((view) => view.id === "ses_b")?.contextTokens, undefined);
});

test("buildSessionViews filters archived sessions and sorts by creation, newest first", () => {
	const views = buildSessionViews({
		sessions: [
			session({ id: "ses_old", title: "Old", time: { created: 10, updated: 1 } }),
			session({ id: "ses_archived", title: "Archived", time: { created: 100, updated: 100, archived: 101 } }),
			session({ id: "ses_new", title: "New", time: { created: 50, updated: 50 } }),
			{ id: "ses_missing", title: undefined, location: undefined, time: undefined },
		],
	});

	assert.deepEqual(
		views.map((view) => view.id),
		["ses_new", "ses_old", "ses_missing"],
	);
	assert.equal(views.find((view) => view.id === "ses_missing")?.title, "missing");
	assert.equal(views.find((view) => view.id === "ses_missing")?.directory, "");
});

test("newest created comes first and equal timestamps fall back to the id", () => {
	const views = buildSessionViews({
		sessions: [
			session({ id: "ses_b", time: { created: 100, updated: 900 } }),
			session({ id: "ses_c", time: { created: 300, updated: 10 } }),
			session({ id: "ses_a", time: { created: 100, updated: 50 } }),
		],
	});

	assert.deepEqual(
		views.map((view) => view.id),
		["ses_c", "ses_a", "ses_b"],
	);
});

test("stable order ignores updated, status, pending, unread, context and subagent changes", () => {
	const quiet = buildSessionViews({
		sessions: [
			session({ id: "ses_older", time: { created: NOW - 3_000, updated: NOW - 3_000 } }),
			session({ id: "ses_middle", time: { created: NOW - 2_000, updated: NOW - 2_000 } }),
			session({ id: "ses_newest", time: { created: NOW - 1_000, updated: NOW - 1_000 } }),
		],
	});

	const busy = buildSessionViews({
		sessions: [
			// Same ids and creation times; only activity fields moved.
			session({ id: "ses_older", time: { created: NOW - 3_000, updated: NOW + 900, idle: NOW + 900, viewed: NOW } }),
			session({ id: "ses_middle", time: { created: NOW - 2_000, updated: NOW + 800, idle: NOW + 800 } }),
			session({ id: "ses_newest", time: { created: NOW - 1_000, updated: NOW + 700 } }),
			session({ id: "ses_child", parentID: "ses_middle", time: { created: NOW - 500, updated: NOW + 600 } }),
		],
		active: { ses_older: { type: "running" }, ses_child: { type: "running" } },
		status: {
			sessions: { ses_newest: { status: "busy" } },
			pending: { ses_older: { permissions: [{ id: "p1" }] } },
			context: { ses_middle: { state: "measured", tokens: 9_000 } },
		},
	});

	const quietIDs = quiet.map((view) => view.id);

	assert.deepEqual(quietIDs, ["ses_newest", "ses_middle", "ses_older"]);
	assert.deepEqual(
		busy.filter((view) => view.parentID === undefined).map((view) => view.id),
		quietIDs,
	);
	assert.deepEqual(busy.find((view) => view.id === "ses_middle")?.subagents, { total: 1, active: 1, waiting: 0 });
});

test("an unusable created timestamp sorts last, deterministically, without NaN", () => {
	const views = buildSessionViews({
		sessions: [
			session({ id: "ses_zero", time: { created: 0, updated: NOW } }),
			session({ id: "ses_nan", time: { created: Number.NaN, updated: Number.NaN } }),
			session({ id: "ses_missing", time: { updated: NOW } }),
			session({ id: "ses_infinite", time: { created: Number.POSITIVE_INFINITY, updated: Number.POSITIVE_INFINITY } }),
			session({ id: "ses_real", time: { created: 10, updated: 1 } }),
		],
	});

	assert.deepEqual(
		views.map((view) => view.id),
		["ses_real", "ses_infinite", "ses_missing", "ses_nan", "ses_zero"],
	);

	for (const view of views) {
		assert.equal(Number.isFinite(view.created), true);
		assert.equal(Number.isFinite(view.updated), true);
	}
});

test("activity order restores most recently updated first with a deterministic tiebreak", () => {
	const views = buildSessionViews({
		sessions: [
			session({ id: "ses_a", time: { created: 300, updated: 10 } }),
			session({ id: "ses_b", time: { created: 200, updated: 30 } }),
			session({ id: "ses_c", time: { created: 100, updated: 30 } }),
		],
	});

	assert.deepEqual(
		views.map((view) => view.id),
		["ses_a", "ses_b", "ses_c"],
	);
	assert.deepEqual(
		orderSessions(views, "activity").map((view) => view.id),
		["ses_b", "ses_c", "ses_a"],
	);
	assert.deepEqual(
		orderSessions(views, "stable").map((view) => view.id),
		["ses_a", "ses_b", "ses_c"],
	);
	assert.deepEqual(
		orderSessions(views, "unknown" as SessionOrder).map((view) => view.id),
		["ses_a", "ses_b", "ses_c"],
	);
});

test("priority groups put WAITING and UNREAD first, then RUNNING, keeping the chosen order inside each group", () => {
	const views = buildSessionViews({
		sessions: [
			session({ id: "ses_b", time: { created: 100, updated: 30 } }),
			session({ id: "ses_a", time: { created: 100, updated: 40 } }),
			session({ id: "ses_c", time: { created: 100, updated: 20 } }),
		],
		status: { pending: { ses_b: { permissions: [{ id: "p1" }] }, ses_c: { forms: [{ id: "f1" }] } } },
	});

	// Equal creation times: stable order is the id order a, b, c. Both b and c are waiting.
	assert.deepEqual(
		orderSessions(views, "stable", false).map((view) => view.id),
		["ses_a", "ses_b", "ses_c"],
	);
	assert.deepEqual(
		orderSessions(views, "stable", true).map((view) => view.id),
		["ses_b", "ses_c", "ses_a"],
	);
	// Activity order is a (40), b (30), c (20); the waiting pair b, c keeps that order.
	assert.deepEqual(
		orderSessions(views, "activity", true).map((view) => view.id),
		["ses_b", "ses_c", "ses_a"],
	);
});

test("priority groups sort WAITING/UNREAD, then RUNNING, then the rest, keeping the chosen order", () => {
	const views = buildSessionViews({
		sessions: [
			session({ id: "ses_idle", time: { created: 100, updated: 60 } }),
			session({ id: "ses_running", time: { created: 100, updated: 50, busy: 70 } }),
			session({ id: "ses_unread", time: { created: 100, updated: 40, idle: 45, viewed: 10 } }),
			session({ id: "ses_waiting", time: { created: 100, updated: 30 } }),
		],
		status: { pending: { ses_waiting: { forms: [{ id: "f1" }] } } },
	});

	// Pure activity order is idle, running, unread, waiting.
	assert.deepEqual(
		orderSessions(views, "activity", false).map((view) => view.id),
		["ses_idle", "ses_running", "ses_unread", "ses_waiting"],
	);
	// The tiers lead: unread and waiting (in activity order), then running, then idle.
	assert.deepEqual(
		orderSessions(views, "activity", true).map((view) => view.id),
		["ses_unread", "ses_waiting", "ses_running", "ses_idle"],
	);
});

test("an unread FAILED joins the WAITING/UNREAD tier, while a viewed FAILED stays in the last tier", () => {
	const views = buildSessionViews({
		sessions: [
			session({
				id: "ses_done",
				outcome: "succeeded",
				time: { created: 100, updated: 50, idle: 40, viewed: 40 },
			}),
			session({
				id: "ses_failed_unread",
				outcome: "failed",
				time: { created: 100, updated: 40, idle: 45, viewed: 10 },
			}),
			session({
				id: "ses_failed_viewed",
				outcome: "failed",
				time: { created: 100, updated: 30, idle: 35, viewed: 40 },
			}),
			session({ id: "ses_running", time: { created: 100, updated: 20, busy: 70 } }),
		],
	});

	assert.deepEqual(
		views.map((view) => [view.id, view.status, view.unread]),
		[
			["ses_done", "done", false],
			["ses_failed_unread", "error", true],
			["ses_failed_viewed", "error", false],
			["ses_running", "running", false],
		],
	);
	assert.deepEqual(
		orderSessions(views, "activity", true).map((view) => view.id),
		["ses_failed_unread", "ses_running", "ses_done", "ses_failed_viewed"],
	);
});

test("needsInput covers a waiting status and a parent with a waiting child", () => {
	const views = buildSessionViews({
		sessions: [
			session({ id: "ses_parent", time: { created: 30, updated: 30 } }),
			session({ id: "ses_child", parentID: "ses_parent", time: { created: 20, updated: 20 } }),
			session({ id: "ses_running", time: { created: 10, updated: 10 } }),
		],
		active: { ses_running: { type: "running" } },
		status: { pending: { ses_child: { pages: [{ id: "page-1" }] } } },
	});

	const parent = views.find((view) => view.id === "ses_parent")!;
	const child = views.find((view) => view.id === "ses_child")!;
	const running = views.find((view) => view.id === "ses_running")!;

	assert.equal(parent.status, "running");
	assert.deepEqual(parent.subagents, { total: 1, active: 1, waiting: 1 });
	assert.equal(needsInput(parent), true);
	assert.equal(needsInput(child), true);
	assert.equal(needsInput(running), false);
});

test("resolveTitle prefers the title, then the folder, then a short id", () => {
	assert.equal(resolveTitle("  Real title  ", "/a/demo", "ses_abc"), "Real title");
	assert.equal(resolveTitle(undefined, "/Users/me/repo/", "ses_abcdefgh123"), "repo");
	assert.equal(resolveTitle("", "", "ses_abcdefgh123"), "abcdefgh");
	assert.equal(folderName("C:\\Users\\me\\project"), "project");
	assert.equal(shortId("ses_de3c75b7dffe9WnT83CKpTqBzx"), "de3c75b7");
});

test("sessionSubtitle shows folder and agent, or the waiting count, and falls back to the id", () => {
	assert.equal(sessionSubtitle("/Users/me/repositories/demo", "build", 0, "ses_123456789"), "demo · build");
	assert.equal(sessionSubtitle("/Users/me/repositories/demo", "build", 2, "ses_123456789"), "demo · 2 waiting");
	assert.equal(sessionSubtitle("", undefined, 0, "ses_123456789"), "12345678");
	assert.equal(sessionSubtitle("/x/", "  ", 0, "ses_123456789"), "x");
});

test("sessionSubtitle names active subagents and keeps the total secondary", () => {
	const directory = "/Users/me/repositories/demo";

	assert.equal(sessionSubtitle(directory, "build", 0, "ses_123456789", { total: 2, active: 1, waiting: 0 }), "1/2 running · demo");
	assert.equal(sessionSubtitle(directory, "build", 0, "ses_123456789", { total: 8, active: 2, waiting: 0 }), "2/8 running · demo");
	assert.equal(sessionSubtitle(directory, "build", 0, "ses_123456789", { total: 1, active: 1, waiting: 0 }), "1 running · demo");
	assert.equal(sessionSubtitle(directory, "build", 0, "ses_123456789", { total: 2, active: 0, waiting: 0 }), "2 agents · demo");
	assert.equal(sessionSubtitle(directory, "build", 0, "ses_123456789", { total: 1, active: 0, waiting: 0 }), "1 agent · demo");
	assert.equal(sessionSubtitle(directory, "build", 0, "ses_123456789", { total: 1, active: 0, waiting: 1 }), "1 waiting · demo");
	assert.equal(sessionSubtitle("", undefined, 0, "ses_123456789", { total: 0, active: 0, waiting: 0 }), "12345678");
});

test("sessionSubtitle combines active and waiting subagents, dropping the total before waiting", () => {
	const directory = "/Users/me/repositories/demo";

	// 23 characters: `1/8 running · 1 waiting` still fits the 24-character key line.
	assert.equal(
		sessionSubtitle(directory, "build", 0, "ses_123456789", { total: 8, active: 1, waiting: 1 }),
		"1/8 running · 1 waiting",
	);
	// `12/59 running · 12 waiting` is too long, so the total is dropped for the compact form.
	assert.equal(
		sessionSubtitle(directory, "build", 0, "ses_123456789", { total: 59, active: 12, waiting: 12 }),
		"12 running · 12 waiting",
	);
	// Even the compact form no longer fits: the active count wins over the waiting count.
	assert.equal(
		sessionSubtitle("", undefined, 0, "ses_123456789", { total: 100, active: 100, waiting: 100 }),
		"100/100 running",
	);
});

test("sessionSubtitle sums a parent's own prompt with a waiting child and keeps the folder only when it fits", () => {
	const directory = "/Users/me/repositories/demo";

	assert.equal(
		sessionSubtitle(directory, "build", 1, "ses_123456789", { total: 2, active: 0, waiting: 1 }),
		"2 waiting · demo",
	);
	assert.equal(
		sessionSubtitle(directory, "build", 1, "ses_123456789", { total: 8, active: 1, waiting: 0 }),
		"1/8 running · 1 waiting",
	);
	assert.equal(
		sessionSubtitle(directory, "build", 1, "ses_123456789", { total: 2, active: 0, waiting: 0 }),
		"2 agents · 1 waiting",
	);
	// A long folder never displaces the active state.
	assert.equal(
		sessionSubtitle("/Users/me/repositories/this-folder-name-is-far-too-long", "build", 0, "ses_123456789", {
			total: 8,
			active: 1,
			waiting: 0,
		}),
		"1/8 running",
	);
});

test("subagentLabel uses singular and plural forms and names live activity", () => {
	assert.equal(subagentLabel(undefined), undefined);
	assert.equal(subagentLabel({ total: 0, active: 0, waiting: 0 }), undefined);
	assert.equal(subagentLabel({ total: 1, active: 1, waiting: 0 }), "1 running");
	assert.equal(subagentLabel({ total: 3, active: 2, waiting: 0 }), "2/3 running");
	assert.equal(subagentLabel({ total: 1, active: 0, waiting: 1 }), "1 waiting");
	assert.equal(subagentLabel({ total: 1, active: 0, waiting: 0 }), "1 agent");
	assert.equal(subagentLabel({ total: 3, active: 0, waiting: 0 }), "3 agents");
});

test("resolveStatus treats live subagents like parent activity, without affecting unread", () => {
	assert.equal(resolveStatus({ active: false, pending: 0, subagentsActive: 2, outcome: "succeeded" }), "running");
	assert.equal(resolveStatus({ active: false, pending: 1, subagentsActive: 2 }), "waiting");
	assert.equal(resolveStatus({ active: true, pending: 0, subagentsActive: 2 }), "running");
	assert.equal(resolveStatus({ active: false, pending: 0, subagentsActive: 2, outcome: "failed" }), "error");
	assert.equal(resolveStatus({ active: true, pending: 0, subagentsActive: 2, outcome: "failed" }), "running");
	assert.equal(
		resolveStatus({ active: false, pending: 0, subagentsActive: 2, time: { idle: 10, viewed: 5 } }),
		"running",
	);
	assert.equal(resolveStatus({ active: false, pending: 0, subagentsActive: 0, outcome: "failed" }), "error");
	assert.equal(
		resolveStatus({ active: false, pending: 0, subagentsActive: 0, time: { idle: 10, viewed: 5 } }),
		"attention",
	);
	assert.equal(
		resolveStatus({ active: false, pending: 0, subagentsActive: 0, outcome: "succeeded", time: { idle: 5, viewed: 10 } }),
		"done",
	);
});

test("buildSessionViews counts subagents on the parent and leaves child views addressable", () => {
	const views = buildSessionViews({
		sessions: [
			session({ id: "ses_parent", title: "Parent", time: { updated: NOW } }),
			session({ id: "ses_child_a", parentID: "ses_parent", agent: "explore", time: { updated: NOW - 1 } }),
			session({ id: "ses_child_b", parentID: "ses_parent", agent: "explore", time: { updated: NOW - 2 } }),
		],
		active: { ses_child_a: { type: "running" } },
	});

	const parent = views.find((view) => view.id === "ses_parent");
	const child = views.find((view) => view.id === "ses_child_a");

	assert.deepEqual(parent?.subagents, { total: 2, active: 1, waiting: 0 });
	assert.equal(parent?.status, "running");
	assert.equal(child?.parentID, "ses_parent");
	assert.equal(child?.subagents, undefined);
});

test("parent WAITING and ERROR take precedence over active subagents", () => {
	const views = buildSessionViews({
		sessions: [
			session({ id: "ses_waiting_parent", outcome: "failed", time: { updated: NOW } }),
			session({ id: "ses_failed_parent", outcome: "failed", time: { updated: NOW - 1 } }),
			session({ id: "ses_child_a", parentID: "ses_waiting_parent", time: { updated: NOW - 2 } }),
			session({ id: "ses_child_b", parentID: "ses_failed_parent", time: { updated: NOW - 3 } }),
		],
		active: { ses_child_a: { type: "running" }, ses_child_b: { type: "running" } },
		status: { pending: { ses_waiting_parent: { permissions: [{ id: "p1" }] } } },
	});

	assert.deepEqual(views.find((view) => view.id === "ses_waiting_parent")?.subagents, { total: 1, active: 1, waiting: 0 });
	assert.equal(views.find((view) => view.id === "ses_waiting_parent")?.status, "waiting");
	assert.deepEqual(views.find((view) => view.id === "ses_failed_parent")?.subagents, { total: 1, active: 1, waiting: 0 });
	assert.equal(views.find((view) => view.id === "ses_failed_parent")?.status, "error");
});

test("buildSessionViews counts busy, retry, and waiting children as active but not unread ones", () => {
	const views = buildSessionViews({
		sessions: [
			session({ id: "ses_parent", outcome: "succeeded", time: { updated: NOW, idle: 10, viewed: 10 } }),
			session({ id: "ses_busy", parentID: "ses_parent" }),
			session({ id: "ses_retry", parentID: "ses_parent" }),
			session({ id: "ses_waiting", parentID: "ses_parent" }),
			session({ id: "ses_unread", parentID: "ses_parent", time: { idle: 20, viewed: 10 } }),
		],
		status: {
			sessions: {
				ses_busy: { status: "busy" },
				ses_retry: { status: "retry" },
				ses_waiting: { status: "idle" },
			},
			pending: { ses_waiting: { forms: [{ id: "f1" }] } },
		},
	});

	const parent = views.find((view) => view.id === "ses_parent");

	assert.deepEqual(parent?.subagents, { total: 4, active: 3, waiting: 1 });
	assert.equal(parent?.status, "running");
	assert.equal(views.find((view) => view.id === "ses_unread")?.unread, true);
});

test("subagent unread does not make an idle parent unread", () => {
	const views = buildSessionViews({
		sessions: [
			session({ id: "ses_parent", time: { updated: NOW, idle: 10, viewed: 20 } }),
			session({ id: "ses_child", parentID: "ses_parent", time: { idle: 30, viewed: 10 } }),
		],
	});

	const parent = views.find((view) => view.id === "ses_parent");

	assert.equal(views.find((view) => view.id === "ses_child")?.unread, true);
	assert.equal(parent?.unread, false);
	assert.equal(parent?.subagents?.active, 0);
	assert.equal(parent?.status, "idle");
});

test("a parent's own unread still shows ATTENTION when its children are idle", () => {
	const views = buildSessionViews({
		sessions: [
			session({ id: "ses_parent", time: { updated: NOW, idle: 30, viewed: 10 } }),
			session({ id: "ses_child", parentID: "ses_parent", time: { idle: 20, viewed: 20 } }),
		],
	});

	assert.equal(views.find((view) => view.id === "ses_parent")?.status, "attention");
});

test("buildSessionViews excludes archived children from counts", () => {
	const views = buildSessionViews({
		sessions: [
			session({ id: "ses_parent", time: { updated: NOW } }),
			session({ id: "ses_live", parentID: "ses_parent", time: { updated: NOW - 1 } }),
			session({ id: "ses_archived", parentID: "ses_parent", time: { updated: NOW - 2, archived: NOW - 2 } }),
		],
		active: { ses_archived: { type: "running" } },
	});

	const parent = views.find((view) => view.id === "ses_parent");

	assert.deepEqual(parent?.subagents, { total: 1, active: 0, waiting: 0 });
	assert.equal(parent?.status, "idle");
	assert.equal(views.find((view) => view.id === "ses_archived"), undefined);
});

test("nested descendants roll up into the top-level parent", () => {
	const views = buildSessionViews({
		sessions: [
			session({ id: "ses_root", time: { updated: NOW } }),
			session({ id: "ses_child", parentID: "ses_root", time: { updated: NOW - 1 } }),
			session({ id: "ses_grandchild", parentID: "ses_child", time: { updated: NOW - 2 } }),
			session({ id: "ses_grandchild_done", parentID: "ses_child", time: { updated: NOW - 3 } }),
		],
		active: { ses_grandchild: { type: "running" } },
	});

	const root = views.find((view) => view.id === "ses_root");
	const child = views.find((view) => view.id === "ses_child");

	assert.deepEqual(root?.subagents, { total: 3, active: 1, waiting: 0 });
	assert.equal(root?.status, "running");
	assert.deepEqual(child?.subagents, { total: 2, active: 1, waiting: 0 });
});

test("an orphan child is retained for the show setting but attached to no parent", () => {
	const views = buildSessionViews({
		sessions: [
			session({ id: "ses_parent", time: { updated: NOW } }),
			session({ id: "ses_orphan", parentID: "ses_missing", time: { updated: NOW - 1 } }),
		],
	});

	assert.equal(views.find((view) => view.id === "ses_orphan")?.parentID, "ses_missing");
	assert.deepEqual(views.find((view) => view.id === "ses_parent")?.subagents, undefined);
});

test("resolveParentID mirrors OpenChamber: top-level parentID wins, then operator/workflow metadata", () => {
	assert.equal(resolveParentID({ parentID: "ses_top" }), "ses_top");
	assert.equal(
		resolveParentID({
			parentID: "ses_top",
			metadata: { openchamber: { kind: "operator-child", parentID: "ses_metadata" } },
		}),
		"ses_top",
	);
	assert.equal(
		resolveParentID({ parentID: null, metadata: { openchamber: { kind: "operator-child", parentID: "ses_operator" } } }),
		"ses_operator",
	);
	assert.equal(
		resolveParentID({ metadata: { openchamber: { kind: "workflow-agent", parentID: "ses_workflow" } } }),
		"ses_workflow",
	);
	// Whitespace in either slot never becomes a parent.
	assert.equal(resolveParentID({ parentID: "  ses_trim  " }), "ses_trim");
	assert.equal(
		resolveParentID({ metadata: { openchamber: { kind: "operator-child", parentID: "  ses_trim  " } } }),
		"ses_trim",
	);
	assert.equal(
		resolveParentID({ parentID: "   ", metadata: { openchamber: { kind: "operator-child", parentID: "ses_operator" } } }),
		"ses_operator",
	);
});

test("metadata parentID is ignored unless the OpenChamber kind is a lineage kind", () => {
	assert.equal(
		resolveParentID({ metadata: { openchamber: { kind: "operator", parentID: "ses_unknown" } } }),
		undefined,
	);
	assert.equal(resolveParentID({ metadata: { parentID: "ses_plain" } }), undefined);
	assert.equal(resolveParentID({ metadata: { openchamber: { parentID: "ses_kindless" } } }), undefined);
	assert.equal(resolveParentID({ metadata: { openchamber: { kind: "operator-child" } } }), undefined);
	assert.equal(resolveParentID({ metadata: null }), undefined);
	assert.equal(resolveParentID({ metadata: "openchamber" }), undefined);
	assert.equal(resolveParentID({ metadata: ["ses_array"] }), undefined);
});

test("the lead record stays top-level while operator and workflow children roll up", () => {
	const lead = session({
		id: "ses_lead",
		title: "OpenChamber Stream Deck plugin",
		parentID: null,
		metadata: { openchamber: { lead: { at: NOW } } },
		time: { created: NOW, updated: NOW },
	});
	const operator = session({
		id: "ses_operator",
		parentID: null,
		metadata: { openchamber: { kind: "operator-child", parentID: "ses_lead" } },
		time: { created: NOW - 1, updated: NOW - 1 },
	});
	const workflow = session({
		id: "ses_workflow",
		metadata: { openchamber: { kind: "workflow-agent", parentID: "ses_lead" } },
		time: { created: NOW - 2, updated: NOW - 2 },
	});
	const views = buildSessionViews({
		sessions: [lead, operator, workflow],
		active: { ses_operator: { type: "running" } },
	});

	const leadView = views.find((view) => view.id === "ses_lead");

	assert.equal(leadView?.parentID, undefined);
	assert.deepEqual(leadView?.subagents, { total: 2, active: 1, waiting: 0 });
	assert.equal(leadView?.status, "running");
	assert.equal(views.find((view) => view.id === "ses_operator")?.parentID, "ses_lead");
	assert.equal(views.find((view) => view.id === "ses_workflow")?.parentID, "ses_lead");
});

test("a succeeded parent with an active operator-child renders RUNNING, not DONE", () => {
	const views = buildSessionViews({
		sessions: [
			session({
				id: "ses_lead",
				parentID: null,
				// Finished and viewed on its own: without the child this would be DONE.
				outcome: "succeeded",
				time: { created: NOW, updated: NOW - 10, idle: NOW - 5, viewed: NOW },
			}),
			session({
				id: "ses_operator",
				parentID: null,
				metadata: { openchamber: { kind: "operator-child", parentID: "ses_lead" } },
				outcome: "succeeded",
				time: { created: NOW - 1, updated: NOW - 1 },
			}),
		],
		// The child is only in the active map; the status endpoint may already call the parent idle.
		active: { ses_operator: { type: "running" } },
		status: { sessions: { ses_lead: { status: "idle" } } },
	});

	const lead = views.find((view) => view.id === "ses_lead");
	const operator = views.find((view) => view.id === "ses_operator");

	assert.equal(operator?.parentID, "ses_lead");
	assert.deepEqual(lead?.subagents, { total: 1, active: 1, waiting: 0 });
	assert.equal(lead?.status, "running");
	assert.equal(
		sessionSubtitle(lead!.directory, lead!.agent, lead!.pending, lead!.id, lead!.subagents),
		"1 running · demo",
	);
});

test("an operator child's unread state does not make the lead unread", () => {
	const views = buildSessionViews({
		sessions: [
			session({ id: "ses_lead", parentID: null, time: { idle: 10, viewed: 20 } }),
			session({
				id: "ses_operator",
				parentID: null,
				metadata: { openchamber: { kind: "operator-child", parentID: "ses_lead" } },
				time: { idle: 30, viewed: 10 },
			}),
		],
	});

	const lead = views.find((view) => view.id === "ses_lead");

	assert.equal(views.find((view) => view.id === "ses_operator")?.unread, true);
	assert.equal(lead?.unread, false);
	assert.equal(lead?.status, "idle");
	assert.deepEqual(lead?.subagents, { total: 1, active: 0, waiting: 0 });
});

test("a metadata child whose parent is missing is an orphan and is not attached", () => {
	const views = buildSessionViews({
		sessions: [
			session({ id: "ses_lead", parentID: null, time: { updated: NOW } }),
			session({
				id: "ses_operator",
				parentID: null,
				metadata: { openchamber: { kind: "operator-child", parentID: "ses_missing" } },
				time: { updated: NOW - 1 },
			}),
		],
	});

	assert.equal(views.find((view) => view.id === "ses_operator")?.parentID, "ses_missing");
	assert.deepEqual(views.find((view) => view.id === "ses_lead")?.subagents, undefined);
});

test("isBusyTime reads the record's own busy/idle pair", () => {
	assert.equal(isBusyTime({ busy: 10, idle: 5 }), true);
	assert.equal(isBusyTime({ busy: 10 }), true);
	assert.equal(isBusyTime({ busy: 10, idle: 10 }), false);
	assert.equal(isBusyTime({ busy: 10, idle: 20 }), false);
	assert.equal(isBusyTime({ idle: 10 }), false);
	assert.equal(isBusyTime({}), false);
	assert.equal(isBusyTime(undefined), false);
	assert.equal(isBusyTime({ busy: 0 }), false);
	assert.equal(isBusyTime({ busy: Number.NaN, idle: 1 }), false);
	assert.equal(isBusyTime({ busy: 10, idle: Number.NaN }), true);
});

test("a busy record alone makes a session RUNNING without the active or status maps", () => {
	const views = buildSessionViews({
		sessions: [
			session({
				id: "ses_first_turn",
				outcome: "succeeded",
				time: { created: NOW, updated: NOW, busy: NOW - 50, idle: NOW - 60, viewed: NOW - 60 },
			}),
			session({
				id: "ses_no_idle",
				time: { created: NOW - 1, updated: NOW - 1, busy: NOW - 1 },
			}),
		],
	});

	assert.equal(views.find((view) => view.id === "ses_first_turn")?.active, true);
	assert.equal(views.find((view) => view.id === "ses_first_turn")?.status, "running");
	assert.equal(views.find((view) => view.id === "ses_no_idle")?.status, "running");
});

test("idle at or past busy is not running without another active signal", () => {
	const views = buildSessionViews({
		sessions: [
			session({
				id: "ses_equal",
				outcome: "succeeded",
				time: { created: NOW, updated: NOW, busy: 10, idle: 10, viewed: 20 },
			}),
			session({
				id: "ses_older_busy",
				outcome: "succeeded",
				time: { created: NOW - 1, updated: NOW - 1, busy: 10, idle: 20, viewed: 20 },
			}),
			session({
				id: "ses_never_ran",
				outcome: "succeeded",
				time: { created: NOW - 2, updated: NOW - 2, idle: 20, viewed: 20 },
			}),
		],
	});

	assert.deepEqual(
		views.map((view) => [view.id, view.active, view.status]),
		[
			["ses_equal", false, "done"],
			["ses_older_busy", false, "done"],
			["ses_never_ran", false, "done"],
		],
	);
});

test("a busy child missing from the active and status maps keeps its parent RUNNING", () => {
	const views = buildSessionViews({
		sessions: [
			session({
				id: "ses_lead",
				outcome: "succeeded",
				time: { created: NOW, updated: NOW - 10, busy: NOW - 600, idle: NOW - 5, viewed: NOW },
			}),
			session({
				id: "ses_child",
				parentID: "ses_lead",
				time: { created: NOW - 400, updated: NOW - 400, busy: NOW - 300 },
			}),
		],
		// Both servers-side maps are silent: only the record's own busy/idle pair proves the turn.
	});

	const lead = views.find((view) => view.id === "ses_lead");

	assert.deepEqual(lead?.subagents, { total: 1, active: 1, waiting: 0 });
	assert.equal(lead?.status, "running");
	assert.equal(
		sessionSubtitle(lead!.directory, lead!.agent, lead!.pending, lead!.id, lead!.subagents),
		"1 running · demo",
	);
});

test("a waiting child missing from the active map still counts as live input", () => {
	const views = buildSessionViews({
		sessions: [
			session({
				id: "ses_lead",
				outcome: "succeeded",
				time: { created: NOW, updated: NOW - 10, idle: NOW - 5, viewed: NOW },
			}),
			session({
				id: "ses_child",
				parentID: "ses_lead",
				time: { created: NOW - 400, updated: NOW - 400, idle: NOW - 300, viewed: NOW - 300 },
			}),
		],
		status: { pending: { ses_child: { permissions: [{ id: "p1" }] } } },
	});

	const lead = views.find((view) => view.id === "ses_lead");

	assert.deepEqual(lead?.subagents, { total: 1, active: 1, waiting: 1 });
	assert.equal(lead?.status, "running");
	assert.equal(needsInput(lead!), true);
	assert.equal(
		sessionSubtitle(lead!.directory, lead!.agent, lead!.pending, lead!.id, lead!.subagents),
		"1 running · 1 waiting",
	);
});

test("a busy grandchild rolls up even when the active map names only the grandchild", () => {
	const views = buildSessionViews({
		sessions: [
			session({ id: "ses_root", outcome: "succeeded", time: { created: NOW, updated: NOW - 1, idle: NOW - 2, viewed: NOW } }),
			session({ id: "ses_child", parentID: "ses_root", time: { created: NOW - 10, updated: NOW - 10, idle: NOW - 9 } }),
			session({
				id: "ses_grandchild",
				parentID: "ses_child",
				time: { created: NOW - 20, updated: NOW - 20, busy: NOW - 15 },
			}),
		],
	});

	const root = views.find((view) => view.id === "ses_root");

	assert.deepEqual(root?.subagents, { total: 2, active: 1, waiting: 0 });
	assert.equal(root?.status, "running");
});

test("a busy child outside the slot page still rolls up through lineage without becoming a slot", () => {
	const lead = session({
		id: "ses_lead",
		outcome: "succeeded",
		time: { created: NOW, updated: NOW - 10, idle: NOW - 5, viewed: NOW },
	});
	const omittedChild = session({
		id: "ses_omitted_child",
		parentID: "ses_lead",
		// Older than the slot page: not among the 60 most recently updated records.
		time: { created: NOW - 500, updated: NOW - 400, busy: NOW - 300 },
	});

	const pageOnly = buildSessionViews({ sessions: [lead] });
	const withLineage = buildSessionViews({ sessions: [lead], lineage: [lead, omittedChild] });

	assert.equal(pageOnly.find((view) => view.id === "ses_lead")?.status, "done");
	assert.deepEqual(pageOnly.find((view) => view.id === "ses_lead")?.subagents, undefined);

	const exposedLead = withLineage.find((view) => view.id === "ses_lead");

	assert.deepEqual(exposedLead?.subagents, { total: 1, active: 1, waiting: 0 });
	assert.equal(exposedLead?.status, "running");
	assert.equal(withLineage.length, 1);
	assert.equal(withLineage.find((view) => view.id === "ses_omitted_child"), undefined);
});

test("three recent top-level sessions report the busy descendant as RUNNING, not DONE", () => {
	// Mirrors the deck: three recent leads are DONE/DONE/DONE on their own records, but the first
	// one still owns a running child that is outside the 60-record slot page.
	const lead = session({
		id: "ses_recent_lead",
		title: "Lead with a running child",
		outcome: "succeeded",
		time: { created: NOW, updated: NOW - 5, idle: NOW - 4, viewed: NOW },
	});
	const second = session({
		id: "ses_recent_second",
		title: "Second",
		outcome: "succeeded",
		time: { created: NOW - 1, updated: NOW - 1, idle: NOW - 1, viewed: NOW },
	});
	const third = session({
		id: "ses_recent_third",
		title: "Third",
		outcome: "succeeded",
		time: { created: NOW - 2, updated: NOW - 2, idle: NOW - 2, viewed: NOW },
	});
	const runningChild = session({
		id: "ses_recent_child",
		parentID: "ses_recent_lead",
		time: { created: NOW - 900, updated: NOW - 800, busy: NOW - 700 },
	});

	const views = orderSessions(
		buildSessionViews({ sessions: [lead, second, third], lineage: [lead, second, third, runningChild] }),
		"last-user-message",
	);

	assert.deepEqual(
		views.map((view) => [view.id, view.status]),
		[
			["ses_recent_lead", "running"],
			["ses_recent_second", "done"],
			["ses_recent_third", "done"],
		],
	);
	assert.equal(views[0].subagents?.active, 1);
});

function jobs(commands: number, other = 0): ReadonlyMap<string, RunningJobCounts> {
	return new Map([["ses_owner", { commands, jobs: other }]]);
}

test("a running command keeps an idle session RUNNING and ends back at DONE", () => {
	const record = session({
		id: "ses_owner",
		outcome: "succeeded",
		time: { created: NOW, updated: NOW - 10, idle: NOW - 9, viewed: NOW - 9 },
	});

	const running = buildSessionViews({ sessions: [record], runningJobs: jobs(1) })[0];
	const finished = buildSessionViews({ sessions: [record] })[0];

	assert.equal(running.active, false);
	assert.equal(running.runningCommands, 1);
	assert.equal(running.runningJobs, undefined);
	assert.equal(running.status, "running");
	assert.equal(sessionSubtitle(running.directory, running.agent, running.pending, running.id, running.subagents, {
		commands: running.runningCommands ?? 0,
		jobs: running.runningJobs ?? 0,
	}), "1 command · demo");

	assert.equal(finished.runningCommands, undefined);
	assert.equal(finished.status, "done");
});

test("a running command rolls up to its parent and grandparent", () => {
	const ids = ["ses_root", "ses_child", "ses_grandchild"] as const;
	const records = [
		session({ id: ids[0], outcome: "succeeded", time: { created: NOW, updated: NOW - 3, idle: NOW - 2, viewed: NOW } }),
		session({ id: ids[1], parentID: ids[0], time: { created: NOW - 10, updated: NOW - 9, idle: NOW - 8, viewed: NOW } }),
		session({ id: ids[2], parentID: ids[1], time: { created: NOW - 20, updated: NOW - 19, idle: NOW - 18, viewed: NOW } }),
	];
	const views = buildSessionViews({
		sessions: records,
		runningJobs: new Map([[ids[2], { commands: 1, jobs: 0 }]]),
	});

	const root = views.find((view) => view.id === ids[0])!;
	const child = views.find((view) => view.id === ids[1])!;
	const grandchild = views.find((view) => view.id === ids[2])!;

	for (const view of [root, child, grandchild]) {
		assert.equal(view.status, "running");
		assert.equal(view.runningCommands, 1);
	}

	assert.deepEqual(root.subagents, { total: 2, active: 0, waiting: 0, commands: 1 });
	assert.deepEqual(child.subagents, { total: 1, active: 0, waiting: 0, commands: 1 });
	assert.equal(
		sessionSubtitle(root.directory, root.agent, root.pending, root.id, root.subagents, { commands: 1, jobs: 0 }),
		"1 command · 2 agents",
	);
});

test("non-shell jobs are named as jobs and also keep the session RUNNING", () => {
	const record = session({
		id: "ses_owner",
		outcome: "succeeded",
		time: { created: NOW, updated: NOW, idle: NOW, viewed: NOW },
	});
	const view = buildSessionViews({ sessions: [record], runningJobs: jobs(0, 1) })[0];

	assert.equal(view.status, "running");
	assert.equal(view.runningJobs, 1);
	assert.equal(view.runningCommands, undefined);
	assert.equal(
		sessionSubtitle(view.directory, view.agent, view.pending, view.id, view.subagents, { commands: 0, jobs: 1 }),
		"1 job · demo",
	);
});

test("commands and jobs share the line when both fit", () => {
	assert.equal(
		sessionSubtitle("/Users/me/repositories/demo", "build", 0, "ses_123456789", undefined, {
			commands: 1,
			jobs: 1,
		}),
		"1 command · 1 job · demo",
	);
});

test("waiting input outranks a running command, and both stay visible in the subtitle", () => {
	const parent = session({
		id: "ses_parent",
		outcome: "succeeded",
		time: { created: NOW, updated: NOW, idle: NOW, viewed: NOW },
	});
	const child = session({
		id: "ses_child",
		parentID: "ses_parent",
		time: { created: NOW - 1, updated: NOW - 1, idle: NOW - 1, viewed: NOW - 1 },
	});
	const views = buildSessionViews({
		sessions: [parent, child],
		status: { pending: { ses_child: { permissions: [{ id: "p1" }] } } },
		runningJobs: new Map([["ses_child", { commands: 1, jobs: 0 }]]),
	});

	const view = views.find((entry) => entry.id === "ses_parent")!;

	assert.equal(view.status, "running");
	assert.equal(needsInput(view), true);
	assert.deepEqual(view.subagents, { total: 1, active: 1, waiting: 1, commands: 1 });
	assert.equal(
		sessionSubtitle(view.directory, view.agent, view.pending, view.id, view.subagents, { commands: 1, jobs: 0 }),
		"1 cmd · 1 waiting · demo",
	);
});

test("a failed outcome stays FAILED while a command runs, matching subagent precedence", () => {
	const record = session({
		id: "ses_owner",
		outcome: "failed",
		time: { created: NOW, updated: NOW, idle: NOW, viewed: NOW },
	});
	const view = buildSessionViews({ sessions: [record], runningJobs: jobs(1) })[0];

	assert.equal(view.status, "error");
	assert.equal(view.runningCommands, 1);
});

test("command labels stay within the 24-character subtitle even with many busy agents", () => {
	const subtitle = sessionSubtitle(
		"/Users/me/repositories/this-folder-name-is-far-too-long",
		"build",
		0,
		"ses_123456789",
		{ total: 59, active: 12, waiting: 12 },
		{ commands: 12, jobs: 0 },
	);

	assert.ok(subtitle.length <= 24, subtitle);
	assert.match(subtitle, /12 cmds/);
	assert.match(subtitle, /12 waiting/);

	assert.equal(
		sessionSubtitle("/Users/me/repositories/demo", "build", 0, "ses_123456789", undefined, {
			commands: 2,
			jobs: 0,
		}),
		"2 commands · demo",
	);
});

test("a running command on a page-omitted descendant keeps the exposed lead RUNNING", () => {
	const lead = session({
		id: "ses_lead",
		outcome: "succeeded",
		time: { created: NOW, updated: NOW - 10, idle: NOW - 5, viewed: NOW },
	});
	const child = session({
		id: "ses_child",
		parentID: "ses_lead",
		time: { created: NOW - 500, updated: NOW - 400, idle: NOW - 300, viewed: NOW },
	});
	const grandchild = session({
		id: "ses_grandchild",
		parentID: "ses_child",
		time: { created: NOW - 600, updated: NOW - 500, idle: NOW - 400, viewed: NOW },
	});
	const view = buildSessionViews({
		sessions: [lead],
		lineage: [lead, child, grandchild],
		runningJobs: new Map([["ses_grandchild", { commands: 1, jobs: 0 }]]),
	})[0];

	assert.equal(view.id, "ses_lead");
	assert.equal(view.status, "running");
	assert.equal(view.runningCommands, 1);
	assert.deepEqual(view.subagents, { total: 2, active: 0, waiting: 0, commands: 1 });
});

test("a busy turn and a running command both keep the key RUNNING", () => {
	const record = session({
		id: "ses_owner",
		outcome: "succeeded",
		time: { created: NOW, updated: NOW, busy: NOW - 1, idle: NOW - 5, viewed: NOW - 5 },
	});
	const view = buildSessionViews({ sessions: [record], runningJobs: jobs(1) })[0];

	assert.equal(view.active, true);
	assert.equal(view.runningCommands, 1);
	assert.equal(view.status, "running");
	assert.equal(
		sessionSubtitle(view.directory, view.agent, view.pending, view.id, view.subagents, { commands: 1, jobs: 0 }),
		"1 command · demo",
	);
});

