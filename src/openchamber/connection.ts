import streamDeck from "@elgato/streamdeck";
import { OpenCode, type OpenCodeClient } from "@opencode/client";
import {
	dialHost,
	discoverCandidates,
	normalizeBaseUrl,
	resolveDataDir,
	type DiscoveryCandidate,
} from "./discovery.js";
import {
	buildSessionViews,
	withLastUserMessageTimes,
	type SessionActive,
	type SessionRecord,
	type SessionView,
	type SessionsStatus,
} from "./status.js";
import {
	LAST_USER_MESSAGE_THROTTLE_MS,
	lastUserMessageTimes,
	lookupLastUserMessages,
	readLastUserMessageAt,
	selectLastUserMessageFetches,
	type LastUserMessageCacheEntry,
	type LastUserMessageLookupResult,
} from "./lastUserMessage.js";
import { parseQuotaResponse, type UsageSnapshot } from "./quota.js";
import { nextRunningJobs, sameRunningJobs, type RunningJobCounts } from "./jobs.js";

export type ConnectionState = "connecting" | "ready" | "error";

export type HealthInfo = {
	readonly version?: string;
	readonly runtime?: string;
	readonly port?: number;
	readonly openCodeRunning?: boolean;
	readonly serverId?: string;
};

export const DEFAULT_PROVIDER = "opencode-go";
const SESSION_INTERVAL_MS = 2_000;
/** How many sessions may occupy deck slots. The API page and the slot list stayed at 60. */
const SESSION_SLOT_LIMIT = 60;
/** Page size for the lineage fetch that links descendants outside the slot page. */
const SESSION_LINEAGE_PAGE_SIZE = 200;
/** Safety cap: 10 pages of 200 sessions is far beyond any observed install. */
const SESSION_LINEAGE_MAX_PAGES = 10;
const USAGE_INTERVAL_MS = 60_000;
const SESSION_TIMEOUT_MS = 8_000;
const JOBS_TIMEOUT_MS = 4_000;
const USAGE_TIMEOUT_MS = 12_000;
const HEALTH_TIMEOUT_MS = 2_500;
const AUTH_MESSAGE =
	"OpenChamber requires authentication (HTTP 401). Loopback instances without a UI password are supported; UI passwords and tunnels are not.";

type Listener = () => void;

/** The latest session inputs, kept so a non-blocking job refresh can repaint with them. */
type SessionSources = {
	readonly sessions: readonly SessionRecord[];
	readonly lineage: readonly SessionRecord[];
	readonly active?: Record<string, SessionActive | undefined>;
	readonly status?: SessionsStatus;
};

type HealthPayload = {
	status?: unknown;
	openchamberVersion?: unknown;
	runtime?: unknown;
	port?: unknown;
	openCodeRunning?: unknown;
	serverId?: unknown;
};

/**
 * Maintains a live, read-only view of a local OpenChamber desktop server.
 *
 * Discovery never scans the ephemeral port range: it reads the desktop settings file, then the CLI
 * instance files, then falls back to the last base URL that worked. Session data is polled every
 * two seconds; quota data every minute while at least one usage key is visible.
 */
export class OpenChamberConnection {
	private client?: OpenCodeClient;
	private clientUrl?: string;
	private baseUrl?: string;
	private override?: string;
	private overrideRaw?: string;
	private configError?: string;
	private healthInfo?: HealthInfo;
	private timer?: ReturnType<typeof setInterval>;
	private usageTimer?: ReturnType<typeof setInterval>;
	private started = false;
	private readonly listeners = new Set<Listener>();
	private view: SessionView[] = [];
	private currentState: ConnectionState = "connecting";
	private errorMessage?: string;
	private statusError?: string;
	private refreshing = false;
	private refreshPending = false;
	private generation = 0;
	private readonly snapshots = new Map<string, UsageSnapshot>();
	private readonly usageErrors = new Map<string, string>();
	private readonly usageRefreshing = new Set<string>();
	private watchedProviders = new Set<string>();
	private availableProviders: string[] = [];
	private providersRefreshedAt = 0;
	private readonly lastUserMessages = new Map<string, LastUserMessageCacheEntry>();
	private readonly lastUserMessagePending = new Set<string>();
	private activeIDs = new Set<string>();
	private sources?: SessionSources;
	private runningJobs: ReadonlyMap<string, RunningJobCounts> = new Map();
	private jobsRefreshing = false;
	private jobsError?: string;

