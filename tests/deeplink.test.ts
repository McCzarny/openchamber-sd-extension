import test from "node:test";
import assert from "node:assert/strict";
import { openInvocation, sessionDeepLink } from "../src/openchamber/deeplink.js";

test("sessionDeepLink builds the OpenChamber session URI", () => {
	assert.equal(
		sessionDeepLink("ses_de3c75b7dffe9WnT83CKpTqBzx"),
		"openchamber://session/ses_de3c75b7dffe9WnT83CKpTqBzx",
	);
	assert.equal(sessionDeepLink("  ses_abc123  "), "openchamber://session/ses_abc123");
	assert.equal(sessionDeepLink("id/with spaces"), "openchamber://session/id%2Fwith%20spaces");
});

test("sessionDeepLink rejects empty or unsafe ids", () => {
	assert.throws(() => sessionDeepLink(""), /Invalid session id/);
	assert.throws(() => sessionDeepLink("   "), /Invalid session id/);
	assert.throws(() => sessionDeepLink("id\nnewline"), /Invalid session id/);
	assert.throws(() => sessionDeepLink("a".repeat(201)), /Invalid session id/);
});

test("openInvocation picks the native opener per platform", () => {
	const url = "openchamber://session/ses_abc123";

	assert.deepEqual(openInvocation(url, "darwin"), { command: "open", args: [url] });
	assert.deepEqual(openInvocation(url, "win32"), { command: "cmd", args: ["/c", "start", "", url] });
	assert.deepEqual(openInvocation(url, "linux"), { command: "xdg-open", args: [url] });
});
