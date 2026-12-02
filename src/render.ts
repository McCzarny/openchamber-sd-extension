import type { SessionStatus } from "./openchamber/status.js";
import type { UsageWindow } from "./settings.js";
import { resetsAfter, resetsIn } from "./openchamber/quota.js";

export type VisualStatus = SessionStatus | "empty" | "offline";

type Palette = {
	readonly accent: string;
	readonly label: string;
};

const PALETTE: Record<VisualStatus, Palette> = {
	running: { accent: "#3b82f6", label: "RUNNING" },
	waiting: { accent: "#f59e0b", label: "WAITING" },
	attention: { accent: "#facc15", label: "UNREAD" },
	error: { accent: "#ef4444", label: "FAILED" },
	interrupted: { accent: "#fb923c", label: "STOPPED" },
	done: { accent: "#22c55e", label: "DONE" },
	idle: { accent: "#64748b", label: "IDLE" },
	empty: { accent: "#334155", label: "NO SESSION" },
	offline: { accent: "#ef4444", label: "OFFLINE" },
};

const FONT = "SF Pro Text, Segoe UI, -apple-system, system-ui, sans-serif";
const BACKGROUND = "#151313";

export type SessionVisual = {
	readonly title: string;
	readonly subtitle?: string;
	readonly status: VisualStatus;
	/**
	 * Live subagents belonging to this session. A positive count draws the robot badge at the
	 * top-right of the key; zero/absent draws nothing (the subtitle already carries the total).
	 */
	readonly activeSubagents?: number;
};

/**
 * Geometry for the top-right subagent badge. The robot is the original 8×9.2 glyph at 2× scale, so
 * it spans 16×18.4px from y=13 (antenna tip) to y=31.4 (head bottom). The count is 11px bold.
 *
 * The status label uses {@link STATUS_LETTER_SPACING} tracking; `RUNNING` at 13px bold advances to
 * x=100.57 (39px origin + 61.57px including the 6 inter-glyph gaps; its true ink ends at 99.93).
 * The widest two-digit count is `88`, not `99`, because `8` is the widest digit: 15.39px at 11px
 * bold. With the 8px right inset and 2px icon/count gap the robot's left edge is x=102.61 for that
 * count, leaving 2.03px clearance by the conservative advance measurement (2.68px by ink). The
 * more common `99` leaves 2.26px. Three-digit counts are capped at `99`.
 */
export const SUBAGENT_BADGE = {
	/** Right edge of the badge, 8px from the key's right edge. */
	rightEdge: 136,
	robotY: 13,
	robotWidth: 16,
	robotHeight: 18.4,
	gap: 2,
	countFontSize: 11,
	countBaselineY: 29.5,
	maxCount: 99,
	/** Right edge of the longest status label that can appear beside the badge, advance width. */
	statusLabelMaxRight: 100.573,
} as const;

/**
 * Status-label tracking, tightened from 1.4px so `RUNNING` clears a two-digit count at the 2×
 * badge size. At the intended 0.4px it overlaps the robot by 0.5px; −0.13px is the smallest
 * 0.01px step that clears the widest count (`88`) by 2px even with the conservative advance-width
 * measurement (true ink clearance is 2.68px).
 */
const STATUS_LETTER_SPACING = -0.13;

/** Measured advances for 0–9 at 11px bold SF, used to right-align the mixed-width count digits. */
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
const FALLBACK_DIGIT_WIDTH = 7.697;

/** The badge numeral, or undefined when there is nothing to show. Caps at 99. */
export function subagentBadgeCount(active: number | undefined): string | undefined {
	if (active === undefined || !Number.isFinite(active) || active <= 0) {
		return undefined;
	}

	return String(Math.min(Math.trunc(active), SUBAGENT_BADGE.maxCount));
}

export type SubagentBadgeGeometry = {
	readonly count: string;
	readonly countWidth: number;
	readonly countLeft: number;
	readonly countRight: number;
	readonly robotX: number;
	readonly robotRight: number;
};

/**
 * Right-aligns the robot-plus-count group at {@link SUBAGENT_BADGE.rightEdge}. The widest count
 * (`88`) puts the robot's left edge at 102.61, leaving 2.03px clearance from `RUNNING`; `99` drops
 * it at 102.83 and leaves 2.26px. A three-digit count is capped to `99` and therefore uses the
 * `99` slot.
 */
export function subagentBadgeGeometry(active: number | undefined): SubagentBadgeGeometry | undefined {
	const count = subagentBadgeCount(active);

	if (!count) {
		return undefined;
	}

	const countWidth = [...count].reduce(
		(sum, digit) => sum + (DIGIT_WIDTH[digit] ?? FALLBACK_DIGIT_WIDTH),
		0,
	);
	const countRight = SUBAGENT_BADGE.rightEdge;
	const countLeft = countRight - countWidth;
	const robotRight = countLeft - SUBAGENT_BADGE.gap;
	const robotX = robotRight - SUBAGENT_BADGE.robotWidth;

	return { count, countWidth, countLeft, countRight, robotX, robotRight };
}