	get state(): ConnectionState {
		return this.currentState;
	}

	get error(): string | undefined {
		return this.errorMessage;
	}

	/** Base URL of the connected server, when known. */
	get url(): string | undefined {
		return this.baseUrl;
	}

	get version(): string | undefined {
		return this.healthInfo?.version;
	}

	get health(): HealthInfo | undefined {
		return this.healthInfo;
	}

	get sessions(): SessionView[] {
		return this.view;
	}

	/** Number of latest-user-message lookups still in flight. Used by the live smoke test. */
	get pendingLastUserMessageLookups(): number {
		return this.lastUserMessagePending.size;
	}

	/** Whether the non-blocking running-jobs refresh is in flight. Used by the live smoke test. */
	get pendingJobRefresh(): boolean {
		return this.jobsRefreshing;
	}

	get providers(): readonly string[] {
		return this.availableProviders;
	}

	/** Subscribes to state/session/usage updates; returns an unsubscribe function. */
	on(listener: Listener): () => void {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}

	/** Applies an explicit base URL (global setting), or clears it to resume auto-discovery. */
	setBaseUrl(raw: unknown): void {
		const trimmed = typeof raw === "string" ? raw.trim() : "";

		if (trimmed === (this.overrideRaw ?? "")) {
			return;
		}

		this.overrideRaw = trimmed || undefined;
		this.generation += 1;
		this.baseUrl = undefined;
		this.client = undefined;
		this.clientUrl = undefined;
		this.healthInfo = undefined;
		this.snapshots.clear();
		this.usageErrors.clear();
		this.availableProviders = [];
		this.providersRefreshedAt = 0;
		this.lastUserMessages.clear();
		this.lastUserMessagePending.clear();
		this.activeIDs.clear();
		this.sources = undefined;
		this.runningJobs = new Map();
		this.jobsError = undefined;
		this.errorMessage = undefined;
		this.statusError = undefined;
		cachedBaseUrl = undefined;

		if (!trimmed) {
			this.override = undefined;
			this.configError = undefined;
			this.currentState = "connecting";
			this.emit();

			if (this.started) {
				void this.refresh();
			}

			return;
		}

		const normalized = normalizeBaseUrl(trimmed);

		if (!normalized) {
			this.override = undefined;
			this.configError = "Base URL must be a valid http:// or https:// address.";
			this.errorMessage = this.configError;
			this.currentState = "error";
			this.emit();
			return;
		}

		this.override = normalized;
		this.configError = undefined;
		this.currentState = "connecting";
		this.emit();

		if (this.started) {
			void this.refresh();
		}
	}

	/** Refreshes once, then keeps polling sessions in the background. */
	start(): void {
		if (this.started) {
			return;
		}

		this.started = true;
		void this.refresh();
		this.timer ??= setInterval(() => void this.refresh(), SESSION_INTERVAL_MS);
	}

	stop(): void {
		this.started = false;

		if (this.timer) {
			clearInterval(this.timer);
			this.timer = undefined;
		}

		this.stopUsage();
	}

	/** Replaces the set of providers that visible usage keys need. */
	watchUsageProviders(providers: Iterable<string>): void {
		const next = new Set([...providers].map(normalizeProvider));
		const added = [...next].filter((provider) => !this.watchedProviders.has(provider));
		this.watchedProviders = next;

		if (next.size === 0) {
			this.stopUsage();
			return;
		}

		this.usageTimer ??= setInterval(() => void this.refreshAllUsage(), USAGE_INTERVAL_MS);

		if (added.length > 0) {
			for (const provider of added) {
				void this.refreshUsage(provider);
			}
		}
	}

