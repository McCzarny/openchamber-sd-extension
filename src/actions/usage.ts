import streamDeck, {
	action,
	type DidReceiveSettingsEvent,
	type KeyAction,
	type KeyDownEvent,
	type WillAppearEvent,
	type WillDisappearEvent,
	SingletonAction,
} from "@elgato/streamdeck";
import type { OpenChamberConnection } from "../openchamber/connection.js";
import {
	meterForWindow,
	usageUnavailableMessage,
} from "../openchamber/quota.js";
import { USAGE_DEFAULTS, type UsageSettings, type UsageWindow } from "../settings.js";
import { usageImage, type UsageVisual } from "../render.js";

type Handle = {
	action: KeyAction<UsageSettings>;
	settings: UsageSettings;
};

/**
 * Shows how much of a provider quota has been used. Pressing the key forces a refresh.
 *
 * The tile can display the rolling five-hour, weekly, or monthly window; provider and window are
 * chosen in the property inspector.
 */
@action({ UUID: "ai.openchamber.streamdeck.usage" })
export class UsageAction extends SingletonAction<UsageSettings> {
	private readonly handles = new Map<string, Handle>();

	constructor(private readonly connection: OpenChamberConnection) {
		super();
	}

	override onWillAppear(ev: WillAppearEvent<UsageSettings>): void {
		if (!ev.action.isKey()) {
			return;
		}

		this.handles.set(ev.action.id, {
			action: ev.action,
			settings: ev.payload.settings,
		});

		this.syncProviders();
		void this.render(ev.action.id);
	}

	override onWillDisappear(ev: WillDisappearEvent<UsageSettings>): void {
		this.handles.delete(ev.action.id);
		this.syncProviders();
	}

	override onDidReceiveSettings(ev: DidReceiveSettingsEvent<UsageSettings>): void {
		const handle = this.handles.get(ev.action.id);

		if (handle) {
			handle.settings = ev.payload.settings;
		}

		this.syncProviders();
		void this.render(ev.action.id);
	}

	override async onKeyDown(ev: KeyDownEvent<UsageSettings>): Promise<void> {
		const provider = providerFor(ev.payload.settings);

		await this.connection.refresh();
		await this.connection.refreshUsage(provider);

		const snapshot = this.connection.usageFor(provider);
		const error = this.connection.usageErrorFor(provider);

		if (this.connection.state === "ready" && snapshot?.ok && snapshot.configured && !error) {
			await ev.action.showOk();
			return;
		}

		streamDeck.logger.error(
			`OpenChamber usage refresh failed (${provider}): ${
				error ?? usageUnavailableMessage(snapshot) ?? this.connection.error ?? "OpenChamber unavailable"
			}`,
		);
		await ev.action.showAlert();
	}

	/** Re-renders every visible usage key. */
	refresh(): void {
		for (const id of this.handles.keys()) {
			void this.render(id);
		}
	}

	private syncProviders(): void {
		this.connection.watchUsageProviders(
			[...this.handles.values()].map((handle) => providerFor(handle.settings)),
		);
	}

	private async render(id: string): Promise<void> {
		const handle = this.handles.get(id);

		if (!handle) {
			return;
		}

		await handle.action.setImage(usageImage(visual(this.connection, handle.settings)));
	}
}

function providerFor(settings: UsageSettings): string {
	const provider = typeof settings.provider === "string" ? settings.provider.trim() : "";

	return provider || USAGE_DEFAULTS.provider;
}

function windowFor(settings: UsageSettings): UsageWindow {
	const window = settings.window;

	return window === "rolling" || window === "weekly" || window === "monthly" ? window : USAGE_DEFAULTS.window;
}

function visual(connection: OpenChamberConnection, settings: UsageSettings): UsageVisual {
	const window = windowFor(settings);
	const provider = providerFor(settings);
	const snapshot = connection.usageFor(provider);
	const error = connection.usageErrorFor(provider);
	const providerLabel = snapshot?.providerName ?? provider;

	if (connection.state === "connecting") {
		return { window, provider: providerLabel, state: "loading", message: "Connecting…" };
	}

	if (connection.state !== "ready") {
		return { window, provider: providerLabel, state: "offline", message: "Start OpenChamber" };
	}

	if (error) {
		return { window, provider: providerLabel, state: "error", message: friendlyError(error) };
	}

	if (!snapshot) {
		return {
			window,
			provider: providerLabel,
			state: "loading",
			message: connection.isUsageRefreshing(provider) ? "Loading…" : "No usage data",
		};
	}

	if (!snapshot.ok || !snapshot.configured) {
		return {
			window,
			provider: providerLabel,
			state: "unavailable",
			message: usageUnavailableMessage(snapshot),
		};
	}

	const meter = meterForWindow(snapshot, window);

	if (!meter) {
		return { window, provider: providerLabel, state: "nodata", message: `No ${windowLabel(window)} data` };
	}

	return {
		window,
		provider: providerLabel,
		state: "ready",
		usedPercent: meter.usedPercent,
		remainingPercent: meter.remainingPercent,
		resetsAt: meter.resetsAt,
		resetAfterSeconds: meter.resetAfterSeconds,
		limited: meter.usedPercent >= 100,
	};
}

function windowLabel(window: UsageWindow): string {
	return window === "rolling" ? "5h window" : window;
}

function friendlyError(message: string): string {
	if (/requires authentication|HTTP 401|HTTP 403/i.test(message)) {
		return "Auth required";
	}

	if (/Could not reach|connection refused|timed out/i.test(message)) {
		return "Unavailable";
	}

	if (/HTTP 404/.test(message)) {
		return "Update OpenChamber";
	}

	return message;
}
