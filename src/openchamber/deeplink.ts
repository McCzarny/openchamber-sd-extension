import { execFile } from "node:child_process";

const SESSION_ID_PATTERN = /^[^\p{Cc}]+$/u;

/**
 * Builds the OpenChamber desktop deep link for a session.
 *
 * Keeping this pure makes it testable without ever launching the user's app.
 */
export function sessionDeepLink(id: string): string {
	const trimmed = id.trim();

	if (!trimmed || trimmed.length > 200 || !SESSION_ID_PATTERN.test(trimmed)) {
		throw new Error("Invalid session id");
	}

	return `openchamber://session/${encodeURIComponent(trimmed)}`;
}

export type OpenInvocation = {
	readonly command: string;
	readonly args: readonly string[];
};

/** Platform-specific command used to hand a URL to the desktop app. */
export function openInvocation(url: string, platform: NodeJS.Platform = process.platform): OpenInvocation {
	switch (platform) {
		case "darwin":
			return { command: "open", args: [url] };
		case "win32":
			return { command: "cmd", args: ["/c", "start", "", url] };
		default:
			return { command: "xdg-open", args: [url] };
	}
}

/**
 * Opens a session in OpenChamber. The returned promise rejects when the platform opener fails, so
 * the action can show an alert instead of silently doing nothing.
 */
export function openSession(id: string, platform: NodeJS.Platform = process.platform): Promise<void> {
	const invocation = openInvocation(sessionDeepLink(id), platform);

	return new Promise((resolve, reject) => {
		execFile(
			invocation.command,
			[...invocation.args],
			{ timeout: 8_000, windowsHide: true },
			(error) => (error ? reject(error) : resolve()),
		);
	});
}
