/* global SDPIComponents */
(function () {
	const client = SDPIComponents.streamDeckClient;

	const statusEl = document.getElementById("status");
	const modeEl = document.getElementById("mode");
	const sessionEl = document.getElementById("session");
	const slotModeEl = document.getElementById("slotMode");
	const orderEl = document.getElementById("order");
	const showSubagentsEl = document.getElementById("showSubagents");
	const pressActionEl = document.getElementById("pressAction");
	const pressHintEl = document.getElementById("press-hint");
	const baseUrlEl = document.getElementById("baseUrl");
	const autoFields = document.getElementById("auto-fields");
	const pinnedFields = document.getElementById("pinned-fields");
	const manualSlot = document.getElementById("manual-slot");
	const positionHint = document.getElementById("position-hint");

	let settings = {};
	let sessions = [];
	let baseUrlTouched = false;
	let baseUrlTimer;

	function showSubagents() {
		return settings.showSubagents === true || settings.showSubagents === "true";
	}

	function refreshMode() {
		const pinned = (settings.mode ?? "auto") === "pinned";
		const manual = (settings.slotMode ?? "position") === "number";
		const press = settings.pressAction ?? "open";

		autoFields.classList.toggle("hidden", pinned);
		pinnedFields.classList.toggle("hidden", !pinned);
		manualSlot.classList.toggle("hidden", !manual);
		positionHint.classList.toggle("hidden", manual);
		pressHintEl.textContent =
			press === "open"
				? "Opening focuses the session in the desktop app and marks it viewed."
				: "The key only refreshes; it never opens OpenChamber.";
	}

	function refreshStatus(payload) {
		const state = payload.state ?? "connecting";

		statusEl.dataset.state = state;

		if (state === "ready") {
			const parts = ["Connected"];

			if (payload.version) {
				parts.push(`OpenChamber ${payload.version}`);
			}

			if (payload.url) {
				try {
					parts.push(new URL(payload.url).host);
				} catch {
					parts.push(payload.url);
				}
			}

			statusEl.textContent = parts.join(" · ");
		} else if (state === "error") {
			statusEl.textContent = payload.error ? `Unavailable · ${payload.error}` : "OpenChamber unavailable";
		} else {
			statusEl.textContent = "Connecting to OpenChamber…";
		}
	}

	function refreshSessions(next) {
		sessions = Array.isArray(next) ? next : [];

		const current = settings.sessionID ?? "";
		const visible = showSubagents() ? sessions : sessions.filter((session) => !session.parentID);
		sessionEl.textContent = "";

		if (visible.length === 0) {
			const option = document.createElement("option");
			option.value = "";
			option.textContent = sessions.length > 0 ? "No top-level sessions" : "No sessions found";
			sessionEl.append(option);

			if (current && !visible.some((session) => session.id === current)) {
				addCurrentOption(current, sessions.find((session) => session.id === current));
			}

			sessionEl.value = current;
			return;
		}

		if (current && !visible.some((session) => session.id === current)) {
			addCurrentOption(current, sessions.find((session) => session.id === current));
		}

		for (const session of visible) {
			const option = document.createElement("option");
			const folder = session.folder ? ` · ${session.folder}` : "";
			const agents =
				session.subagents && session.subagents.total > 0
					? ` · ${session.subagents.active > 0 ? `${session.subagents.active}/` : ""}${session.subagents.total} agents`
					: "";
			option.value = session.id;
			option.textContent = `${session.title || "(untitled)"}${folder}${agents} (${session.status})`;
			sessionEl.append(option);
		}

		sessionEl.value = current;
	}

	function addCurrentOption(current, known) {
		const option = document.createElement("option");
		option.value = current;
		option.textContent =
			known && known.parentID && !showSubagents() ? "Subagent hidden (current)" : "Session not found (current)";
		sessionEl.append(option);
	}

	function applySettings(next) {
		settings = next ?? {};
		refreshMode();
		refreshSessions(sessions);
	}

	function bindValue(element, onChange) {
		if (!element) {
			return;
		}

		const handler = () => onChange(element.value);

		// sdpi-components emit a non-bubbling "valuechange"; native elements emit "change".
		element.addEventListener("valuechange", handler);
		element.addEventListener("change", handler);
	}

	bindValue(modeEl, (value) => {
		settings = { ...settings, mode: value };
		refreshMode();
	});

	bindValue(slotModeEl, (value) => {
		settings = { ...settings, slotMode: value };
		refreshMode();
	});

	bindValue(orderEl, (value) => {
		settings = { ...settings, order: value };
	});

	bindValue(pressActionEl, (value) => {
		settings = { ...settings, pressAction: value };
		refreshMode();
	});

	function saveShowSubagents() {
		const value = showSubagentsEl.value === true || showSubagentsEl.value === "true";
		settings = { ...settings, showSubagents: value };
		refreshSessions(sessions);
		client.setSettings(settings);
	}

	showSubagentsEl.addEventListener("valuechange", saveShowSubagents);
	showSubagentsEl.addEventListener("change", saveShowSubagents);

	sessionEl.addEventListener("change", () => {
		settings = { ...settings, sessionID: sessionEl.value };
		client.setSettings(settings);
	});

	function saveBaseUrl() {
		clearTimeout(baseUrlTimer);

		baseUrlTimer = setTimeout(async () => {
			const value = baseUrlEl.value.trim();

			try {
				const current = await client.getGlobalSettings();
				const next = { ...(current ?? {}) };

				if (value) {
					next.baseUrl = value;
				} else {
					delete next.baseUrl;
				}

				await client.setGlobalSettings(next);
				client.send("sendToPlugin", { event: "setBaseUrl", baseUrl: value });
			} catch {
				// The plugin also receives the global settings change; this message is just faster.
			}
		}, 600);
	}

	baseUrlEl.addEventListener("valuechange", () => {
		baseUrlTouched = true;
		saveBaseUrl();
	});
	baseUrlEl.addEventListener("change", () => {
		baseUrlTouched = true;
		saveBaseUrl();
	});

	client.didReceiveSettings.subscribe((event) => applySettings(event.payload.settings));
	client.sendToPropertyInspector.subscribe((event) => {
		const payload = event.payload;

		if (!payload || payload.event !== "sessions") {
			return;
		}

		refreshStatus(payload);
		refreshSessions(payload.sessions);
	});

	(async function () {
		const result = await client.getSettings();
		applySettings(result.settings);

		try {
			const globals = await client.getGlobalSettings();

			if (!baseUrlTouched) {
				baseUrlEl.value = globals?.baseUrl ?? "";
			}
		} catch {
			// Global settings are optional; auto-discovery is the default.
		}

		// Ask the plugin for the current session list; it also pushes on appear.
		client.send("sendToPlugin", { event: "getSessions" });
	})();
})();
