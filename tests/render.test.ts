import test from "node:test";
import assert from "node:assert/strict";
import { SUBAGENT_BADGE, sessionImage, subagentBadgeCount, subagentBadgeGeometry } from "../src/render.js";

/**
 * Advance widths for the status label at 13px bold and −0.13px tracking, including the 6
 * inter-glyph gaps but not the trailing gap (system SF, `NSFont.systemFont(ofSize: 13,
 * weight: .bold)`): the label starts at x=39, so `39 + width` is a conservative right edge that
 * sits 0.65px beyond the last glyph's ink. `RUNNING` is the widest at 61.573px.
 */
const STATUS_LABEL_WIDTH: Record<string, number> = {
	running: 61.573,
	waiting: 58.0564,
	attention: 54.9778,
	error: 45.7198,
	interrupted: 61.5794,
	done: 36.9219,
	idle: 28.5843,
};

/** Measured digit advances at 11px bold SF, used to right-align mixed-width counts. */
const DIGIT_WIDTH: Record<string, number> = {
	"0": 7.595,
	"1": 5.693,
	"2": 7.138,
	"3": 7.423,
	"4": 7.622,
	"5": 7.361,
	"6": 7.584,
	"7": 6.714,
	"8": 7.697,
	"9": 7.584,
};

function svgOf(image: string): string {
	const prefix = "data:image/svg+xml,";

	assert.ok(image.startsWith(prefix), "sessionImage returns an SVG data URL");

	return decodeURIComponent(image.slice(prefix.length));
}

function countOf(svg: string): string | undefined {
	return /<text class="subagent-count"[^>]*>([^<]*)<\/text>/.exec(svg)?.[1];
}

function subtitleOf(svg: string): string | undefined {
	return /<text x="26" y="132"[^>]*>([^<]*)<\/text>/.exec(svg)?.[1];
}

