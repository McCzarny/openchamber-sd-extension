import test from "node:test";
import assert from "node:assert/strict";
import { buildSessionViews, type SessionRecord } from "../src/openchamber/status.js";
import { candidates, emptyReason, resolveTarget } from "../src/target.js";
import { DEFAULTS, type SessionSettings } from "../src/settings.js";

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

function viewsWithChildren() {
	return buildSessionViews({
		sessions: [
			session({ id: "ses_old", title: "Old root", time: { created: NOW - 40, updated: NOW - 30 } }),
			session({ id: "ses_parent", title: "Parent", time: { created: NOW - 30, updated: NOW - 10 } }),
			session({ id: "ses_child", parentID: "ses_parent", title: "Child", time: { created: NOW, updated: NOW } }),
			session({ id: "ses_orphan", parentID: "ses_missing", title: "Orphan", time: { created: NOW - 20, updated: NOW - 20 } }),
		],
		active: { ses_child: { type: "running" } },
	});
}

const SLOT_SETTINGS: SessionSettings = { mode: "auto", slotMode: "number", scope: "all" };
const PURE_ORDER: SessionSettings = { ...SLOT_SETTINGS, groupByPriority: false };

function waitingViews() {
	return buildSessionViews({
		sessions: [
			session({ id: "ses_new", title: "New", time: { created: NOW - 10, updated: NOW - 10 } }),
			session({ id: "ses_middle", title: "Middle", time: { created: NOW - 20, updated: NOW - 20 } }),
			session({ id: "ses_old", title: "Old", time: { created: NOW - 30, updated: NOW - 30 } }),
		],
		status: {
			pending: {
				ses_middle: { permissions: [{ id: "p1" }] },
				ses_old: { forms: [{ id: "f1" }] },
			},
		},
	});
}

function waitingChildViews() {
	return buildSessionViews({
		sessions: [
			session({ id: "ses_parent", title: "Parent", time: { created: NOW - 20, updated: NOW - 20 } }),
			session({
				id: "ses_child",
				parentID: "ses_parent",
				title: "Child",
				time: { created: NOW - 5, updated: NOW - 5 },
			}),
			session({ id: "ses_newer", title: "Newer", time: { created: NOW - 10, updated: NOW - 10 } }),
			session({ id: "ses_oldest", title: "Oldest", time: { created: NOW - 30, updated: NOW - 30 } }),
		],
		status: { pending: { ses_child: { pages: [{ id: "page-1" }] } } },
	});
}

test("candidates hide subagent sessions by default and keep top-level order stable", () => {
	const views = viewsWithChildren();

	assert.deepEqual(
		candidates(views, SLOT_SETTINGS).map((view) => view.id),
		["ses_parent", "ses_old"],
	);
	assert.equal(resolveTarget(views, { ...SLOT_SETTINGS, slot: 0 })?.id, "ses_parent");
	assert.equal(resolveTarget(views, { ...SLOT_SETTINGS, slot: 1 })?.id, "ses_old");
});

test("hidden subagents consume no slot and activity changes never reorder top-level sessions", () => {
	const before = candidates(viewsWithChildren(), PURE_ORDER).map((view) => view.id);
	const after = candidates(
		buildSessionViews({
			sessions: [
				// Same ids and creation times; updated, status, pending, context and child counts moved.
				session({ id: "ses_old", time: { created: NOW - 40, updated: NOW + 900, idle: NOW + 900 } }),
				session({ id: "ses_parent", time: { created: NOW - 30, updated: NOW + 800 } }),
				session({ id: "ses_child", parentID: "ses_parent", time: { created: NOW, updated: NOW + 700 } }),
				session({ id: "ses_extra_child", parentID: "ses_parent", time: { created: NOW - 5, updated: NOW + 600 } }),
				session({ id: "ses_orphan", parentID: "ses_missing", time: { created: NOW - 20, updated: NOW + 500 } }),
			],
			active: { ses_child: { type: "running" }, ses_extra_child: { type: "running" } },
			status: {
				pending: { ses_old: { permissions: [{ id: "p1" }] } },
				context: { ses_parent: { state: "measured", tokens: 900 } },
			},
		}),
		PURE_ORDER,
	).map((view) => view.id);

	assert.deepEqual(before, ["ses_parent", "ses_old"]);
	assert.deepEqual(after, before);
});