/** Renders a session key as an SVG data URL. */
export function sessionImage(visual: SessionVisual): string {
	const palette = PALETTE[visual.status];
	const lines = wrap(visual.title, 11, 3);
	const isPlaceholder = visual.status === "empty" || visual.status === "offline";

	const title = lines
		.map(
			(line, index) =>
				`<text x="26" y="${64 + index * 24}" font-family="${FONT}" font-size="19" font-weight="700" fill="#faf7f2">${escapeXml(line)}</text>`,
		)
		.join("");

	const subtitle =
		!isPlaceholder && visual.subtitle
			? `<text x="26" y="132" font-family="${FONT}" font-size="11" font-weight="500" fill="#a8a29e">${escapeXml(truncate(visual.subtitle, 24))}</text>`
			: "";

	const badge = isPlaceholder ? "" : subagentBadge(visual.activeSubagents);

	const body = isPlaceholder
		? `<text x="72" y="88" text-anchor="middle" font-family="${FONT}" font-size="14" font-weight="600" fill="#a8a29e">${escapeXml(truncate(visual.subtitle ?? palette.label, 18))}</text>`
		: title;

	const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="144" height="144" viewBox="0 0 144 144">
	<defs><clipPath id="key"><rect width="144" height="144" rx="16" /></clipPath></defs>
	<rect width="144" height="144" rx="16" fill="${BACKGROUND}" />
	<rect x="0.5" y="0.5" width="143" height="143" rx="15.5" fill="none" stroke="#ffffff" stroke-opacity="0.07" />
	<g clip-path="url(#key)"><rect x="0" y="0" width="12" height="144" fill="${palette.accent}" /></g>
	<circle cx="27" cy="26" r="5" fill="${palette.accent}" />
	<text x="39" y="31" font-family="${FONT}" font-size="13" font-weight="700" letter-spacing="${STATUS_LETTER_SPACING}" fill="${palette.accent}">${escapeXml(palette.label)}</text>
	${badge}
	${body}
	${subtitle}
</svg>`;

	return toDataUrl(svg);
}

/**
 * Top-right robot plus active-subagent count. The robot is the original filled silhouette at 2×
 * scale: antenna and tip, rounded-square head, notch ears, and two diamond eyes cut out in the key
 * background. The count is right-anchored at {@link SUBAGENT_BADGE.rightEdge}; the robot keeps its
 * 2px gap to the count, so only its x shifts as the count's width changes. The glyph itself never
 * rescales between one- and two-digit counts.
 */
function subagentBadge(active: number | undefined): string {
	const geometry = subagentBadgeGeometry(active);

	if (!geometry) {
		return "";
	}

	return `<g class="subagent-badge">
	<g class="subagent-robot" transform="translate(${round(geometry.robotX)} ${SUBAGENT_BADGE.robotY}) scale(2)">
		<g fill="#a8a29e">
			<rect x="3.6" y="2.2" width="0.8" height="2.2" rx="0.4" />
			<circle cx="4" cy="0.9" r="0.9" />
			<rect x="0.5" y="2.6" width="7" height="6.6" rx="2" />
			<rect x="0" y="4.6" width="0.8" height="2.4" rx="0.4" />
			<rect x="7.2" y="4.6" width="0.8" height="2.4" rx="0.4" />
		</g>
		<g fill="${BACKGROUND}">
			<path d="M2.6 5.1 3.6 6.1 2.6 7.1 1.6 6.1Z" />
			<path d="M5.4 5.1 6.4 6.1 5.4 7.1 4.4 6.1Z" />
		</g>
	</g>
	<text class="subagent-count" x="${SUBAGENT_BADGE.rightEdge}" y="${SUBAGENT_BADGE.countBaselineY}" text-anchor="end" font-family="${FONT}" font-size="${SUBAGENT_BADGE.countFontSize}" font-weight="700" fill="#a8a29e">${geometry.count}</text>
</g>`;
}

/** Keeps the generated SVG compact while preserving sub-pixel placement. */
function round(value: number): number {
	return Math.round(value * 100) / 100;
}

export type UsageVisualState = "ready" | "loading" | "offline" | "nodata" | "unavailable" | "error";

export type UsageVisual = {
	readonly window: UsageWindow;
	readonly provider?: string;
	readonly state: UsageVisualState;
	readonly usedPercent?: number;
	readonly remainingPercent?: number;
	readonly resetsAt?: number;
	readonly resetAfterSeconds?: number;
	readonly limited?: boolean;
	readonly message?: string;
};

const WINDOW_TAG: Record<UsageWindow, string> = {
	rolling: "5H",
	weekly: "WEEK",
	monthly: "MONTH",
};

/** Renders a usage key as an SVG data URL. */
export function usageImage(visual: UsageVisual): string {
	const ready = visual.state === "ready";
	const used = ready ? clamp(visual.usedPercent ?? 0) : 0;
	const remaining = ready ? clamp(visual.remainingPercent ?? 100 - used) : 0;
	const accent = ready ? usageAccent(used, visual.limited === true) : usageStateAccent(visual.state);
	const tag = providerTag(visual.provider);
	const label = ready
		? `${tag} · ${WINDOW_TAG[visual.window]}`
		: visual.state === "offline"
			? "OFFLINE"
			: visual.state === "loading"
				? "OPENCHAMBER"
				: `${tag} · ${WINDOW_TAG[visual.window]}`;
	const value = ready ? `${Math.round(used)}%` : "—";
	const filled = Math.max(used > 0 ? 3 : 0, Math.round((92 * used) / 100));
	const bar = ready
		? `<rect x="26" y="103" width="92" height="6" rx="3" fill="#2a2624" />
	<rect x="26" y="103" width="${filled}" height="6" rx="3" fill="${accent}" />`
		: "";
	const valueMarkup = ready
		? `<text x="72" y="88" text-anchor="middle" font-family="${FONT}" font-size="46" font-weight="800" fill="#faf7f2">${escapeXml(value)}</text>`
		: "";
	const detail = ready
		? `<text x="72" y="122" text-anchor="middle" font-family="${FONT}" font-size="11" font-weight="600" fill="#d6d3d1">${escapeXml(
				`${Math.round(remaining)}% left`,
			)}</text>
	<text x="72" y="136" text-anchor="middle" font-family="${FONT}" font-size="10" font-weight="500" fill="#a8a29e">${escapeXml(
				visual.limited ? "Limit reached" : resetText(visual),
			)}</text>`
		: messageBlock(visual.message ?? "No data");

	const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="144" height="144" viewBox="0 0 144 144">
	<defs><clipPath id="key"><rect width="144" height="144" rx="16" /></clipPath></defs>
	<rect width="144" height="144" rx="16" fill="${BACKGROUND}" />
	<rect x="0.5" y="0.5" width="143" height="143" rx="15.5" fill="none" stroke="#ffffff" stroke-opacity="0.07" />
	<g clip-path="url(#key)"><rect x="0" y="0" width="12" height="144" fill="${accent}" /></g>
	<circle cx="27" cy="26" r="5" fill="${accent}" />
	<text x="39" y="31" font-family="${FONT}" font-size="12" font-weight="700" letter-spacing="1.1" fill="${accent}">${escapeXml(truncate(label, 16))}</text>
	${valueMarkup}
	${bar}
	${detail}
</svg>`;

	return toDataUrl(svg);
}