	stopUsage(): void {
		if (this.usageTimer) {
			clearInterval(this.usageTimer);
			this.usageTimer = undefined;
		}

		this.watchedProviders.clear();
	}

	usageFor(provider: string | undefined): UsageSnapshot | undefined {
		return this.snapshots.get(normalizeProvider(provider));
	}

	usageErrorFor(provider: string | undefined): string | undefined {
		return this.usageErrors.get(normalizeProvider(provider));
	}

	/** Every provider the property inspector might want to show, with its latest result. */
	usageEntries(): Array<{ providerId: string; snapshot?: UsageSnapshot; error?: string }> {
		const ids = new Set([...this.snapshots.keys(), ...this.watchedProviders, ...this.availableProviders, DEFAULT_PROVIDER]);

		return [...ids].sort().map((providerId) => ({
			providerId,
			snapshot: this.snapshots.get(providerId),
			error: this.usageErrors.get(providerId),
		}));
	}

	isUsageRefreshing(provider: string | undefined): boolean {
		return this.usageRefreshing.has(normalizeProvider(provider));
	}

	/** Pulls the latest session list, active map, pending input and context readings. */
	async refresh(): Promise<void> {
		if (this.refreshing) {
			this.refreshPending = true;
			return;
		}

		if (this.configError) {
			this.errorMessage = this.configError;
			this.currentState = "error";
			this.emit();
			return;
		}

		this.refreshing = true;
		const generation = this.generation;

		try {
			const baseUrl = await this.ensureBaseUrl(generation);

			if (generation !== this.generation) {
				return;
			}

			const client = this.ensureClient(baseUrl);
			const [allSessions, active, status] = await Promise.all([
				this.fetchSessionRecords(client),
				client.session.active().catch(() => undefined),
				this.fetchStatus(baseUrl),
			]);

			if (generation !== this.generation) {
				return;
			}

			this.sources = {
				// Slots stay exactly the API's 60 most recent records; descendants beyond that page
				// are only used to resolve lineage and activity for the exposed parents.
				sessions: allSessions.slice(0, SESSION_SLOT_LIMIT),
				lineage: allSessions,
				active: active as Record<string, SessionActive | undefined> | undefined,
				status,
			};
			this.rebuildView();
			this.startLastUserMessageLookups(this.view);
			this.errorMessage = undefined;
			this.currentState = "ready";
			// Commands keep running after the session turn goes idle. Refresh them alongside the list
			// instead of blocking it; the cached snapshot paints the first frame and the result emits
			// a repaint when it differs.
			void this.refreshRunningJobs(baseUrl, generation);
		} catch (error) {
			if (generation !== this.generation) {
				return;
			}

			this.errorMessage = describe(error);
			// Drop the cached endpoint so the next tick re-runs discovery.
			this.baseUrl = undefined;
			this.client = undefined;
			this.clientUrl = undefined;
			this.healthInfo = undefined;
			cachedBaseUrl = undefined;
			this.currentState = "error";
		} finally {
			this.refreshing = false;
			this.emit();

			if (this.refreshPending) {
				this.refreshPending = false;
				void this.refresh();
			}
		}
	}

