import test from "node:test";
import assert from "node:assert/strict";
import {
	meterForWindow,
	parseMeter,
	parseQuotaResponse,
	quotaWindow,
	resetLabel,
	resetsAfter,
	resetsIn,
	usageUnavailableMessage,
	usageWindowState,
} from "../src/openchamber/quota.js";

const RESPONSE = {
	providerId: "opencode-go",
	providerName: "OpenCode Go",
	ok: true,
	configured: true,
	usage: {
		windows: {
			"5h": {
				usedPercent: 43.038684333333336,
				remainingPercent: 56.961315666666664,
				windowSeconds: null,
				resetAfterSeconds: 8960,
				resetAt: 1_795_780_085_000,
				resetAtFormatted: "12:48 PM",
			},
			weekly: {
				usedPercent: 40.4207917,
				remainingPercent: 59.5792083,
				resetAfterSeconds: 225_675,
				resetAt: 1_795_996_800_000,
				resetAtFormatted: "Mon, Nov 30, 1:00 AM",
			},
			monthly: {
				usedPercent: 65.79305613333334,
				remainingPercent: 34.20694386666666,
				resetAfterSeconds: 1_051_886,
				resetAt: 1_796_823_011_000,
				resetAtFormatted: "Wed, Dec 9, 2:30 PM",
			},
			credits_balance: {
				usedPercent: null,
				remainingPercent: null,
				valueLabel: "$0.00",
			},
		},
	},
	fetchedAt: 1_795_771_124_434,
	accountLabel: "Default",
};

test("quotaWindow maps the rolling setting to the API's 5h window", () => {
	assert.equal(quotaWindow("rolling"), "5h");
	assert.equal(quotaWindow("weekly"), "weekly");
	assert.equal(quotaWindow("monthly"), "monthly");
});

test("parseQuotaResponse reads all windows and ignores credits_balance", () => {
	const snapshot = parseQuotaResponse(RESPONSE);

	assert.equal(snapshot?.providerId, "opencode-go");
	assert.equal(snapshot?.providerName, "OpenCode Go");
	assert.equal(snapshot?.ok, true);
	assert.equal(snapshot?.configured, true);
	assert.equal(snapshot?.windows["5h"]?.usedPercent, 43.038684333333336);
	assert.equal(snapshot?.windows["5h"]?.resetsAt, 1_795_780_085_000);
	assert.equal(snapshot?.windows.weekly?.remainingPercent, 59.5792083);
	assert.equal(snapshot?.windows.monthly?.resetAtFormatted, "Wed, Dec 9, 2:30 PM");
	assert.equal((snapshot?.windows as Record<string, unknown>).credits_balance, undefined);
});

test("parseQuotaResponse keeps a missing window missing", () => {
	const snapshot = parseQuotaResponse({
		...RESPONSE,
		usage: { windows: { "5h": RESPONSE.usage.windows["5h"], monthly: RESPONSE.usage.windows.monthly } },
	});

	assert.ok(snapshot);
	assert.equal(meterForWindow(snapshot, "rolling")?.usedPercent, 43.038684333333336);
	assert.equal(meterForWindow(snapshot, "weekly"), undefined);
	assert.equal(usageWindowState(snapshot, "weekly"), "nodata");
	assert.equal(usageWindowState(snapshot, "monthly"), "ready");
});

test("parseQuotaResponse handles unconfigured and unsupported providers", () => {
	const unsupported = parseQuotaResponse({
		providerId: "bogus",
		providerName: "bogus",
		ok: false,
		configured: false,
		usage: null,
		error: "Unsupported provider",
	});

	assert.equal(unsupported?.ok, false);
	assert.equal(unsupported?.configured, false);
	assert.equal(usageWindowState(unsupported, "rolling"), "unavailable");
	assert.equal(usageUnavailableMessage(unsupported), "Unsupported provider");
	assert.equal(usageWindowState(undefined, "rolling"), "unknown");
});

test("parseMeter rejects missing or null percentages and clamps out-of-range values", () => {
	assert.equal(parseMeter({ usedPercent: null }), undefined);
	assert.equal(parseMeter({ remainingPercent: 20 }), undefined);
	assert.equal(parseMeter("nope"), undefined);

	const clamped = parseMeter({ usedPercent: 140, remainingPercent: -10, resetAt: 0 });
	assert.equal(clamped?.usedPercent, 100);
	assert.equal(clamped?.remainingPercent, 0);
	assert.equal(clamped?.resetsAt, 0);

	const derived = parseMeter({ usedPercent: 25 });
	assert.equal(derived?.remainingPercent, 75);
});

test("parseQuotaResponse tolerates malformed payloads", () => {
	assert.equal(parseQuotaResponse(null), undefined);
	assert.equal(parseQuotaResponse("nope"), undefined);
	assert.equal(parseQuotaResponse([]), undefined);

	const empty = parseQuotaResponse({ providerId: "x", ok: true, configured: true });
	assert.deepEqual(empty?.windows, {});
	assert.equal(usageWindowState(empty, "rolling"), "nodata");
});

test("reset formatting switches between minutes, hours and days", () => {
	const now = 1_000_000_000_000;

	assert.equal(resetsIn(now + 90_000, now), "resets in 2m");
	assert.equal(resetsIn(now + 3_600_000, now), "resets in 1h");
	assert.equal(resetsIn(now + 5_400_000, now), "resets in 1h 30m");
	assert.equal(resetsIn(now + 90_000_000, now), "resets in 1d 1h");
	assert.equal(resetsIn(0, now), "reset pending");
	assert.equal(resetsIn(now - 1, now), "reset pending");
	assert.equal(resetsAfter(120, now), "resets in 2m");
	assert.equal(resetsAfter(0, now), "reset pending");
});

test("resetLabel prefers resetAt and falls back to resetAfterSeconds", () => {
	const now = 1_000_000_000_000;

	assert.equal(resetLabel({ usedPercent: 1, remainingPercent: 99, resetsAt: now + 60_000 }, now), "resets in 1m");
	assert.equal(
		resetLabel({ usedPercent: 1, remainingPercent: 99, resetsAt: 0, resetAfterSeconds: 3_600 }, now),
		"resets in 1h",
	);
	assert.equal(resetLabel({ usedPercent: 1, remainingPercent: 99, resetsAt: 0 }, now), "reset pending");
});