/** Provider tag for the key, e.g. "OpenCode Go" → "GO", "GitHub Copilot" → "COPILOT". */
export function providerTag(provider: string | undefined): string {
	const source = provider?.trim() || "USAGE";
	const words = source.split(/[^A-Za-z0-9]+/).filter(Boolean);
	const tag = (words[words.length - 1] ?? source).toUpperCase();

	return truncate(tag, 7);
}

function messageBlock(message: string): string {
	const lines = wrap(message, 20, 2);

	return lines
		.map(
			(line, index) =>
				`<text x="72" y="${index === 0 ? 82 : 102}" text-anchor="middle" font-family="${FONT}" font-size="12" font-weight="500" fill="#a8a29e">${escapeXml(line)}</text>`,
		)
		.join("");
}

function resetText(visual: UsageVisual): string {
	if (visual.resetsAt && visual.resetsAt > 0) {
		return resetsIn(visual.resetsAt);
	}

	if (visual.resetAfterSeconds !== undefined) {
		return resetsAfter(visual.resetAfterSeconds);
	}

	return "reset pending";
}

function usageAccent(percent: number, limited: boolean): string {
	if (limited || percent >= 90) {
		return "#ef4444";
	}

	if (percent >= 70) {
		return "#f59e0b";
	}

	return "#edb449";
}

function usageStateAccent(state: UsageVisualState): string {
	if (state === "offline" || state === "error") {
		return "#ef4444";
	}

	return "#64748b";
}

function clamp(value: number): number {
	return Math.min(100, Math.max(0, value));
}

function toDataUrl(svg: string): string {
	return `data:image/svg+xml,${encodeURIComponent(svg.replace(/\n\s*/g, ""))}`;
}

/** Wraps text into at most `maxLines` lines of `maxChars` characters. */
function wrap(text: string, maxChars: number, maxLines: number): string[] {
	const words = text.split(/\s+/).filter(Boolean);
	const lines: string[] = [];
	let current = "";

	const flush = () => {
		if (current) {
			lines.push(current);
			current = "";
		}
	};

	for (const raw of words) {
		let word = raw;

		// Break words that cannot fit on a single line.
		while (word.length > maxChars) {
			flush();
			lines.push(`${word.slice(0, maxChars - 1)}…`);
			word = word.slice(maxChars - 1);

			if (lines.length >= maxLines) {
				return lines.slice(0, maxLines);
			}
		}

		if (!current) {
			current = word;
		} else if (current.length + 1 + word.length <= maxChars) {
			current += ` ${word}`;
		} else {
			flush();
			current = word;
		}

		if (lines.length >= maxLines) {
			current = "";
			break;
		}
	}

	flush();

	return lines.slice(0, maxLines);
}

function truncate(text: string, maxChars: number): string {
	return text.length <= maxChars ? text : `${text.slice(0, maxChars - 1)}…`;
}

function escapeXml(value: string): string {
	return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
