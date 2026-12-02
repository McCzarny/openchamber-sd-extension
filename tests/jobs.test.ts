import test from "node:test";
import assert from "node:assert/strict";
import {
	IMAGE_JOB_LIFETIME_MS,
	countRunningJobs,
	nextRunningJobs,
	parseRunningJobs,
	sameRunningJobs,
	type RunningJobCounts,
} from "../src/openchamber/jobs.js";

const NOW = 1_700_000_000_000;

test("parseRunningJobs reads the data envelope and a bare array", () => {
	const wrapped = parseRunningJobs({
		data: [
			{
				kind: "shell",
				sessionID: "ses_a",
				status: "running",
				time: { started: NOW },
			},
			{ kind: "subagent", sessionID: "ses_b", status: "running", time: { started: NOW - 1 } },
		],
	});

	assert.deepEqual(wrapped, [
		{ sessionID: "ses_a", kind: "shell", status: "running", startedAt: NOW },
		{ sessionID: "ses_b", kind: "subagent", status: "running", startedAt: NOW - 1 },
	]);

	assert.deepEqual(parseRunningJobs([{ sessionID: "ses_c", kind: "shell", status: "running" }]), [
		{ sessionID: "ses_c", kind: "shell", status: "running", startedAt: undefined },
	]);
});

test("parseRunningJobs returns undefined for malformed payloads and skips rows without an owner", () => {
	assert.equal(parseRunningJobs(undefined), undefined);
	assert.equal(parseRunningJobs(null), undefined);
	assert.equal(parseRunningJobs({ data: "nope" }), undefined);
	assert.equal(parseRunningJobs({ sessions: [] }), undefined);

	assert.deepEqual(
		parseRunningJobs({
			data: [null, "x", [], { sessionID: "  " }, { kind: "shell" }, { sessionID: "ses_ok", kind: "shell" }],
		}),
		[{ sessionID: "ses_ok", kind: "shell", status: undefined, startedAt: undefined }],
	);
});

test("countRunningJobs splits shell commands from other kinds and ignores non-running rows", () => {
	const counts = countRunningJobs(
		[
			{ sessionID: "ses_a", kind: "shell", status: "running" },
			{ sessionID: "ses_a", kind: "shell", status: "running" },
			{ sessionID: "ses_a", kind: "subagent", status: "running" },
			{ sessionID: "ses_b", kind: "video", status: "running" },
			{ sessionID: "ses_b", kind: "codemode", status: "running" },
			{ sessionID: "ses_c", kind: "shell", status: "completed" },
			{ sessionID: "ses_c", kind: "shell", status: "error" },
			{ sessionID: "ses_d", kind: "mystery", status: "running" },
		],
		NOW,
	);

	assert.deepEqual(counts.get("ses_a"), { commands: 2, jobs: 1 });
	assert.deepEqual(counts.get("ses_b"), { commands: 0, jobs: 2 });
	assert.equal(counts.has("ses_c"), false);
	assert.deepEqual(counts.get("ses_d"), { commands: 0, jobs: 1 });
});

test("image jobs count for 31 minutes and then expire; other kinds do not expire", () => {
	const counts = countRunningJobs(
		[
			{ sessionID: "ses_recent_image", kind: "image", status: "running", startedAt: NOW - IMAGE_JOB_LIFETIME_MS + 1 },
			{ sessionID: "ses_expired_image", kind: "image", status: "running", startedAt: NOW - IMAGE_JOB_LIFETIME_MS - 1 },
			{ sessionID: "ses_exact_image", kind: "image", status: "running", startedAt: NOW - IMAGE_JOB_LIFETIME_MS },
			{ sessionID: "ses_no_start_image", kind: "image", status: "running" },
			{ sessionID: "ses_old_shell", kind: "shell", status: "running", startedAt: NOW - 7 * 24 * 60 * 60_000 },
			{ sessionID: "ses_old_video", kind: "video", status: "running", startedAt: NOW - 7 * 24 * 60 * 60_000 },
		],
		NOW,
	);

	assert.deepEqual(counts.get("ses_recent_image"), { commands: 0, jobs: 1 });
	assert.equal(counts.has("ses_expired_image"), false);
	assert.deepEqual(counts.get("ses_exact_image"), { commands: 0, jobs: 1 });
	assert.deepEqual(counts.get("ses_no_start_image"), { commands: 0, jobs: 1 });
	assert.deepEqual(counts.get("ses_old_shell"), { commands: 1, jobs: 0 });
	assert.deepEqual(counts.get("ses_old_video"), { commands: 0, jobs: 1 });
});

test("nextRunningJobs keeps the previous snapshot on a failed or malformed fetch", () => {
	const previous = new Map<string, RunningJobCounts>([["ses_a", { commands: 1, jobs: 0 }]]);

	assert.equal(nextRunningJobs(previous, undefined, NOW), previous);
	assert.equal(nextRunningJobs(previous, { error: "unavailable" }, NOW), previous);
	assert.equal(nextRunningJobs(previous, { data: "bad" }, NOW), previous);

	const cleared = nextRunningJobs(previous, { data: [] }, NOW);

	assert.notEqual(cleared, previous);
	assert.equal(cleared.size, 0);
});

test("sameRunningJobs compares ids and counts", () => {
	const a = new Map<string, RunningJobCounts>([["ses_a", { commands: 1, jobs: 0 }]]);
	const same = new Map<string, RunningJobCounts>([["ses_a", { commands: 1, jobs: 0 }]]);
	const extra = new Map<string, RunningJobCounts>([
		["ses_a", { commands: 1, jobs: 0 }],
		["ses_b", { commands: 0, jobs: 1 }],
	]);
	const changed = new Map<string, RunningJobCounts>([["ses_a", { commands: 2, jobs: 0 }]]);

	assert.equal(sameRunningJobs(a, a), true);
	assert.equal(sameRunningJobs(a, same), true);
	assert.equal(sameRunningJobs(a, extra), false);
	assert.equal(sameRunningJobs(a, changed), false);
});
