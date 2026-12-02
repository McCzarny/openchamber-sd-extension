// Read-only smoke test against the live local OpenChamber server.
//
// It never opens a deep link, sends a prompt, answers input, or archives anything. Run with:
//   npm run smoke
import { OpenChamberConnection } from "../src/openchamber/connection.ts";
import { sessionSubtitle } from "../src/openchamber/status.ts";
import { candidates } from "../src/target.ts";

const connection = new OpenChamberConnection();

await connection.refresh();

/** The last-user-message lookup is deliberately non-blocking; wait briefly so the smoke shows it. */
async function waitForLastUserMessages(timeoutMs = 8_000): Promise<void> {
	const deadline = Date.now() + timeoutMs;

	while (Date.now() < deadline) {
		if (connection.pendingLastUserMessageLookups === 0 && !connection.pendingJobRefresh) {
			return;
		}

		await new Promise((resolve) => setTimeout(resolve, 25));
	}
}

await waitForLastUserMessages();

const ordered = candidates(connection.sessions, { mode: "auto", slotMode: "number", scope: "all" });

function subtitleOf(session: (typeof connection.sessions)[number]): string {
	return sessionSubtitle(
		session.directory,
		session.agent,
		session.pending,
		session.id,
		session.subagents,
		session.runningCommands !== undefined || session.runningJobs !== undefined
			? { commands: session.runningCommands ?? 0, jobs: session.runningJobs ?? 0 }
			: undefined,
	);
}

console.log(
	JSON.stringify(
		{
			state: connection.state,
			url: connection.url,
			version: connection.version,
			error: connection.error,
			sessionCount: connection.sessions.length,
			topLevelCount: connection.sessions.filter((session) => session.parentID === undefined).length,
			subagentCount: connection.sessions.filter((session) => session.parentID !== undefined).length,
			order: "last-user-message (default, priority groups first)",
			orderedIDs: ordered.slice(0, 10).map((session) => session.id),
			ordered: ordered.slice(0, 10).map((session) => ({
				id: session.id.slice(0, 12),
				title: session.title.slice(0, 48),
				status: session.status,
				parentID: session.parentID?.slice(0, 12),
				created: session.created,
				updated: session.updated,
				lastUserMessageAt: session.lastUserMessageAt,
				lastUserMessageAtISO:
					session.lastUserMessageAt === undefined ? null : new Date(session.lastUserMessageAt).toISOString(),
				runningCommands: session.runningCommands ?? null,
				runningJobs: session.runningJobs ?? null,
				subtitle: subtitleOf(session),
			})),
			lastUserMessageTimes: Object.fromEntries(
				connection.sessions
					.slice(0, 12)
					.map((session) => [session.id.slice(0, 12), session.lastUserMessageAt ?? null]),
			),
			parentsWithSubagents: connection.sessions
				.filter((session) => session.subagents !== undefined)
				.map((session) => ({
					id: session.id.slice(0, 12),
					title: session.title.slice(0, 48),
					status: session.status,
					subagents: session.subagents,
					runningCommands: session.runningCommands ?? null,
					runningJobs: session.runningJobs ?? null,
					subtitle: subtitleOf(session),
				})),
			first: connection.sessions.slice(0, 3).map((session) => ({
				id: session.id.slice(0, 12),
				title: session.title.slice(0, 48),
				status: session.status,
				pending: session.pending,
				parentID: session.parentID?.slice(0, 12),
				subagents: session.subagents,
				runningCommands: session.runningCommands ?? null,
				runningJobs: session.runningJobs ?? null,
				lastUserMessageAt: session.lastUserMessageAt,
				subtitle: subtitleOf(session),
				contextTokens: session.contextTokens,
			})),
		},
		null,
		2,
	),
);

await connection.refreshUsage("opencode-go");

const snapshot = connection.usageFor("opencode-go");

console.log(
	JSON.stringify(
		{
			usageError: connection.usageErrorFor("opencode-go"),
			provider: snapshot?.providerName,
			windows: Object.fromEntries(
				Object.entries(snapshot?.windows ?? {}).map(([key, meter]) => [
					key,
					meter ? { used: meter.usedPercent, remaining: meter.remainingPercent, resetsAt: meter.resetsAt } : null,
				]),
			),
		},
		null,
		2,
	),
);

await connection.refreshProviders();
console.log("providers", connection.providers);

connection.stop();
