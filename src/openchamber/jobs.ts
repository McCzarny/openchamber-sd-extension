/**
 * Running shell commands and background jobs, the signal that keeps a session `RUNNING` after its
 * turn went idle. OpenChamber's own activity probe reads the same `/api/experimental/job` list and
 * ignores image jobs older than 31 minutes, which this module mirrors.
 */

/** How long a running image job still counts. OpenChamber's `session-activity.js` uses 31 minutes. */
export const IMAGE_JOB_LIFETIME_MS = 31 * 60_000;

/** One running job as returned by `GET /api/experimental/job?status=running`. */
export type RunningJobRecord = {
	readonly sessionID: string;
	readonly kind?: string;
	readonly status?: string;
	/** Epoch milliseconds; OpenChamber exposes it as `time.started`. */
	readonly startedAt?: number;
};

/** Running jobs owned by one session, split by what the key should call them. */
export type RunningJobCounts = {
	/** Running shell commands. */
	readonly commands: number;
	/** Every other running job kind (subagent, image, video, codemode, unknown). */
	readonly jobs: number;
};

export const EMPTY_JOB_COUNTS: RunningJobCounts = { commands: 0, jobs: 0 };

/**
 * Parses the job endpoint's `{ data: [...] }` envelope (or a bare array). Returns `undefined` for a
 * malformed payload so the connection can keep its last good snapshot instead of dropping every
 * running command and briefly showing sessions as done.
 */
export function parseRunningJobs(payload: unknown): RunningJobRecord[] | undefined {
	const container = payload && typeof payload === "object" ? (payload as { data?: unknown }) : undefined;
	const rows = Array.isArray(payload) ? payload : Array.isArray(container?.data) ? container.data : undefined;

	if (!rows) {
		return undefined;
	}

	const jobs: RunningJobRecord[] = [];

	for (const row of rows) {
		if (!row || typeof row !== "object" || Array.isArray(row)) {
			continue;
		}

		const record = row as {
			sessionID?: unknown;
			kind?: unknown;
			status?: unknown;
			time?: { started?: unknown };
		};
		const sessionID = typeof record.sessionID === "string" ? record.sessionID.trim() : "";

		if (!sessionID) {
			continue;
		}

		jobs.push({
			sessionID,
			kind: typeof record.kind === "string" ? record.kind : undefined,
			status: typeof record.status === "string" ? record.status : undefined,
			startedAt: typeof record.time?.started === "number" ? record.time.started : undefined,
		});
	}

	return jobs;
}

/**
 * Counts running jobs per owning session. A job with an explicit non-running status is ignored; a
 * running image job stops counting after {@link IMAGE_JOB_LIFETIME_MS}; a missing start time is
 * treated as current (fail open). Every other kind counts indefinitely while the endpoint reports
 * it running, including a shell started before the session's latest turn: the deck should not say
 * DONE while a command the user can still see is alive. This deliberately differs from the
 * 30-minute auto-review hint window in OpenChamber's session-work runtime.
 */
export function countRunningJobs(
	jobs: readonly RunningJobRecord[],
	now = Date.now(),
): Map<string, RunningJobCounts> {
	const counts = new Map<string, RunningJobCounts>();

	for (const job of jobs) {
		if (job.status !== undefined && job.status !== "running") {
			continue;
		}

		if (job.kind === "image" && isExpiredImage(job.startedAt, now)) {
			continue;
		}

		const current = counts.get(job.sessionID) ?? EMPTY_JOB_COUNTS;
		const next =
			job.kind === "shell"
				? { commands: current.commands + 1, jobs: current.jobs }
				: { commands: current.commands, jobs: current.jobs + 1 };

		counts.set(job.sessionID, next);
	}

	return counts;
}

/**
 * The snapshot to use for the next render. A malformed/failed fetch returns the previous snapshot,
 * so a transient job-endpoint failure cannot turn a running command back into DONE.
 */
export function nextRunningJobs(
	previous: ReadonlyMap<string, RunningJobCounts>,
	payload: unknown,
	now = Date.now(),
): ReadonlyMap<string, RunningJobCounts> {
	const jobs = parseRunningJobs(payload);

	return jobs ? countRunningJobs(jobs, now) : previous;
}

/** Whether two snapshots carry the same counts, so a poll with no change can skip a repaint. */
export function sameRunningJobs(
	left: ReadonlyMap<string, RunningJobCounts>,
	right: ReadonlyMap<string, RunningJobCounts>,
): boolean {
	if (left === right) {
		return true;
	}

	if (left.size !== right.size) {
		return false;
	}

	for (const [id, counts] of left) {
		const other = right.get(id);

		if (!other || other.commands !== counts.commands || other.jobs !== counts.jobs) {
			return false;
		}
	}

	return true;
}

function isExpiredImage(startedAt: number | undefined, now: number): boolean {
	if (startedAt === undefined || !Number.isFinite(startedAt)) {
		return false;
	}

	return now - startedAt > IMAGE_JOB_LIFETIME_MS;
}