test("activity order moves the most recently updated session up; pinned order does not depend on it", () => {
	const views = buildSessionViews({
		sessions: [
			session({ id: "ses_older", time: { created: NOW - 40, updated: NOW + 100 } }),
			session({ id: "ses_newer", time: { created: NOW - 30, updated: NOW } }),
		],
	});

	assert.deepEqual(
		candidates(views, SLOT_SETTINGS).map((view) => view.id),
		["ses_newer", "ses_older"],
	);
	assert.deepEqual(
		candidates(views, { ...SLOT_SETTINGS, order: "activity" }).map((view) => view.id),
		["ses_older", "ses_newer"],
	);
	assert.equal(
		resolveTarget(views, { ...SLOT_SETTINGS, mode: "pinned", sessionID: "ses_newer", order: "activity" })?.id,
		"ses_newer",
	);
});

test("Show subagent sessions restores the old list, including orphan children", () => {
	const views = viewsWithChildren();

	// The running child and its now-running parent lead; idle orphan and old follow in creation order.
	assert.deepEqual(
		candidates(views, { ...SLOT_SETTINGS, showSubagents: true }).map((view) => view.id),
		["ses_child", "ses_parent", "ses_orphan", "ses_old"],
	);
});

test("scope active excludes hidden subagents but includes a parent activated by them", () => {
	const views = viewsWithChildren();
	const active = candidates(views, { ...SLOT_SETTINGS, scope: "active" });

	assert.deepEqual(
		active.map((view) => [view.id, view.status]),
		[["ses_parent", "running"]],
	);
});

test("waiting sessions move to the front and keep their relative order", () => {
	const views = waitingViews();
	const ordered = candidates(views, SLOT_SETTINGS);

	assert.deepEqual(
		ordered.map((view) => view.id),
		["ses_middle", "ses_old", "ses_new"],
	);
	// Two waiting sessions stay in stable creation order (middle before old).
	assert.equal(resolveTarget(views, { ...SLOT_SETTINGS, slot: 0 })?.id, "ses_middle");
	assert.equal(resolveTarget(views, { ...SLOT_SETTINGS, slot: 1 })?.id, "ses_old");
	assert.equal(resolveTarget(views, { ...SLOT_SETTINGS, slot: 2 })?.id, "ses_new");
});

test("answering a waiting session returns it to its normal slot", () => {
	const views = waitingViews();
	const answered = buildSessionViews({
		sessions: [
			session({ id: "ses_new", title: "New", time: { created: NOW - 10, updated: NOW - 10 } }),
			session({ id: "ses_middle", title: "Middle", time: { created: NOW - 20, updated: NOW - 20 } }),
			session({ id: "ses_old", title: "Old", time: { created: NOW - 30, updated: NOW - 30 } }),
		],
		status: { pending: { ses_old: { forms: [{ id: "f1" }] } } },
	});

	// Only the old session is still waiting; the answered middle session is back in creation order.
	assert.deepEqual(
		candidates(answered, SLOT_SETTINGS).map((view) => view.id),
		["ses_old", "ses_new", "ses_middle"],
	);
	// With every prompt answered, the pure stable order is restored.
	assert.deepEqual(
		candidates(
			buildSessionViews({
				sessions: [
					session({ id: "ses_new", title: "New", time: { created: NOW - 10, updated: NOW - 10 } }),
					session({ id: "ses_middle", title: "Middle", time: { created: NOW - 20, updated: NOW - 20 } }),
					session({ id: "ses_old", title: "Old", time: { created: NOW - 30, updated: NOW - 30 } }),
				],
			}),
			SLOT_SETTINGS,
		).map((view) => view.id),
		["ses_new", "ses_middle", "ses_old"],
	);
});

test("Priority groups off restores the pure order", () => {
	const views = waitingViews();

	assert.deepEqual(
		candidates(views, PURE_ORDER).map((view) => view.id),
		["ses_new", "ses_middle", "ses_old"],
	);
	assert.deepEqual(
		candidates(views, { ...SLOT_SETTINGS, groupByPriority: true }).map((view) => view.id),
		candidates(views, SLOT_SETTINGS).map((view) => view.id),
	);
});

