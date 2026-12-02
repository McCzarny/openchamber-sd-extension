import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	buildBaseUrl,
	dialHost,
	discoverCandidates,
	normalizeBaseUrl,
	parseDesktopPort,
	parseInstanceFile,
	parsePort,
	resolveDataDir,
} from "../src/openchamber/discovery.js";

test("resolveDataDir honours OPENCHAMBER_DATA_DIR, then falls back to ~/.config/openchamber", () => {
	assert.equal(resolveDataDir({ OPENCHAMBER_DATA_DIR: "/tmp/oc-data" }, "/home/me"), "/tmp/oc-data");
	assert.equal(resolveDataDir({ OPENCHAMBER_DATA_DIR: "  " }, "/home/me"), "/home/me/.config/openchamber");
	assert.equal(resolveDataDir({}, "/home/me"), "/home/me/.config/openchamber");
});

test("parsePort accepts integers in range and numeric strings", () => {
	assert.equal(parsePort(57123), 57123);
	assert.equal(parsePort("57123"), 57123);
	assert.equal(parsePort(0), undefined);
	assert.equal(parsePort(65_536), undefined);
	assert.equal(parsePort(12.5), undefined);
	assert.equal(parsePort(null), undefined);
	assert.equal(parsePort("not-a-port"), undefined);
});

test("parseDesktopPort reads desktopLocalPort and tolerates bad settings JSON", () => {
	assert.equal(parseDesktopPort('{"desktopLocalPort":57123}'), 57123);
	assert.equal(parseDesktopPort('{"desktopLocalPort":"57123"}'), 57123);
	assert.equal(parseDesktopPort('{"desktopLocalPort":70000}'), undefined);
	assert.equal(parseDesktopPort('{"other":true}'), undefined);
	assert.equal(parseDesktopPort("{not json"), undefined);
	assert.equal(parseDesktopPort("null"), undefined);
});

test("parseInstanceFile keeps only connection fields and ignores passwords", () => {
	const parsed = parseInstanceFile(
		JSON.stringify({
			port: 63111,
			host: "0.0.0.0",
			launchMode: "cli",
			uiPassword: "secret",
			hasUiPassword: true,
			apiOnly: true,
			startedAt: 1234,
		}),
	);

	assert.deepEqual(parsed, { port: 63111, host: "0.0.0.0", startedAt: 1234 });
	assert.equal(parseInstanceFile('{"host":"127.0.0.1"}'), undefined);
	assert.equal(parseInstanceFile("nope"), undefined);
});

test("dialHost and buildBaseUrl turn wildcard hosts into loopback", () => {
	assert.equal(dialHost(undefined), "127.0.0.1");
	assert.equal(dialHost("0.0.0.0"), "127.0.0.1");
	assert.equal(dialHost("::"), "127.0.0.1");
	assert.equal(dialHost("192.168.1.4"), "192.168.1.4");
	assert.equal(buildBaseUrl(57123, "0.0.0.0"), "http://127.0.0.1:57123");
	assert.equal(buildBaseUrl(57123, "::1"), "http://[::1]:57123");
});

test("normalizeBaseUrl accepts http(s) origins and rejects everything else", () => {
	assert.equal(normalizeBaseUrl(" http://127.0.0.1:57123/ "), "http://127.0.0.1:57123");
	assert.equal(normalizeBaseUrl("https://example.test/base"), "https://example.test");
	assert.equal(normalizeBaseUrl(""), undefined);
	assert.equal(normalizeBaseUrl("ftp://example.test"), undefined);
	assert.equal(normalizeBaseUrl("not a url"), undefined);
	assert.equal(normalizeBaseUrl(42), undefined);
});

test("discoverCandidates reads settings.json and run files, newest first, without duplicates", async () => {
	const dir = await mkdtemp(join(tmpdir(), "openchamber-sd-test-"));

	try {
		await writeFile(join(dir, "settings.json"), JSON.stringify({ desktopLocalPort: 57123 }), "utf8");
		await mkdir(join(dir, "run"), { recursive: true });
		await writeFile(
			join(dir, "run", "openchamber-57123.json"),
			JSON.stringify({ port: 57123, host: "127.0.0.1", startedAt: 1 }),
			"utf8",
		);
		await writeFile(
			join(dir, "run", "openchamber-62001.json"),
			JSON.stringify({ port: 62001, host: "0.0.0.0", startedAt: 2 }),
			"utf8",
		);
		await writeFile(join(dir, "run", "broken.json"), "{", "utf8");

		const candidates = await discoverCandidates(dir);

		assert.deepEqual(
			candidates.map((item) => [item.port, item.baseUrl, item.source]),
			[
				[57123, "http://127.0.0.1:57123", "settings.json"],
				[62001, "http://127.0.0.1:62001", "run/openchamber-62001.json"],
			],
		);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test("discoverCandidates still finds run files when settings.json is invalid", async () => {
	const dir = await mkdtemp(join(tmpdir(), "openchamber-sd-test-"));

	try {
		await writeFile(join(dir, "settings.json"), "{ not json", "utf8");
		await mkdir(join(dir, "run"), { recursive: true });
		await writeFile(
			join(dir, "run", "openchamber-63001.json"),
			JSON.stringify({ port: 63001, host: "127.0.0.1" }),
			"utf8",
		);

		const candidates = await discoverCandidates(dir);

		assert.equal(candidates.length, 1);
		assert.equal(candidates[0]?.port, 63001);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});