	/** Pulls one provider's quota. Safe to call while the provider is already in flight. */
	async refreshUsage(provider: string | undefined = DEFAULT_PROVIDER): Promise<void> {
		const id = normalizeProvider(provider);

		if (this.usageRefreshing.has(id)) {
			return;
		}

		this.usageRefreshing.add(id);
		const generation = this.generation;

		try {
			const baseUrl = await this.ensureBaseUrl(generation);
			const payload = await this.requestJson(apiUrl(baseUrl, `api/quota/${encodeURIComponent(id)}`), USAGE_TIMEOUT_MS);

			if (generation !== this.generation) {
				return;
			}

			const snapshot = parseQuotaResponse(payload, id);

			if (!snapshot) {
				throw new Error("OpenChamber returned an unexpected quota response.");
			}

			this.snapshots.set(id, snapshot);
			this.usageErrors.delete(id);

			if (this.availableProviders.length === 0 || Date.now() - this.providersRefreshedAt > 300_000) {
				void this.refreshProviders(baseUrl);
			}
		} catch (error) {
			if (generation !== this.generation) {
				return;
			}

			this.snapshots.delete(id);
			this.usageErrors.set(id, describe(error));
			streamDeck.logger.error(`OpenChamber usage refresh failed (${id}): ${describe(error)}`);
		} finally {
			this.usageRefreshing.delete(id);
			this.emit();
		}
	}

	async refreshAllUsage(): Promise<void> {
		const providers = [...this.watchedProviders];

		await Promise.allSettled(
			(providers.length > 0 ? providers : [DEFAULT_PROVIDER]).map((provider) => this.refreshUsage(provider)),
		);
	}

	/** Fetches the provider ids the local server knows about. */
	async refreshProviders(baseUrl?: string): Promise<void> {
		const generation = this.generation;

		try {
			const base = baseUrl ?? (await this.ensureBaseUrl(generation));
			const payload = await this.requestJson<{ providers?: unknown }>(
				apiUrl(base, "api/quota/providers"),
				SESSION_TIMEOUT_MS,
			);

			if (generation !== this.generation) {
				return;
			}

			if (Array.isArray(payload.providers)) {
				this.availableProviders = payload.providers.filter(
					(provider): provider is string => typeof provider === "string" && provider.trim().length > 0,
				);
				this.providersRefreshedAt = Date.now();
				this.emit();
			}
		} catch {
			// The provider list is a convenience for the property inspector, not a requirement.
		}
	}

	/**
	 * Schedules latest-user-message lookups without blocking the poll or the render.
	 *
	 * The view just built already carries the cached times (or creation fallbacks), so `refresh()`
	 * emits it immediately. New sessions and sessions that just went idle → active are selected at
	 * once; a changed `updated` on an older entry waits for the per-session throttle. Entries and
	 * in-flight markers for sessions that disappeared are pruned here. When the lookups finish, the
	 * view is repainted with the new times; failures leave the creation fallback in place.
	 */
	private startLastUserMessageLookups(views: readonly SessionView[]): void {
		const currentActive = new Set(views.filter((session) => session.active).map((session) => session.id));
		const activated = new Set([...currentActive].filter((id) => !this.activeIDs.has(id)));
		this.activeIDs = currentActive;

		const present = new Set(views.map((session) => session.id));

		for (const id of this.lastUserMessages.keys()) {
			if (!present.has(id)) {
				this.lastUserMessages.delete(id);
			}
		}

		for (const id of this.lastUserMessagePending) {
			if (!present.has(id)) {
				this.lastUserMessagePending.delete(id);
			}
		}

		const targets = views.map((session) => ({ id: session.id, updated: session.updated }));
		const ids = selectLastUserMessageFetches(targets, this.lastUserMessages, {
			throttleMs: LAST_USER_MESSAGE_THROTTLE_MS,
			activated,
		}).filter((id) => !this.lastUserMessagePending.has(id));

		if (ids.length === 0) {
			return;
		}

		const updatedByID = new Map(targets.map((target) => [target.id, target.updated]));

		for (const id of ids) {
			this.lastUserMessagePending.add(id);
		}

		void this.loadLastUserMessages(ids, updatedByID, this.generation);
	}

