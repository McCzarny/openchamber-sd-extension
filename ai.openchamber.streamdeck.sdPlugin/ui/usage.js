/* global SDPIComponents */
(function () {
	const client = SDPIComponents.streamDeckClient;

	const statusEl = document.getElementById("status");
	const providerEl = document.getElementById("provider");
	const windowEl = document.getElementById("window");
	const providersEl = document.getElementById("providers");
	const baseUrlEl = document.getElementById("baseUrl");

	let settings = {};
	let lastPayload;
	let baseUrlTouched = false;
	let baseUrlTimer;

	const WINDOW_LABEL = { rolling: "5h", weekly: "week", monthly: "month" };

	function provider() {
		return (settings.provider ?? "").trim() || "opencode-go";
	}

	function windowKey() {
		return settings.window ?? "rolling";
	}

	function refreshStatus(payload) {
		const state = payload.state ?? "connecting";

		statusEl.dataset.state = state;

		if (state === "error") {
			statusEl.textContent = payload.error ? `Unavailable · ${payload.error}` : "OpenChamber unavailable";
			return;
		}

		if (state === "connecting") {
			statusEl.textContent = "Connecting to OpenChamber…";
			return;
		}

		const entry = payload.usage?.[provider()];

		if (!entry) {
			statusEl.dataset.state = "connecting";
			statusEl.textContent = `Loading ${provider()} usage…`;
			return;
		}

		if (entry.error) {
			statusEl.dataset.state = "error";
			statusEl.textContent = `Usage unavailable · ${entry.error}`;
			return;
		}

		const snapshot = entry.snapshot;

		if (!snapshot) {
			statusEl.dataset.state = "connecting";
			statusEl.textContent = `Loading ${provider()} usage…`;
			return;
		}

		if (!snapshot.ok || !snapshot.configured) {
			statusEl.dataset.state = "error";
			statusEl.textContent = snapshot.error ? `Unavailable · ${snapshot.error}` : `No usage for ${provider()}`;
			return;
		}

		const parts = ["5h", "weekly", "monthly"].map((key) => {
			const meter = snapshot.windows?.[key];
			const label = WINDOW_LABEL[key] ?? key;

			return meter ? `${label} ${Math.round(meter.usedPercent)}%` : `${label} —`;
		});
		const missing = !snapshot.windows?.[windowKey() === "rolling" ? "5h" : windowKey()];

		statusEl.dataset.state = "ready";
		statusEl.textContent = `${parts.join(" · ")}${missing ? ` · no ${WINDOW_LABEL[windowKey()]} data` : ""}`;
	}

	function refreshProviders(payload) {
		const providers = payload.providers ?? [];

		providersEl.textContent = providers.length ? providers.join(", ") : "none detected";
	}

	function render() {
		if (lastPayload) {
			refreshProviders(lastPayload);
			refreshStatus(lastPayload);
		}
	}

	function applySettings(next) {
		settings = next ?? {};
		render();
	}

	function bindValue(element, onChange) {
		if (!element) {
			return;
		}

		const handler = () => onChange(element.value);

		element.addEventListener("valuechange", handler);
		element.addEventListener("change", handler);
	}

	bindValue(providerEl, (value) => {
		settings = { ...settings, provider: value.trim() };
		render();
	});

	bindValue(windowEl, (value) => {
		settings = { ...settings, window: value };
		render();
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

		if (!payload || payload.event !== "usage") {
			return;
		}

		lastPayload = payload;
		render();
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

		client.send("sendToPlugin", { event: "getUsage" });
	})();
})();
