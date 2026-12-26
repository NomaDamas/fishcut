// #1014: the CLI (and so the desktop window, which asks the CLI for its URL) attaches to a daemon whose build
// differs from its own program folder's. Idle and from the same program folder -> stopped and started again with one
// notice line; busy (a window stream, an open drag) -> a warning with the stop command, the daemon untouched;
// FISHCUT_KEEP_DAEMON=1 / --keep-daemon -> warning only; a daemon that does not report its activity (before #1014)
// is never stopped. #1812: a daemon from another program folder (another checkout, the app) is never stopped
// either: warning only, also when it is idle. Real daemons on temp data folders; the "old build" is
// FISHCUT_BUILD_SHA / FISHCUT_BUILD_STAMP in the old daemon's environment.
import {
	afterAll,
	beforeAll,
	describe,
	expect,
	setDefaultTimeout,
	test,
} from "bun:test";
import { mkdirSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { PROGRAM_ROOT } from "@fishcut/core/program-root";
import { buildIdentity } from "../../server/src/build.ts";
import { DaemonClient, defaultEndpoint } from "../src/client.ts";
import {
	cleanup,
	cli,
	type RunningDaemon,
	startDaemon,
	tempDir,
} from "./helpers.ts";

setDefaultTimeout(60_000);

const OLD_SHA = "0000000000000000000000000000000000001014";
const local = buildIdentity();
const temps: string[] = [];
const daemons: RunningDaemon[] = [];
// These tests need the CLI to restart an idle daemon, so a developer's FISHCUT_KEEP_DAEMON=1 must not leak in. The
// "opting out" tests set it themselves.
let keepDaemon: string | undefined;
beforeAll(() => {
	keepDaemon = process.env.FISHCUT_KEEP_DAEMON;
	delete process.env.FISHCUT_KEEP_DAEMON;
});
afterAll(async () => {
	if (keepDaemon !== undefined) process.env.FISHCUT_KEEP_DAEMON = keepDaemon;
	for (const d of daemons) await d.stop().catch(() => {});
	for (const t of temps) {
		// a daemon the CLI started is detached: stop it through the CLI before removing its folder
		await cli(join(t, "data"), ["stop"]).catch(() => {});
		cleanup(t);
	}
});

function alive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

async function oldDaemon(env: Record<string, string>) {
	const root = tempDir("fc-stale.");
	temps.push(root);
	const d = await startDaemon(root, env);
	daemons.push(d);
	return d;
}

async function socketJson(
	d: RunningDaemon,
	path: string,
	init?: RequestInit,
	// biome-ignore lint/suspicious/noExplicitAny: test reads whatever the daemon answered
): Promise<any> {
	const res = await fetch(`http://localhost${path}`, {
		...init,
		unix: d.socket,
	});
	return res.json();
}

// 066600d99, c489006e3: the current daemon counts one presence stream for each window. Closing one frees only its own stream.
test("independently opened windows keep presence in sync across close orders", async () => {
	const daemon = await oldDaemon({});
	for (const order of [[0], [1, 0], [2, 0, 1]]) {
		const controllers: AbortController[] = [];
		try {
			for (let i = 0; i < order.length; i++) {
				const abort = new AbortController();
				controllers.push(abort);
				const opened = await fetch("http://localhost/api/presence", {
					unix: daemon.socket,
					signal: abort.signal,
				});
				expect(opened.status).toBe(200);
			}
			expect((await socketJson(daemon, "/health")).activity.streams).toBe(
				order.length,
			);
			for (const [closed, index] of order.entries()) {
				controllers[index]?.abort();
				const expected = order.length - closed - 1;
				const deadline = Date.now() + 5000;
				let count = (await socketJson(daemon, "/health")).activity.streams;
				while (count !== expected && Date.now() < deadline) {
					await Bun.sleep(20);
					count = (await socketJson(daemon, "/health")).activity.streams;
				}
				expect(count, `order ${order} after closing ${index}`).toBe(expected);
			}
		} finally {
			for (const item of controllers) item.abort();
		}
	}
});

describe("an idle daemon with an older build is restarted", () => {
	test("git sha differs: stopped, a new daemon of this checkout answers, one notice line", async () => {
		const d = await oldDaemon({ FISHCUT_BUILD_SHA: OLD_SHA });
		const before = await socketJson(d, "/health");
		expect(before.git_sha).toBe(OLD_SHA);
		expect(before.idle).toBe(true);
		expect(before.activity).toEqual({
			jobs: 0,
			gestures: 0,
			streams: 0,
			unsaved: 0,
		});

		const r = await cli(d.dataDir, ["health", "--json"]);
		expect(r.code).toBe(0);
		expect(r.json.git_sha).toBe(local.git_sha);
		expect(r.json.source_stamp).toBe(local.source_stamp);
		expect(r.json.pid).not.toBe(d.pid);
		expect(r.json.started).toBe(true);
		expect(r.json.restarted.pid).toBe(d.pid);
		expect(r.json.restarted.differences).toEqual(["git_sha"]);
		expect(alive(d.pid)).toBe(false);
		const lines = r.stderr.trim().split("\n");
		expect(lines).toHaveLength(1);
		expect(lines[0]).toContain(
			`restarted the daemon: pid ${d.pid} ran a different build of this program folder`,
		);

		// attaching again to the new daemon: same build, nothing printed
		const again = await cli(d.dataDir, ["health", "--json"]);
		expect(again.json.pid).toBe(r.json.pid);
		expect(again.json.started).toBe(false);
		expect(again.stderr).toBe("");
	});

	test("same git sha, different source stamp (a dirty tree): restarted too", async () => {
		const d = await oldDaemon({ FISHCUT_BUILD_STAMP: "0ld0ld0ld0ld0ld0" });
		const r = await cli(d.dataDir, ["health", "--json"]);
		expect(r.json.restarted.differences).toEqual(["source_stamp"]);
		expect(r.json.source_stamp).toBe(local.source_stamp);
		expect(alive(d.pid)).toBe(false);
	});

	test("web-url (the desktop window's call) restarts it as well and answers the new daemon's launch URL", async () => {
		const d = await oldDaemon({ FISHCUT_BUILD_SHA: OLD_SHA });
		const r = await cli(d.dataDir, ["web-url", "--json"]);
		expect(r.code).toBe(0);
		expect(String(r.json.url)).toContain("/launch?key=");
		expect(r.stderr).toContain("restarted the daemon");
		expect(alive(d.pid)).toBe(false);
	});
});

describe("a busy daemon with an older build keeps running", () => {
	test("an open window stream: warning with the stop command, same daemon answers", async () => {
		const d = await oldDaemon({ FISHCUT_BUILD_SHA: OLD_SHA });
		const abort = new AbortController();
		const stream = await fetch("http://localhost/api/presence", {
			unix: d.socket,
			signal: abort.signal,
		});
		const reader = stream.body?.getReader();
		const hello = new TextDecoder().decode((await reader?.read())?.value);
		expect(hello).toContain("event: hello");
		expect(hello).toContain(OLD_SHA);
		try {
			const health = await socketJson(d, "/health");
			expect(health.activity.streams).toBe(1);
			expect(health.idle).toBe(false);

			const r = await cli(d.dataDir, ["health", "--json"]);
			expect(r.code).toBe(0);
			expect(r.json.pid).toBe(d.pid);
			expect(r.json.started).toBe(false);
			expect(r.json.stale.activity.streams).toBe(1);
			expect(r.stderr).toContain("warning: the daemon");
			expect(r.stderr).toContain("it is busy (1 open window stream)");
			expect(r.stderr).toContain(
				`bun apps/cli/main.ts stop --data-dir ${d.dataDir}`,
			);
			expect(alive(d.pid)).toBe(true);

			// the daemon itself refuses a conditional shutdown while busy (a client racing a new job loses)
			const refused = await socketJson(d, "/api/shutdown", {
				method: "POST",
				body: JSON.stringify({ if_idle: true }),
			});
			expect(refused.ok).toBe(false);
			expect(refused.error.code).toBe("daemon_busy");
			expect(alive(d.pid)).toBe(true);
		} finally {
			abort.abort();
		}
		// the window went away: idle again, the next CLI restarts it
		for (let i = 0; i < 50; i++) {
			if ((await socketJson(d, "/health")).idle) break;
			await Bun.sleep(50);
		}
		const after = await cli(d.dataDir, ["health", "--json"]);
		expect(after.json.restarted.pid).toBe(d.pid);
	});

	test("an open drag (gesture): warning, untouched; after commit it is restarted", async () => {
		const d = await oldDaemon({ FISHCUT_BUILD_SHA: OLD_SHA });
		const dir = join(d.dataDir, "..", "proj");
		mkdirSync(dir);
		const opened = await socketJson(d, "/api/projects/open", {
			method: "POST",
			body: JSON.stringify({ path: dir, create: true }),
		});
		const id = opened.project.id;
		const begun = await socketJson(d, `/api/projects/${id}/gesture/begin`, {
			method: "POST",
			body: JSON.stringify({ label: "drag" }),
		});
		const r = await cli(d.dataDir, ["health", "--json"]);
		expect(r.json.pid).toBe(d.pid);
		expect(r.stderr).toContain("it is busy (1 open drag)");
		expect(alive(d.pid)).toBe(true);

		await socketJson(d, `/api/projects/${id}/gesture/cancel`, {
			method: "POST",
			body: JSON.stringify({ gesture_id: begun.gesture_id }),
		});
		const after = await cli(d.dataDir, ["health", "--json"]);
		expect(after.json.restarted.pid).toBe(d.pid);
		expect(alive(d.pid)).toBe(false);
		rmSync(dir, { recursive: true, force: true });
	});
});

// #2509: what fishcut.app asks for when it opens a window, so an app that was replaced never keeps the old daemon only
// because a window or a phone is connected to it.
describe("--over-windows restarts an older build under open windows, but not under work", () => {
	const openWindow = async (d: RunningDaemon) => {
		const abort = new AbortController();
		await fetch("http://localhost/api/presence", {
			unix: d.socket,
			signal: abort.signal,
		});
		expect((await socketJson(d, "/health")).activity.streams).toBe(1);
		return abort;
	};

	test("an open window: restarted, and the answer says so with the new daemon's launch URL", async () => {
		const d = await oldDaemon({ FISHCUT_BUILD_SHA: OLD_SHA });
		const window = await openWindow(d);
		try {
			const r = await cli(d.dataDir, ["web-url", "--over-windows", "--json"]);
			expect(r.code).toBe(0);
			expect(r.json.restarted.pid).toBe(d.pid);
			expect(r.json.stale).toBeUndefined();
			expect(alive(d.pid)).toBe(false);
			expect(String(r.json.url)).toContain("/launch?key=");
			const health = await cli(d.dataDir, ["health", "--json"]);
			expect(health.json.git_sha).toBe(local.git_sha);
		} finally {
			window.abort();
		}
	});

	test("an open drag under a window: kept and `waiting`; the same call after it restarts the daemon", async () => {
		const d = await oldDaemon({ FISHCUT_BUILD_SHA: OLD_SHA });
		const window = await openWindow(d);
		try {
			const opened = await socketJson(d, "/api/projects/open", {
				method: "POST",
				body: JSON.stringify({
					path: join(d.dataDir, "..", "proj"),
					create: true,
				}),
			});
			const gesture = `/api/projects/${opened.project.id}/gesture`;
			const begun = await socketJson(d, `${gesture}/begin`, {
				method: "POST",
				body: JSON.stringify({ label: "drag" }),
			});
			const held = await cli(d.dataDir, [
				"web-url",
				"--over-windows",
				"--json",
			]);
			expect(held.json.stale).toMatchObject({ pid: d.pid, waiting: true });
			expect(held.stderr).toContain("it is busy (1 open drag");
			expect(alive(d.pid)).toBe(true);
			// the daemon refuses by itself too: work that starts after the client looked still wins
			const refused = await socketJson(d, "/api/shutdown", {
				method: "POST",
				body: JSON.stringify({ if_free: true }),
			});
			expect(refused.error.code).toBe("daemon_busy");

			await socketJson(d, `${gesture}/cancel`, {
				method: "POST",
				body: JSON.stringify({ gesture_id: begun.gesture_id }),
			});
			const after = await cli(d.dataDir, [
				"web-url",
				"--over-windows",
				"--json",
			]);
			expect(after.json.restarted.pid).toBe(d.pid);
		} finally {
			window.abort();
		}
	});

	test("FISHCUT_KEEP_DAEMON=1 and another program folder still keep it, and nothing is waited for", async () => {
		const d = await oldDaemon({ FISHCUT_BUILD_SHA: OLD_SHA });
		const kept = await cli(d.dataDir, ["web-url", "--over-windows", "--json"], {
			env: { FISHCUT_KEEP_DAEMON: "1" },
		});
		expect(kept.json.stale.pid).toBe(d.pid);
		expect(kept.json.stale.waiting).toBeUndefined();
		const foreign = await new DaemonClient(
			{ dataDir: d.dataDir, socket: d.socket },
			() => local,
			() => "/Applications/fishcut.app/Contents/Resources/fishcut",
		).ensure({ start: true, keep: false, overWindows: true });
		expect(foreign.health.pid).toBe(d.pid);
		expect(foreign.stale?.waiting).toBeUndefined();
		expect(alive(d.pid)).toBe(true);
	});
});

describe("a daemon from another program folder is never restarted (#1812)", () => {
	/** This CLI as if it ran from `folder` (another checkout, or the app): the daemon is real, the client's folder is not. */
	function clientIn(d: RunningDaemon, folder: string) {
		const endpoint = defaultEndpoint({ dataDir: d.dataDir });
		return new DaemonClient(
			endpoint,
			() => local,
			() => folder,
		);
	}

	// c1add7f24, 08ec4db04, 9fd104744: ownership and idle state jointly determine whether a
	// stale daemon is replaced. Exercise the full product against real isolated daemon processes.
	for (const foreign of [false, true])
		for (const busy of [false, true]) {
			test(`stale daemon restart: foreign=${foreign} busy=${busy}`, async () => {
				const d = await oldDaemon({ FISHCUT_BUILD_SHA: OLD_SHA });
				if (busy) {
					const opened = await socketJson(d, "/api/projects/open", {
						method: "POST",
						body: JSON.stringify({
							path: join(d.dataDir, "../gesture"),
							create: true,
						}),
					});
					await socketJson(
						d,
						`/api/projects/${opened.project.id}/gesture/begin`,
						{ method: "POST", body: JSON.stringify({ label: "held" }) },
					);
				}
				const health = await socketJson(d, "/health");
				expect(health.idle).toBe(!busy);
				expect(health.activity.gestures).toBe(busy ? 1 : 0);
				const client = clientIn(
					d,
					foreign ? join(d.dataDir, "other-program") : PROGRAM_ROOT,
				);
				const next = await client.ensure({ start: true, keep: false });
				expect(next.restarted !== undefined).toBe(!foreign && !busy);
				expect(next.health.pid === d.pid).toBe(foreign || busy);
			});
		}
	test("idle, a different build, another program folder: same pid, one warning, no shutdown request", async () => {
		const d = await oldDaemon({ FISHCUT_BUILD_SHA: OLD_SHA });
		const health = await socketJson(d, "/health");
		expect(health.idle).toBe(true);
		// the daemon says which program folder it runs from: the folder of this checkout
		expect(health.program_root).toBe(PROGRAM_ROOT);

		const lines: string[] = [];
		const client = clientIn(
			d,
			"/Applications/fishcut.app/Contents/Resources/fishcut",
		);
		const ensured = await client.ensure({
			start: true,
			keep: false,
			notice: (line) => lines.push(line),
		});
		expect(ensured.started).toBe(false);
		expect(ensured.restarted).toBeUndefined();
		expect(ensured.health.pid).toBe(d.pid);
		expect(ensured.stale?.program_root).toBe(PROGRAM_ROOT);
		expect(alive(d.pid)).toBe(true);
		expect(lines).toHaveLength(1);
		expect(lines[0]).toContain("warning: the daemon");
		expect(lines[0]).toContain(
			`it runs from another program folder (${PROGRAM_ROOT})`,
		);
		expect(lines[0]).toContain("so it keeps running");
		expect(lines[0]).not.toContain("older build");
		expect(lines[0]).not.toContain("older code");
		// a second call and a third from yet another folder see the same daemon
		const other = await clientIn(d, "/tmp/another-checkout").ensure({
			start: true,
			keep: false,
		});
		expect(other.health.pid).toBe(d.pid);
		expect((await socketJson(d, "/health")).pid).toBe(d.pid);
	});

	test("the same build from another program folder is not worth a word", async () => {
		const d = await oldDaemon({});
		const lines: string[] = [];
		const ensured = await clientIn(d, "/tmp/another-checkout").ensure({
			start: true,
			keep: false,
			notice: (line) => lines.push(line),
		});
		expect(ensured.health.pid).toBe(d.pid);
		expect(ensured.stale).toBeUndefined();
		expect(lines).toEqual([]);
	});

	test("the same program folder under another spelling (a symlink) still restarts it", async () => {
		const d = await oldDaemon({ FISHCUT_BUILD_SHA: OLD_SHA });
		const link = join(tempDir("fc-link."), "program");
		temps.push(join(link, ".."));
		symlinkSync(PROGRAM_ROOT, link);
		const lines: string[] = [];
		const ensured = await clientIn(d, link).ensure({
			start: true,
			keep: false,
			notice: (line) => lines.push(line),
		});
		expect(ensured.restarted?.pid).toBe(d.pid);
		expect(ensured.health.pid).not.toBe(d.pid);
		expect(alive(d.pid)).toBe(false);
	});

	test("a daemon that does not name its program folder (before #1812) is left running with a warning", async () => {
		const root = tempDir("fc-stale.");
		temps.push(root);
		const dataDir = join(root, "data");
		mkdirSync(dataDir, { recursive: true });
		const requests: string[] = [];
		const server = Bun.serve({
			unix: join(dataDir, "daemon.sock"),
			fetch(req) {
				const path = new URL(req.url).pathname;
				requests.push(`${req.method} ${path}`);
				if (path === "/health")
					return Response.json({
						build_id: "a3dd79329eb4-1",
						git_sha: OLD_SHA,
						source_stamp: "0ld0ld0ld0ld0ld0",
						pid: process.pid,
						activity: { jobs: 0, gestures: 0, streams: 0, unsaved: 0 },
						idle: true,
					});
				return Response.json({ ok: true, commands: [] });
			},
		});
		try {
			const r = await cli(dataDir, ["commands", "--json"]);
			expect(r.code).toBe(0);
			expect(r.stderr).toContain("it does not report its program folder");
			expect(requests).not.toContain("POST /api/shutdown");
		} finally {
			await server.stop(true);
		}
	});
});

describe("opting out", () => {
	test("FISHCUT_KEEP_DAEMON=1 and --keep-daemon only warn; --no-start too", async () => {
		const d = await oldDaemon({ FISHCUT_BUILD_SHA: OLD_SHA });
		const env = await cli(d.dataDir, ["health", "--json"], {
			env: { FISHCUT_KEEP_DAEMON: "1" },
		});
		expect(env.json.pid).toBe(d.pid);
		expect(env.stderr).toContain("FISHCUT_KEEP_DAEMON=1 keeps it");
		const flag = await cli(d.dataDir, ["health", "--json", "--keep-daemon"]);
		expect(flag.json.pid).toBe(d.pid);
		expect(flag.stderr).toContain("keeps it");
		const noStart = await cli(d.dataDir, ["health", "--json", "--no-start"]);
		expect(noStart.json.pid).toBe(d.pid);
		expect(noStart.stderr).toContain("--no-start keeps it");
		expect(alive(d.pid)).toBe(true);
	});
});

describe("a daemon that predates #1014", () => {
	test("no activity in /health: warning only, never asked to shut down", async () => {
		const root = tempDir("fc-stale.");
		temps.push(root);
		const dataDir = join(root, "data");
		mkdirSync(dataDir, { recursive: true });
		const requests: string[] = [];
		const server = Bun.serve({
			unix: join(dataDir, "daemon.sock"),
			fetch(req) {
				const path = new URL(req.url).pathname;
				requests.push(`${req.method} ${path}`);
				if (path === "/health")
					return Response.json({
						build_id: "eea5bf72aaaa-1",
						git_sha: OLD_SHA,
						pid: process.pid,
					});
				return Response.json({ ok: true, commands: [] });
			},
		});
		try {
			const r = await cli(dataDir, ["commands", "--json"]);
			expect(r.code).toBe(0);
			expect(r.stderr).toContain("it does not report whether it is busy");
			expect(requests).not.toContain("POST /api/shutdown");
		} finally {
			await server.stop(true);
		}
	});
});