	private async loadLastUserMessages(
		ids: readonly string[],
		updatedByID: ReadonlyMap<string, number>,
		generation: number,
	): Promise<void> {
		const baseUrl = this.baseUrl;

		if (!baseUrl) {
			for (const id of ids) {
				this.lastUserMessagePending.delete(id);
			}

			return;
		}

		const client = this.ensureClient(baseUrl);
		let results: Map<string, LastUserMessageLookupResult>;

		try {
			results = await lookupLastUserMessages(ids, async (id) => {
				const response = await client.message.list({ sessionID: id, type: "user", limit: 1, order: "desc" });

				return readLastUserMessageAt(response);
			});
		} catch {
			// `lookupLastUserMessages` swallows per-session failures; this only protects the plugin.
			results = new Map(ids.map((id) => [id, { ok: false }]));
		}

		if (generation !== this.generation) {
			return;
		}

		for (const id of ids) {
			this.lastUserMessagePending.delete(id);
		}

		const now = Date.now();
		let succeeded = false;

		for (const [id, result] of results) {
			this.lastUserMessages.set(id, {
				at: result.at,
				updated: updatedByID.get(id) ?? 0,
				fetchedAt: now,
				failed: !result.ok,
			});

			if (result.ok) {
				succeeded = true;
			}
		}

		if (!succeeded) {
			return;
		}

		this.view = withLastUserMessageTimes(this.view, lastUserMessageTimes(this.lastUserMessages));
		this.emit();
	}

	private ensureClient(baseUrl: string): OpenCodeClient {
		if (!this.client || this.clientUrl !== baseUrl) {
			this.client = OpenCode.make({ baseUrl });
			this.clientUrl = baseUrl;
		}

		return this.client;
	}

	/** Rebuilds the view from the latest session inputs and the cached job snapshot. */
	private rebuildView(): void {
		const sources = this.sources;

		if (!sources) {
			return;
		}

		this.view = buildSessionViews({
			...sources,
			runningJobs: this.runningJobs,
			lastUserMessages: lastUserMessageTimes(this.lastUserMessages),
		});
	}

	/**
	 * Refreshes the global running-job snapshot without blocking the session poll.
	 *
	 * One request covers every session, so the poll stays at a fixed request count. A successful
	 * empty list clears the previous snapshot; a malformed or failed response keeps it, which is the
	 * fail-open rule: a job-endpoint hiccup must never turn a key from RUNNING back to DONE. The
	 * snapshot is replaced as a whole, so a job that ended disappears on the next success.
	 */
	private async refreshRunningJobs(baseUrl: string, generation: number): Promise<void> {
		if (this.jobsRefreshing) {
			return;
		}

		this.jobsRefreshing = true;

		try {
			const payload = await this.requestJson<unknown>(
				apiUrl(baseUrl, "api/experimental/job?status=running"),
				JOBS_TIMEOUT_MS,
			);

			if (generation !== this.generation) {
				return;
			}

			const next = nextRunningJobs(this.runningJobs, payload);

			if (!sameRunningJobs(this.runningJobs, next)) {
				this.runningJobs = next;
				this.rebuildView();
				this.emit();
			}

			this.jobsError = undefined;
		} catch (error) {
			if (generation !== this.generation) {
				return;
			}

			const message = describe(error);

			if (message !== this.jobsError) {
				this.jobsError = message;
				streamDeck.logger.warn(`OpenChamber running-jobs refresh failed: ${message}`);
			}
		} finally {
			this.jobsRefreshing = false;
		}
	}

