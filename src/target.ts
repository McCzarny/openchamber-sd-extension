import { orderSessions, type SessionView } from "./openchamber/status.js";
import { DEFAULTS, type SessionSettings } from "./settings.js";

/** A session is considered live while it is running or waiting on the user. */
export function isLive(session: SessionView): boolean {
	return session.status === "running" || session.status === "waiting";
}

function showSubagents(settings: SessionSettings): boolean {
	return settings.showSubagents ?? DEFAULTS.showSubagents;
}

function prioritizeWaiting(settings: SessionSettings): boolean {
	return settings.prioritizeWaiting ?? DEFAULTS.prioritizeWaiting;
}

/**
 * Sessions a slot-mode key is allowed to display, in the key's order. Subagent sessions are hidden by
 * default so they do not consume slots or appear as separate keys; their parent key carries the
 * counts instead. The order is applied after filtering, so hiding children never reorders the
 * sessions that remain and slot N is always the Nth visible session.
 *
 * "Needs input first" (on by default) is the last step: sessions with a waiting status, or a parent
 * whose hidden child is waiting, form the first tier. Inside each tier the chosen
 * last-user-message/stable/activity order and its id tiebreak are preserved, so only entering or
 * leaving the waiting tier moves a key.
 */
export function candidates(sessions: SessionView[], settings: SessionSettings): SessionView[] {
	const visible = showSubagents(settings) ? sessions : sessions.filter((session) => session.parentID === undefined);
	const scope = settings.scope ?? DEFAULTS.scope;
	const scoped = scope === "all" ? visible : visible.filter(isLive);

	return orderSessions(scoped, settings.order ?? DEFAULTS.order, prioritizeWaiting(settings));
}

/** Resolves the session a key should currently represent, if any. A pinned session never depends on order. */
export function resolveTarget(sessions: SessionView[], settings: SessionSettings): SessionView | undefined {
	if ((settings.mode ?? "auto") === "pinned") {
		if (!settings.sessionID) {
			return undefined;
		}

		const pinned = sessions.find((session) => session.id === settings.sessionID);

		if (!pinned || (!showSubagents(settings) && pinned.parentID !== undefined)) {
			return undefined;
		}

		return pinned;
	}

	const slot = Math.max(0, Math.trunc(Number(settings.slot ?? 0)) || 0);

	return candidates(sessions, settings)[slot];
}

/** A short label describing why a key has no session to show. */
export function emptyReason(settings: SessionSettings, sessions: readonly SessionView[] = []): string {
	if ((settings.mode ?? "auto") === "pinned") {
		if (!settings.sessionID) {
			return "Choose a session";
		}

		const pinned = sessions.find((session) => session.id === settings.sessionID);

		if (pinned?.parentID !== undefined && !showSubagents(settings)) {
			return "Subagent hidden";
		}

		return "Session not found";
	}

	return (settings.scope ?? DEFAULTS.scope) === "active" ? "No active session" : "No sessions";
}
