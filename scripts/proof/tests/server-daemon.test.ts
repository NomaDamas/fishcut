// The Proof runner's daemon helper with its default command starts the real daemon (apps/server/main.ts):
// /health answers the build id on the port (with the token) and on the 0600 socket, and stopping removes the socket.
import { describe, expect, test } from "bun:test";
import { existsSync, statSync } from "node:fs";
import { startDaemon } from "../e2e/daemon.ts";

describe("lib/daemon.sh default command", () => {
	test("starts apps/server/main.ts, reaches /health by port and socket, and stops it", async () => {
		// An empty FISHCUT_DAEMON_CMD means "use the default" to daemon.sh, even when the caller's env sets one.
		const daemon = await startDaemon({
			attach: false,
			env: { FISHCUT_DAEMON_CMD: "" },
		});
		try {
			const health = JSON.parse(daemon.health) as {
				build_id: string;
				git_sha: string;
				pid: number;
			};
			expect(health.build_id).toMatch(/^[0-9a-f]{12}-\d+$|^unknown-\d+$/);
			expect(statSync(daemon.socket).mode & 0o777).toBe(0o600);
			// the port needs the per-start token, which daemon.sh read from daemon.json and json() sends
			expect(daemon.token).toMatch(/^[0-9a-f]{64}$/);
			const launch = await daemon.launchUrl();
			expect(launch).toMatch(
				new RegExp(`^${daemon.url}/launch\\?key=[0-9a-f]{64}$`),
			);
			expect(launch).not.toContain(daemon.token);
			expect(await daemon.launchUrl()).toBe(launch);
			expect((await fetch(`${daemon.url}/health`)).status).toBe(401);
			expect(await daemon.json("/health")).toMatchObject({
				build_id: health.build_id,
			});
			expect(await daemon.socketJson("/health")).toMatchObject({
				build_id: health.build_id,
			});
			const projects = (await daemon.json("/api/projects")) as {
				ok: boolean;
				projects: unknown[];
			};
			expect(projects).toEqual({ ok: true, projects: [] });
		} finally {
			await daemon.stop();
		}
		expect(existsSync(daemon.socket)).toBe(false);
	}, 40_000);
});