	/**
	 * Fetches the slot page and then any additional pages needed to resolve full lineage.
	 *
	 * The first page is authoritative: its first {@link SESSION_SLOT_LIMIT} records are the sessions
	 * the deck may show, exactly as the old `limit: 60` request returned them. Later pages only add
	 * descendants, so a busy child that fell out of the most-recently-updated page still keeps its
	 * parent `RUNNING`. Pagination stops on a short page (OpenChamber still sends a cursor then) or
	 * when the cursor runs out, and a failure after the first page degrades to the records already
	 * read instead of failing the whole refresh.
	 */
	private async fetchSessionRecords(client: OpenCodeClient): Promise<SessionRecord[]> {
		const records = new Map<string, SessionRecord>();
		let cursor: string | undefined;

		for (let page = 0; page < SESSION_LINEAGE_MAX_PAGES; page += 1) {
			let response: Awaited<ReturnType<OpenCodeClient["session"]["list"]>>;

			try {
				response = await client.session.list({
					limit: SESSION_LINEAGE_PAGE_SIZE,
					order: "desc",
					...(cursor ? { cursor } : {}),
				});
			} catch (error) {
				if (page === 0) {
					throw error;
				}

				streamDeck.logger.warn(`OpenChamber session lineage page ${page + 1} failed: ${describe(error)}`);
				break;
			}

			if (!Array.isArray(response.data)) {
				if (page === 0) {
					throw new Error("OpenChamber returned an unexpected session list.");
				}

				break;
			}

			for (const record of response.data) {
				if (record && typeof record.id === "string" && record.id) {
					records.set(record.id, record);
				}
			}

			const next = response.cursor?.next;

			if (!next || response.data.length < SESSION_LINEAGE_PAGE_SIZE) {
				break;
			}

			cursor = next;
		}

		return [...records.values()];
	}

	/** Fetches the in-memory status map; a failure degrades pending context but not the list. */
	private async fetchStatus(baseUrl: string): Promise<SessionsStatus | undefined> {
		try {
			const status = await this.requestJson<SessionsStatus>(apiUrl(baseUrl, "api/sessions/status"), SESSION_TIMEOUT_MS);
			this.statusError = undefined;

			return status;
		} catch (error) {
			const message = describe(error);

			if (message !== this.statusError) {
				this.statusError = message;
				streamDeck.logger.warn(`OpenChamber status refresh failed: ${message}`);
			}

			return undefined;
		}
	}

	/**
	 * Resolves a reachable base URL. An explicit setting is probed on its own; otherwise candidates
	 * come from settings.json, CLI run files and the last known-good URL.
	 */
	private async ensureBaseUrl(generation = this.generation): Promise<string> {
		if (this.baseUrl) {
			return this.baseUrl;
		}

		if (this.override) {
			let health: HealthInfo;

			try {
				health = await probeHealth(this.override);
			} catch (error) {
				if (generation !== this.generation) {
					throw error;
				}

				throw new Error(`Could not reach OpenChamber at ${this.override}: ${describe(error)}`);
			}

			if (generation !== this.generation) {
				throw new Error("Connection configuration changed");
			}

			this.healthInfo = health;
			this.baseUrl = this.override;
			cachedBaseUrl = this.baseUrl;

			return this.baseUrl;
		}

		const candidates = await discoverCandidates(resolveDataDir());

		if (cachedBaseUrl && !candidates.some((item) => item.baseUrl === cachedBaseUrl)) {
			candidates.push(cachedCandidate(cachedBaseUrl));
		}

		if (candidates.length === 0) {
			throw new Error(
				"OpenChamber's local port was not found. Start the OpenChamber desktop app, or set a base URL in the key settings.",
			);
		}

		const failures: string[] = [];

		for (const candidate of candidates) {
			try {
				const health = await probeHealth(candidate.baseUrl);

				if (generation !== this.generation) {
					throw new Error("Connection configuration changed");
				}

				this.healthInfo = health;
				this.baseUrl = candidate.baseUrl;
				cachedBaseUrl = candidate.baseUrl;

				return candidate.baseUrl;
			} catch (error) {
				if (generation !== this.generation) {
					throw error;
				}

				failures.push(`${candidate.port} (${candidate.source}): ${describe(error)}`);
			}
		}

		throw new Error(
			`OpenChamber did not answer on ${failures.join(", ")}. Start the app, or set a base URL in the key settings.`,
		);
	}

	private async requestJson<T = unknown>(url: string, timeoutMs: number): Promise<T> {
		let response: Response;

		try {
			response = await fetch(url, {
				headers: { accept: "application/json" },
				signal: AbortSignal.timeout(timeoutMs),
			});
		} catch (error) {
			throw new Error(`Could not reach ${originOf(url)}: ${networkMessage(error)}`);
		}

		if (response.status === 401 || response.status === 403) {
			throw new Error(AUTH_MESSAGE);
		}

		if (!response.ok) {
			throw new Error(`${pathOf(url)} returned HTTP ${response.status}`);
		}

		try {
			return (await response.json()) as T;
		} catch {
			throw new Error(`${pathOf(url)} returned invalid JSON`);
		}
	}