test("without waiting sessions the previous order is unchanged", () => {
	const views = buildSessionViews({
		sessions: [
			session({ id: "ses_new", time: { created: NOW - 10, updated: NOW + 50 } }),
			session({ id: "ses_middle", time: { created: NOW - 20, updated: NOW } }),
			session({ id: "ses_old", time: { created: NOW - 30, updated: NOW - 50 } }),
		],
	});

	assert.deepEqual(
		candidates(views, SLOT_SETTINGS).map((view) => view.id),
		views.filter((view) => view.parentID === undefined).map((view) => view.id),
	);
	assert.deepEqual(
		candidates(views, SLOT_SETTINGS).map((view) => view.id),
		candidates(views, PURE_ORDER).map((view) => view.id),
	);
});

test("activity order prioritises waiting sessions while both groups keep activity order", () => {
	const views = buildSessionViews({
		sessions: [
			session({ id: "ses_a", time: { created: 300, updated: 10 } }),
			session({ id: "ses_b", time: { created: 200, updated: 30 } }),
			session({ id: "ses_c", time: { created: 100, updated: 20 } }),
			session({ id: "ses_d", time: { created: 50, updated: 40 } }),
		],
		status: {
			pending: {
				ses_b: { permissions: [{ id: "p1" }] },
				ses_c: { forms: [{ id: "f1" }] },
			},
		},
	});

	// Pure activity order is d (40), b (30), c (20), a (10); b and c lead without changing places.
	assert.deepEqual(
		candidates(views, { ...SLOT_SETTINGS, order: "activity" }).map((view) => view.id),
		["ses_b", "ses_c", "ses_d", "ses_a"],
	);
	assert.deepEqual(
		candidates(views, { ...SLOT_SETTINGS, order: "activity", groupByPriority: false }).map((view) => view.id),
		["ses_d", "ses_b", "ses_c", "ses_a"],
	);
});

test("a parent whose hidden child is waiting is prioritised while its key stays RUNNING", () => {
	const views = waitingChildViews();
	const parent = views.find((view) => view.id === "ses_parent");
	const child = views.find((view) => view.id === "ses_child");

	assert.deepEqual(parent?.subagents, { total: 1, active: 1, waiting: 1 });
	assert.equal(parent?.status, "running");
	assert.equal(child?.status, "waiting");

	// The child is hidden, so it consumes no slot, but the parent moves ahead of newer sessions.
	assert.deepEqual(
		candidates(views, SLOT_SETTINGS).map((view) => view.id),
		["ses_parent", "ses_newer", "ses_oldest"],
	);
	assert.deepEqual(
		candidates(views, PURE_ORDER).map((view) => view.id),
		["ses_newer", "ses_parent", "ses_oldest"],
	);
	assert.ok(candidates(views, SLOT_SETTINGS).every((view) => view.id !== "ses_child"));
});

test("showing subagent sessions gives a waiting child its own prioritised slot", () => {
	const views = waitingChildViews();

	assert.deepEqual(
		candidates(views, { ...SLOT_SETTINGS, showSubagents: true }).map((view) => view.id),
		["ses_child", "ses_parent", "ses_newer", "ses_oldest"],
	);
});

test("a pinned session is unaffected by priority groups", () => {
	const views = waitingViews();
	const pinned: SessionSettings = { mode: "pinned", sessionID: "ses_new" };

	assert.equal(resolveTarget(views, pinned)?.id, "ses_new");
	assert.equal(resolveTarget(views, { ...pinned, groupByPriority: false })?.id, "ses_new");
});

test("a pinned subagent is hidden with a clear reason unless the setting is on", () => {
	const views = viewsWithChildren();
	const pinned: SessionSettings = { mode: "pinned", sessionID: "ses_child" };

	assert.equal(resolveTarget(views, pinned), undefined);
	assert.equal(emptyReason(pinned, views), "Subagent hidden");
	assert.equal(resolveTarget(views, { ...pinned, showSubagents: true })?.id, "ses_child");
	assert.equal(emptyReason({ ...pinned, showSubagents: true }, views), "Session not found");
});

