// Integration harness: pretends to be Stream Deck, sends willAppear to one session key and one
// usage key, and checks the plugin renders both and answers a refresh-only key press.
// Run with `npm run smoke:runtime` while OpenChamber is running. No deep link is opened.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocketServer } from "ws";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const pluginDir = join(root, "ai.openchamber.streamdeck.sdPlugin");
const pluginPath = join(pluginDir, "bin/plugin.js");
const cwd = pluginDir;
const log = [];
const received = [];
let socket;
let child;
let failed;

function fail(message) {
	failed = message;
	console.error("FAIL:", message);
}

function send(payload) {
	socket?.send(JSON.stringify(payload));
}

const info = {
	application: {
		font: ".AppleSystemUIFont",
		language: "en",
		platform: "mac",
		platformVersion: "27.2.1",
		version: "7.6.1.23033",
	},
	colors: {
		buttonPressedBackgroundColor: "#303030FF",
		buttonPressedBorderColor: "#646464FF",
		buttonPressedTextColor: "#969696FF",
		disabledColor: "#007AFF7F",
		highlightColor: "#007AFFFF",
		mouseDownColor: "#2EA8FFFF",
	},
	devicePixelRatio: 2,
	devices: [{ id: "dev1", name: "Stream Deck", size: { columns: 4, rows: 2 }, type: 0 }],
	plugin: { uuid: "ai.openchamber.streamdeck", version: "1.0.0.0" },
};

const sessionSettings = {
	mode: "auto",
	slotMode: "position",
	scope: "all",
	pressAction: "refresh",
};
const usageSettings = { provider: "opencode-go", window: "rolling" };

function actionEvent(event, action, context, settings, column) {
	return {
		event,
		action,
		context,
		device: "dev1",
		payload: {
			settings,
			coordinates: { column, row: 0 },
			controller: "Keypad",
			isInMultiAction: false,
			state: 0,
			resources: {},
		},
	};
}

function waitFor(predicate, timeout = 20_000) {
	return new Promise((resolvePromise, rejectPromise) => {
		const existing = received.find(predicate);

		if (existing) {
			resolvePromise(existing);
			return;
		}

		const timer = setTimeout(() => {
			socket?.off("message", listener);
			rejectPromise(new Error("Timed out waiting for Stream Deck message"));
		}, timeout);
		const listener = (data) => {
			let message;

			try {
				message = JSON.parse(data.toString());
			} catch {
				return;
			}

			if (predicate(message)) {
				clearTimeout(timer);
				socket.off("message", listener);
				resolvePromise(message);
			}
		};

		socket.on("message", listener);
	});
}

const server = new WebSocketServer({ port: 0 });
await once(server, "listening");
const port = server.address().port;

let resolveConnected;
const connectedPromise = new Promise((resolvePromise) => {
	resolveConnected = resolvePromise;
});

server.on("connection", (ws) => {
	socket = ws;
	resolveConnected();
	console.log("plugin connected");

	ws.on("message", (data) => {
		let message;

		try {
			message = JSON.parse(data.toString());
		} catch {
			fail("plugin sent invalid JSON");
			return;
		}

		received.push(message);
		log.push(message.event);

		if (message.event !== "setImage") {
			console.log("plugin ->", message.event, message.context ?? "");
		}

		if (message.event === "registerPlugin") {
			send({ event: "didReceiveGlobalSettings", payload: { settings: {} } });
			setTimeout(() => {
				send(actionEvent("willAppear", "ai.openchamber.streamdeck.session", "ctx-session", sessionSettings, 0));
				send(actionEvent("willAppear", "ai.openchamber.streamdeck.usage", "ctx-usage", usageSettings, 1));
			}, 300);
		}
	});

	ws.on("close", () => console.log("plugin socket closed"));
});

child = spawn(
	process.execPath,
	[
		pluginPath,
		"-port",
		String(port),
		"-pluginUUID",
		"test-plugin-uuid",
		"-registerEvent",
		"registerPlugin",
		"-info",
		JSON.stringify(info),
	],
	{ cwd, stdio: ["ignore", "pipe", "pipe"] },
);

child.stdout.on("data", (data) => process.stdout.write(data));
child.stderr.on("data", (data) => process.stderr.write(data));
child.on("exit", (code) => console.log("plugin exited", code));

try {
	const connected = await Promise.race([
		connectedPromise,
		new Promise((_, rejectPromise) => setTimeout(() => rejectPromise(new Error("Plugin did not connect")), 10_000)),
	]);
	void connected;
	const sessionImage = await waitFor(
		(message) =>
			message.event === "setImage" &&
			message.context === "ctx-session" &&
			typeof message.payload?.image === "string",
	);
	const usageImage = await waitFor((message) => {
		if (message.event !== "setImage" || message.context !== "ctx-usage" || typeof message.payload?.image !== "string") {
			return false;
		}

		const svg = decodeURIComponent(message.payload.image.replace("data:image/svg+xml,", ""));

		return svg.includes("GO · 5H") && svg.includes("%");
	}, 25_000);

	const sessionSvg = decodeURIComponent(sessionImage.payload.image.replace("data:image/svg+xml,", ""));
	const usageSvg = decodeURIComponent(usageImage.payload.image.replace("data:image/svg+xml,", ""));

	if (!sessionImage.payload.image.startsWith("data:image/svg+xml,") || sessionSvg.length < 500) {
		fail("session image is not a usable SVG data URL");
	}

	if (!usageImage.payload.image.startsWith("data:image/svg+xml,") || usageSvg.length < 500) {
		fail("usage image is not a usable SVG data URL");
	}

	if (!/(RUNNING|WAITING|UNREAD|FAILED|STOPPED|DONE|IDLE)/.test(sessionSvg)) {
		fail("session image has no status label");
	}

	if (!/GO · 5H|GO · WEEK|GO · MONTH|OPENCHAMBER|OFFLINE/.test(usageSvg)) {
		fail("usage image has no provider/window label");
	}

	console.log("session SVG bytes:", sessionSvg.length, "usage SVG bytes:", usageSvg.length);
	console.log("session status label:", sessionSvg.match(/(RUNNING|WAITING|UNREAD|FAILED|STOPPED|DONE|IDLE)/)?.[0]);
	console.log("usage label:", usageSvg.match(/GO · (5H|WEEK|MONTH)|OPENCHAMBER|OFFLINE/)?.[0]);

	send(actionEvent("keyDown", "ai.openchamber.streamdeck.session", "ctx-session", sessionSettings, 0));
	await waitFor((message) => message.event === "showOk" && message.context === "ctx-session", 15_000);
	console.log("refresh-only key press -> showOk");

	if (log.includes("showAlert")) {
		fail("plugin showed an alert");
	}

	if (log.includes("openUrl") || log.includes("openchamber://session")) {
		fail("plugin attempted to open a deep link during verification");
	}
} catch (error) {
	fail(error instanceof Error ? error.message : String(error));
} finally {
	child?.kill("SIGTERM");
	socket?.terminate();
	await new Promise((resolvePromise) => server.close(resolvePromise));
}

if (failed) {
	console.error("RESULT: FAIL");
	process.exit(1);
} else {
	console.log("RESULT: PASS");
	process.exit(0);
}
