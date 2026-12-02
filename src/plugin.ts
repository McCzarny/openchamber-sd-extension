import streamDeck from "@elgato/streamdeck";
import { SessionAction } from "./actions/session.js";
import { UsageAction } from "./actions/usage.js";
import { OpenChamberConnection } from "./openchamber/connection.js";
import type { GlobalSettings } from "./settings.js";

const connection = new OpenChamberConnection();
const sessionAction = new SessionAction(connection);
const usageAction = new UsageAction(connection);

streamDeck.actions.registerAction(sessionAction);
streamDeck.actions.registerAction(usageAction);

let lastSessionsSignature: string | undefined;
let lastUsageSignature: string | undefined;

// Serve session data to the property inspector (dropdown + status line).
function publishSessions(force = false): void {
	const payload = {
		event: "sessions",
		state: connection.state,
		url: connection.url,
		version: connection.version,
		error: connection.error,
		sessions: connection.sessions.map((session) => ({
			id: session.id,
			parentID: session.parentID,
			title: session.title,
			folder: session.folder,
			agent: session.agent,
			status: session.status,
			active: session.active,
			pending: session.pending,
			subagents: session.subagents,
			contextTokens: session.contextTokens,
		})),
	};
	const signature = JSON.stringify(payload);

	if (!force && signature === lastSessionsSignature) {
		return;
	}

	lastSessionsSignature = signature;
	void streamDeck.ui.sendToPropertyInspector(payload);
}

// Serve quota data to the usage property inspector. Only send when something changed, because the
// connection also emits on every session poll.
function publishUsage(force = false): void {
	const payload = {
		event: "usage",
		state: connection.state,
		url: connection.url,
		error: connection.error,
		providers: [...connection.providers],
		usage: Object.fromEntries(
			connection.usageEntries().map((entry) => [
				entry.providerId,
				{ snapshot: entry.snapshot, error: entry.error },
			]),
		),
	};
	const signature = JSON.stringify(payload);

	if (!force && signature === lastUsageSignature) {
		return;
	}

	lastUsageSignature = signature;
	void streamDeck.ui.sendToPropertyInspector(payload);
}

// Re-render keys whenever the connection state, sessions, or quota change.
connection.on(() => {
	sessionAction.refresh();
	usageAction.refresh();
	publishSessions();
	publishUsage();
});

streamDeck.ui.onDidAppear(() => {
	publishSessions(true);
	publishUsage(true);
});

streamDeck.ui.onSendToPlugin((ev) => {
	const payload = ev.payload as { event?: string; baseUrl?: string } | undefined;

	switch (payload?.event) {
		case "getSessions":
			publishSessions(true);
			break;
		case "getUsage":
			publishUsage(true);
			break;
		case "setBaseUrl":
			connection.setBaseUrl(payload.baseUrl);
			break;
	}
});

streamDeck.settings.onDidReceiveGlobalSettings((ev) => {
	const settings = ev.settings as GlobalSettings;

	connection.setBaseUrl(settings.baseUrl);
});

await streamDeck.connect();

try {
	const settings = await streamDeck.settings.getGlobalSettings<GlobalSettings>();

	connection.setBaseUrl(settings.baseUrl);
} catch {
	// No saved global settings yet.
}

connection.start();