test("a missing pinned session keeps the not-found reason", () => {
	const views = viewsWithChildren();
	const pinned: SessionSettings = { mode: "pinned", sessionID: "ses_missing" };

	assert.equal(resolveTarget(views, pinned), undefined);
	assert.equal(emptyReason(pinned, views), "Session not found");
	assert.equal(emptyReason({ mode: "pinned" }), "Choose a session");
});

test("operator and workflow metadata children are hidden like top-level children", () => {
	const views = buildSessionViews({
		sessions: [
			session({ id: "ses_lead", parentID: null, title: "Lead", time: { created: NOW, updated: NOW } }),
			session({
				id: "ses_operator",
				parentID: null,
				metadata: { openchamber: { kind: "operator-child", parentID: "ses_lead" } },
				time: { created: NOW - 10, updated: NOW - 10 },
			}),
			session({
				id: "ses_workflow",
				parentID: null,
				metadata: { openchamber: { kind: "workflow-agent", parentID: "ses_lead" } },
				time: { created: NOW - 20, updated: NOW - 20 },
			}),
			session({
				id: "ses_orphan",
				parentID: null,
				metadata: { openchamber: { kind: "operator-child", parentID: "ses_missing" } },
				time: { created: NOW - 30, updated: NOW - 30 },
			}),
		],
	});

	assert.deepEqual(
		candidates(views, SLOT_SETTINGS).map((view) => view.id),
		["ses_lead"],
	);
	assert.equal(resolveTarget(views, { mode: "pinned", sessionID: "ses_operator" }), undefined);
	assert.equal(emptyReason({ mode: "pinned", sessionID: "ses_operator" }, views), "Subagent hidden");
	assert.deepEqual(views.find((view) => view.id === "ses_lead")?.subagents, { total: 2, active: 0, waiting: 0 });
});

test("slot order defaults to last user message after hidden children are filtered out", () => {
	const views = buildSessionViews({
		sessions: [
			session({ id: "ses_parent_a", title: "A", time: { created: NOW - 10, updated: NOW - 10 } }),
			session({ id: "ses_parent_b", title: "B", time: { created: NOW - 20, updated: NOW - 20 } }),
			// The hidden child has the newest message; it must not take a slot or lift its parent.
			session({ id: "ses_child", parentID: "ses_parent_a", title: "Child", time: { created: NOW, updated: NOW } }),
		],
		lastUserMessages: new Map([
			["ses_parent_a", NOW - 500],
			["ses_parent_b", NOW - 100],
			["ses_child", NOW - 1],
		]),
	});

	assert.deepEqual(
		candidates(views, SLOT_SETTINGS).map((view) => view.id),
		["ses_parent_b", "ses_parent_a"],
	);
	assert.deepEqual(
		candidates(views, { ...SLOT_SETTINGS, showSubagents: true }).map((view) => view.id),
		["ses_child", "ses_parent_b", "ses_parent_a"],
	);
});

test("priority groups win over last user message order and keep it inside each tier", () => {
	const views = buildSessionViews({
		sessions: [
			session({ id: "ses_newest", time: { created: NOW - 10, updated: NOW - 10 } }),
			session({ id: "ses_middle", time: { created: NOW - 20, updated: NOW - 20 } }),
			session({ id: "ses_oldest", time: { created: NOW - 30, updated: NOW - 30 } }),
		],
		status: { pending: { ses_oldest: { permissions: [{ id: "p1" }] } } },
		lastUserMessages: new Map([
			["ses_newest", NOW],
			["ses_middle", NOW - 100],
			["ses_oldest", NOW - 200],
		]),
	});

	assert.deepEqual(
		candidates(views, { ...SLOT_SETTINGS, order: "last-user-message" }).map((view) => view.id),
		["ses_oldest", "ses_newest", "ses_middle"],
	);
	assert.deepEqual(
		candidates(views, { ...SLOT_SETTINGS, order: "last-user-message", groupByPriority: false }).map((view) => view.id),
		["ses_newest", "ses_middle", "ses_oldest"],
	);
});

test("the plugin default order is last user message", () => {
	assert.equal(DEFAULTS.order, "last-user-message");
});