test("a positive active count draws the vector robot badge and its numeral", () => {
	const svg = svgOf(
		sessionImage({ title: "Build", status: "running", subtitle: "2/8 running · exo-fist", activeSubagents: 2 }),
	);

	assert.match(svg, /<g class="subagent-badge">/);
	const geometry = subagentBadgeGeometry(2)!;
	const robotX = Math.round(geometry.robotX * 100) / 100;
	// 2× scale: the glyph is translated to the badge slot and scaled as a whole.
	assert.match(
		svg,
		new RegExp(`<g class="subagent-robot" transform="translate\\(${robotX} 13\\) scale\\(2\\)">`),
	);
	// Antenna tip, head, and both ears are vector shapes, not an emoji.
	assert.match(svg, /<circle cx="4" cy="0\.9" r="0\.9" \/>/);
	assert.match(svg, /<rect x="0\.5" y="2\.6" width="7" height="6\.6" rx="2" \/>/);
	assert.match(svg, /<rect x="0" y="4\.6" width="0\.8" height="2\.4" rx="0\.4" \/>/);
	assert.match(svg, /<rect x="7\.2" y="4\.6" width="0\.8" height="2\.4" rx="0\.4" \/>/);
	// Two diamond eyes cut out in the key background.
	assert.equal((svg.match(/<path d="M[0-9.]+ 5\.1/g) ?? []).length, 2);
	assert.equal(countOf(svg), "2");
});

test("the badge is 2×, uses an 11px count, and does not rescale between digit counts", () => {
	assert.equal(SUBAGENT_BADGE.robotWidth, 16);
	assert.equal(SUBAGENT_BADGE.robotHeight, 18.4);
	assert.equal(SUBAGENT_BADGE.robotY, 13);
	assert.equal(SUBAGENT_BADGE.countFontSize, 11);
	assert.equal(SUBAGENT_BADGE.countBaselineY, 29.5);

	const one = svgOf(sessionImage({ title: "Build", status: "running", activeSubagents: 1 }));
	const two = svgOf(sessionImage({ title: "Build", status: "running", activeSubagents: 12 }));
	const capped = svgOf(sessionImage({ title: "Build", status: "running", activeSubagents: 128 }));

	for (const svg of [one, two, capped]) {
		assert.match(svg, /<g class="subagent-robot" transform="translate\([0-9.]+ 13\) scale\(2\)">/);
		assert.match(
			svg,
			/<text class="subagent-count" x="136" y="29\.5"[^>]*font-size="11"[^>]*font-weight="700"/,
		);
		// The status label keeps its 13px bold size; only its tracking is tightened.
		assert.match(svg, /font-size="13" font-weight="700" letter-spacing="-0\.13"/);
	}

	// The glyph never rescales; only the robot's x moves as the right-anchored count widens.
	assert.notEqual(subagentBadgeGeometry(1)!.robotX, subagentBadgeGeometry(12)!.robotX);
	assert.equal(countOf(two), "12");
	assert.equal(countOf(capped), "99");
});

test("zero or absent active subagents draw nothing, not a dimmed robot or a 0", () => {
	for (const activeSubagents of [0, undefined]) {
		const svg = svgOf(sessionImage({ title: "Build", status: "idle", subtitle: "8 agents", activeSubagents }));

		assert.doesNotMatch(svg, /subagent-badge/);
		assert.doesNotMatch(svg, /subagent-robot/);
		assert.doesNotMatch(svg, /subagent-count/);
	}
});

test("the badge count renders 1, 2 and 3 digits and caps at 99", () => {
	assert.equal(subagentBadgeCount(1), "1");
	assert.equal(subagentBadgeCount(7), "7");
	assert.equal(subagentBadgeCount(42), "42");
	assert.equal(subagentBadgeCount(99), "99");
	assert.equal(subagentBadgeCount(100), "99");
	assert.equal(subagentBadgeCount(128), "99");
	assert.equal(subagentBadgeCount(0), undefined);
	assert.equal(subagentBadgeCount(-3), undefined);
	assert.equal(subagentBadgeCount(Number.NaN), undefined);

	for (const [active, expected] of [
		[7, "7"],
		[42, "42"],
		[128, "99"],
	] as const) {
		const svg = svgOf(sessionImage({ title: "Build", status: "running", activeSubagents: active }));

		assert.equal(countOf(svg), expected);
	}
});

test("the badge clears every status label, including RUNNING/STOPPED", () => {
	const labelRight = 39 + Math.max(...Object.values(STATUS_LABEL_WIDTH));

	assert.ok(Math.abs(labelRight - SUBAGENT_BADGE.statusLabelMaxRight) < 0.01);
	assert.equal(144 - SUBAGENT_BADGE.rightEdge, 8);

	// Right-aligned group: one-, two-, and three-digit counts (the latter capped to `99`).
	for (const [active, expected] of [
		[7, "7"],
		[42, "42"],
		[88, "88"],
		[128, "99"],
	] as const) {
		const geometry = subagentBadgeGeometry(active)!;

		assert.equal(geometry.count, expected);
		assert.equal(geometry.countWidth, [...expected].reduce((sum, digit) => sum + DIGIT_WIDTH[digit], 0));
		assert.equal(geometry.countRight, SUBAGENT_BADGE.rightEdge);
		assert.equal(geometry.robotX + SUBAGENT_BADGE.robotWidth, geometry.robotRight);
		assert.equal(geometry.countLeft - geometry.robotRight, SUBAGENT_BADGE.gap);
		assert.ok(geometry.countRight <= SUBAGENT_BADGE.rightEdge);
		assert.ok(geometry.robotX - SUBAGENT_BADGE.statusLabelMaxRight >= 2);
	}

	// The band runs from the antenna tip (13) to the head bottom (31.4), inside the status row and
	// well above the first title line's cap top (~50.4).
	assert.ok(SUBAGENT_BADGE.robotY >= 13);
	assert.ok(SUBAGENT_BADGE.robotY + SUBAGENT_BADGE.robotHeight <= 31.4);
	assert.ok(SUBAGENT_BADGE.countBaselineY <= 31);
	assert.ok(SUBAGENT_BADGE.robotY + SUBAGENT_BADGE.robotHeight <= 50.4);
});

test("the widest two-digit count clears RUNNING by at least 2px", () => {
	const runningRight = 39 + STATUS_LABEL_WIDTH.running;
	const one = subagentBadgeGeometry(1)!;
	const twelve = subagentBadgeGeometry(12)!;
	const eightyEight = subagentBadgeGeometry(88)!;
	const ninetyNine = subagentBadgeGeometry(99)!;

	assert.equal(ninetyNine.countWidth, 15.168);
	assert.equal(eightyEight.countWidth, 15.394);
	assert.ok(ninetyNine.robotX - runningRight >= 2, `99 clears by ${ninetyNine.robotX - runningRight}`);
	assert.ok(eightyEight.robotX - runningRight >= 2, `88 clears by ${eightyEight.robotX - runningRight}`);
	assert.ok(one.robotX - runningRight > twelve.robotX - runningRight);
});

test("every status with the widest two-digit count leaves the badge room", () => {
	const geometry = subagentBadgeGeometry(88)!;

	for (const status of ["running", "waiting", "attention", "error", "interrupted", "done", "idle"] as const) {
		const right = 39 + STATUS_LABEL_WIDTH[status];

		assert.ok(geometry.robotX - right >= 2, `${status} label ends at ${right}`);
	}
});

test("the subtitle is unchanged by the badge", () => {
	const withBadge = svgOf(
		sessionImage({ title: "Build", status: "running", subtitle: "2/8 running · exo-fist", activeSubagents: 2 }),
	);
	const withoutBadge = svgOf(
		sessionImage({ title: "Build", status: "running", subtitle: "2/8 running · exo-fist" }),
	);

	assert.equal(subtitleOf(withBadge), "2/8 running · exo-fist");
	assert.equal(subtitleOf(withBadge), subtitleOf(withoutBadge));

	// Long subtitles still truncate exactly as before.
	const long = "1 command · 10 agents and more";
	assert.equal(
		subtitleOf(svgOf(sessionImage({ title: "Build", status: "running", subtitle: long, activeSubagents: 1 }))),
		"1 command · 10 agents a…",
	);
});

test("placeholder, empty and offline keys never draw the badge", () => {
	for (const status of ["empty", "offline"] as const) {
		const svg = svgOf(
			sessionImage({ title: "", status, subtitle: "No session in this slot", activeSubagents: 3 }),
		);

		assert.doesNotMatch(svg, /subagent-badge/);
		assert.doesNotMatch(svg, /subagent-count/);
	}
});
