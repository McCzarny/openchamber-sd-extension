import type { UsageWindow } from "../settings.js";

/** Window keys returned by OpenChamber's quota API. */
export type QuotaWindow = "5h" | "weekly" | "monthly";

/** Per-window usage meter. */
export type UsageMeter = {
	/** Share of the limit already used, clamped to 0–100. */
	readonly usedPercent: number;
	/** Share left, either from the API or derived from `usedPercent`. */
	readonly remainingPercent: number;
	/** Epoch milliseconds when the window resets, or 0 when unknown. */
	readonly resetsAt: number;
	readonly resetAfterSeconds?: number;
	readonly resetAtFormatted?: string;
};

/** A parsed `/api/quota/:providerId` response. */
export type UsageSnapshot = {
	readonly providerId: string;
	readonly providerName?: string;
	readonly ok: boolean;
	readonly configured: boolean;
	readonly windows: Partial<Record<QuotaWindow, UsageMeter>>;
	readonly error?: string;
	readonly fetchedAt?: number;
	readonly accountLabel?: string;
};

export type UsageState = "unknown" | "ready" | "nodata" | "unavailable" | "error";

export const QUOTA_WINDOW_BY_SETTING: Record<UsageWindow, QuotaWindow> = {
	rolling: "5h",
	weekly: "weekly",
	monthly: "monthly",
};

export function quotaWindow(setting: UsageWindow): QuotaWindow {
	return QUOTA_WINDOW_BY_SETTING[setting] ?? "5h";
}

/**
 * Parses a quota response. Every window is optional: providers may expose only some of them.
 * `credits_balance` and other non-window entries are ignored.
 */
export function parseQuotaResponse(payload: unknown, fallbackProviderId = "opencode-go"): UsageSnapshot | undefined {
	if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
		return undefined;
	}

	const record = payload as {
		providerId?: unknown;
		providerName?: unknown;
		ok?: unknown;
		configured?: unknown;
		usage?: unknown;
		error?: unknown;
		fetchedAt?: unknown;
		accountLabel?: unknown;
	};
	const usage =
		typeof record.usage === "object" && record.usage !== null
			? (record.usage as { windows?: unknown })
			: undefined;
	const windows =
		typeof usage?.windows === "object" && usage.windows !== null && !Array.isArray(usage.windows)
			? (usage.windows as Record<string, unknown>)
			: {};

	const parsed: Partial<Record<QuotaWindow, UsageMeter>> = {};

	for (const key of ["5h", "weekly", "monthly"] as const) {
		const meter = parseMeter(windows[key]);

		if (meter) {
			parsed[key] = meter;
		}
	}

	return {
		providerId:
			typeof record.providerId === "string" && record.providerId.trim() ? record.providerId.trim() : fallbackProviderId,
		providerName: typeof record.providerName === "string" && record.providerName.trim() ? record.providerName.trim() : undefined,
		ok: record.ok === true,
		configured: record.configured === true,
		windows: parsed,
		error: typeof record.error === "string" && record.error.trim() ? record.error.trim() : undefined,
		fetchedAt: isFiniteNumber(record.fetchedAt) ? record.fetchedAt : undefined,
		accountLabel:
			typeof record.accountLabel === "string" && record.accountLabel.trim() ? record.accountLabel.trim() : undefined,
	};
}

/** Parses one window. Missing percent fields make the window unavailable rather than zero. */
export function parseMeter(value: unknown): UsageMeter | undefined {
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		return undefined;
	}

	const record = value as {
		usedPercent?: unknown;
		remainingPercent?: unknown;
		resetAt?: unknown;
		resetsAt?: unknown;
		resetAfterSeconds?: unknown;
		resetAtFormatted?: unknown;
	};

	if (!isFiniteNumber(record.usedPercent)) {
		return undefined;
	}

	const used = clamp(record.usedPercent);
	const remaining = isFiniteNumber(record.remainingPercent) ? clamp(record.remainingPercent) : clamp(100 - used);
	const resetAt = isFiniteNumber(record.resetAt) ? record.resetAt : record.resetsAt;

	return {
		usedPercent: used,
		remainingPercent: remaining,
		resetsAt: isFiniteNumber(resetAt) && resetAt > 0 ? resetAt : 0,
		resetAfterSeconds:
			isFiniteNumber(record.resetAfterSeconds) && record.resetAfterSeconds >= 0 ? record.resetAfterSeconds : undefined,
		resetAtFormatted:
			typeof record.resetAtFormatted === "string" && record.resetAtFormatted.trim()
				? record.resetAtFormatted.trim()
				: undefined,
	};
}

export function meterForWindow(snapshot: UsageSnapshot | undefined, window: UsageWindow): UsageMeter | undefined {
	return snapshot?.windows[quotaWindow(window)];
}

/** The state of one window, once a quota response has been parsed. */
export function usageWindowState(snapshot: UsageSnapshot | undefined, window: UsageWindow): UsageState {
	if (!snapshot) {
		return "unknown";
	}

	if (!snapshot.ok || !snapshot.configured) {
		return "unavailable";
	}

	return meterForWindow(snapshot, window) ? "ready" : "nodata";
}

/** A short reason for an unavailable or empty window. */
export function usageUnavailableMessage(snapshot: UsageSnapshot | undefined): string {
	if (!snapshot) {
		return "No usage data";
	}

	if (snapshot.error) {
		return snapshot.error;
	}

	if (!snapshot.configured) {
		return "Not configured";
	}

	if (!snapshot.ok) {
		return "Unavailable";
	}

	return "No data";
}

/** Formats the time until a reset, e.g. "resets in 2h 29m". */
export function resetsIn(resetsAt: number, now = Date.now()): string {
	const remaining = resetsAt - now;

	if (!resetsAt || remaining <= 0) {
		return "reset pending";
	}

	return `resets in ${duration(remaining)}`;
}

/** Formats `resetAfterSeconds` when the API does not provide an absolute timestamp. */
export function resetsAfter(seconds: number, now = Date.now()): string {
	if (!Number.isFinite(seconds) || seconds <= 0) {
		return "reset pending";
	}

	return `resets in ${duration(seconds * 1000)}`;
}

export function resetLabel(meter: UsageMeter, now = Date.now()): string {
	if (meter.resetsAt > 0) {
		return resetsIn(meter.resetsAt, now);
	}

	if (meter.resetAfterSeconds !== undefined) {
		return resetsAfter(meter.resetAfterSeconds, now);
	}

	return "reset pending";
}

function duration(milliseconds: number): string {
	const minutes = Math.ceil(milliseconds / 60_000);

	if (minutes <= 0) {
		return "soon";
	}

	const days = Math.floor(minutes / 1_440);
	const hours = Math.floor((minutes % 1_440) / 60);
	const mins = minutes % 60;

	if (days > 0) {
		return hours > 0 ? `${days}d ${hours}h` : `${days}d`;
	}

	if (hours > 0) {
		return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
	}

	return `${mins}m`;
}

function clamp(value: number): number {
	return Math.min(100, Math.max(0, value));
}

function isFiniteNumber(value: unknown): value is number {
	return typeof value === "number" && Number.isFinite(value);
}