	private emit(): void {
		for (const listener of this.listeners) {
			try {
				listener();
			} catch (error) {
				streamDeck.logger.error(`OpenChamber listener failed: ${describe(error)}`);
			}
		}
	}
}

/** The last base URL that answered /health. Kept in memory only. */
let cachedBaseUrl: string | undefined;

function cachedCandidate(baseUrl: string): DiscoveryCandidate {
	try {
		const url = new URL(baseUrl);

		return {
			port: Number(url.port) || (url.protocol === "https:" ? 443 : 80),
			host: dialHost(url.hostname),
			baseUrl,
			source: "last known",
		};
	} catch {
		return { port: 0, host: "127.0.0.1", baseUrl, source: "last known" };
	}
}

async function probeHealth(baseUrl: string): Promise<HealthInfo> {
	let response: Response;

	try {
		response = await fetch(apiUrl(baseUrl, "health"), {
			headers: { accept: "application/json" },
			signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS),
		});
	} catch (error) {
		throw new Error(networkMessage(error));
	}

	if (!response.ok) {
		throw new Error(`/health returned HTTP ${response.status}`);
	}

	let payload: HealthPayload;

	try {
		payload = (await response.json()) as HealthPayload;
	} catch {
		throw new Error("/health returned invalid JSON");
	}

	if (payload.status !== "ok") {
		throw new Error("/health did not report an OK status");
	}

	if (typeof payload.openchamberVersion !== "string" && typeof payload.serverId !== "string") {
		throw new Error("the port does not look like OpenChamber");
	}

	return {
		version: typeof payload.openchamberVersion === "string" ? payload.openchamberVersion : undefined,
		runtime: typeof payload.runtime === "string" ? payload.runtime : undefined,
		port: typeof payload.port === "number" ? payload.port : Number(new URL(baseUrl).port) || undefined,
		openCodeRunning: typeof payload.openCodeRunning === "boolean" ? payload.openCodeRunning : undefined,
		serverId: typeof payload.serverId === "string" ? payload.serverId : undefined,
	};
}

function apiUrl(baseUrl: string, path: string): string {
	const base = baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`;

	return new URL(path, base).toString();
}

function originOf(url: string): string {
	try {
		return new URL(url).origin;
	} catch {
		return url;
	}
}

function pathOf(url: string): string {
	try {
		return new URL(url).pathname;
	} catch {
		return url;
	}
}

function normalizeProvider(provider: string | undefined): string {
	return provider?.trim() || DEFAULT_PROVIDER;
}

function networkMessage(error: unknown): string {
	const message = error instanceof Error ? error.message : String(error);
	const code = (error as { cause?: { code?: unknown } })?.cause?.code;

	if (code === "ECONNREFUSED" || /ECONNREFUSED/.test(message)) {
		return "connection refused (is OpenChamber running?)";
	}

	if (code === "ETIMEDOUT" || (error instanceof Error && error.name === "TimeoutError")) {
		return "request timed out";
	}

	if (code === "ENOTFOUND" || code === "EHOSTUNREACH") {
		return "host not reachable";
	}

	return message;
}

function describe(error: unknown): string {
	const message = error instanceof Error ? error.message : String(error);

	if (/UnexpectedStatus:\s*(401|403)/.test(message)) {
		return AUTH_MESSAGE;
	}

	if (/Transport:/.test(message)) {
		return `Could not reach OpenChamber: ${message.replace(/^Transport:\s*/, "")}`;
	}

	// Keep short IDs out of user-facing key images while retaining the useful part of an error.
	if (message.length > 180) {
		return `${message.slice(0, 177)}…`;
	}

	return message;
}
