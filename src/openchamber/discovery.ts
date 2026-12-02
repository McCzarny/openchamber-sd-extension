import { readdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

/**
 * Where OpenChamber keeps its settings and run files.
 *
 * `OPENCHAMBER_DATA_DIR` wins, otherwise the conventional `~/.config/openchamber` directory is
 * used. The desktop app records its local server port in `settings.json`; CLI/headless instances
 * write a per-port file under `run/`.
 */
export function resolveDataDir(env: NodeJS.ProcessEnv = process.env, home = homedir()): string {
	const override = env.OPENCHAMBER_DATA_DIR?.trim();

	return override ? override : join(home, ".config", "openchamber");
}

/** Parses a TCP port from an unknown JSON value. */
export function parsePort(value: unknown): number | undefined {
	const number = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : Number.NaN;

	if (!Number.isInteger(number) || number < 1 || number > 65_535) {
		return undefined;
	}

	return number;
}

/** Reads `desktopLocalPort` from the desktop app's settings.json text. Bad JSON is ignored. */
export function parseDesktopPort(text: string): number | undefined {
	let payload: unknown;

	try {
		payload = JSON.parse(text);
	} catch {
		return undefined;
	}

	if (typeof payload !== "object" || payload === null) {
		return undefined;
	}

	return parsePort((payload as { desktopLocalPort?: unknown }).desktopLocalPort);
}

export type InstanceRecord = {
	readonly port: number;
	readonly host: string;
	readonly startedAt?: number;
};

/**
 * Reads a CLI/headless instance file. Only connection-relevant fields are returned; passwords and
 * other settings are deliberately ignored.
 */
export function parseInstanceFile(text: string): InstanceRecord | undefined {
	let payload: unknown;

	try {
		payload = JSON.parse(text);
	} catch {
		return undefined;
	}

	if (typeof payload !== "object" || payload === null) {
		return undefined;
	}

	const record = payload as { port?: unknown; host?: unknown; startedAt?: unknown };
	const port = parsePort(record.port);

	if (port === undefined) {
		return undefined;
	}

	const host = typeof record.host === "string" && record.host.trim() ? record.host.trim() : "127.0.0.1";
	const startedAt =
		typeof record.startedAt === "number" && Number.isFinite(record.startedAt) ? record.startedAt : undefined;

	return { port, host, startedAt };
}

/** Maps wildcard / empty hosts to a loopback address that a client can dial. */
export function dialHost(host: string | undefined): string {
	const value = host?.trim();

	if (!value || value === "0.0.0.0" || value === "::" || value === "[::]") {
		return "127.0.0.1";
	}

	return value;
}

/** Builds the HTTP origin for a port and optional bind host. */
export function buildBaseUrl(port: number, host?: string): string {
	const dial = dialHost(host);
	const formatted = dial.includes(":") && !dial.startsWith("[") ? `[${dial}]` : dial;

	return `http://${formatted}:${port}`;
}

/**
 * Normalises an explicit base URL. Returns undefined for blank or non-HTTP(S) input.
 */
export function normalizeBaseUrl(value: unknown): string | undefined {
	if (typeof value !== "string") {
		return undefined;
	}

	const trimmed = value.trim();

	if (!trimmed) {
		return undefined;
	}

	try {
		const url = new URL(trimmed);

		if (url.protocol !== "http:" && url.protocol !== "https:") {
			return undefined;
		}

		return url.origin;
	} catch {
		return undefined;
	}
}

export type DiscoveryCandidate = {
	readonly port: number;
	readonly host: string;
	readonly baseUrl: string;
	readonly source: string;
	readonly startedAt?: number;
};

function candidate(port: number, host: string | undefined, source: string, startedAt?: number): DiscoveryCandidate {
	return { port, host: dialHost(host), baseUrl: buildBaseUrl(port, host), source, startedAt };
}

/**
 * Finds candidate OpenChamber servers from settings.json and `run/*.json`, ordered by likelihood.
 * It never scans the ephemeral port range.
 */
export async function discoverCandidates(dataDir = resolveDataDir()): Promise<DiscoveryCandidate[]> {
	const result: DiscoveryCandidate[] = [];

	try {
		const port = parseDesktopPort(await readFile(join(dataDir, "settings.json"), "utf8"));

		if (port !== undefined) {
			result.push(candidate(port, "127.0.0.1", "settings.json"));
		}
	} catch {
		// A missing or unreadable settings file just means there is no desktop hint.
	}

	const instances: DiscoveryCandidate[] = [];

	try {
		const entries = await readdir(join(dataDir, "run"), { withFileTypes: true });

		for (const entry of entries) {
			if (!entry.isFile() || !entry.name.endsWith(".json")) {
				continue;
			}

			try {
				const record = parseInstanceFile(await readFile(join(dataDir, "run", entry.name), "utf8"));

				if (record) {
					instances.push(candidate(record.port, record.host, `run/${entry.name}`, record.startedAt));
				}
			} catch {
				// Skip unreadable instance files.
			}
		}
	} catch {
		// No run directory yet.
	}

	instances.sort((left, right) => (right.startedAt ?? 0) - (left.startedAt ?? 0));
	result.push(...instances);

	const seen = new Set<string>();

	return result.filter((item) => {
		if (seen.has(item.baseUrl)) {
			return false;
		}

		seen.add(item.baseUrl);
		return true;
	});
}
