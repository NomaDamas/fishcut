// #1812: a restarted daemon keeps what the person set up. The remote mode (FISHCUT_PORT + FISHCUT_PUBLIC_URL, #1637)
// is read back from the data folder when the next start names nothing, and the projects the old daemon had open are
// open again. The restart is the one that hurt: an idle daemon of the same program folder at another build is
// restarted by the next CLI (#1014), with no remote environment and nothing said about projects. Real daemons and the
// real CLI on temp data folders; the "old build" is FISHCUT_BUILD_SHA in the old daemon's environment.
import {
	afterAll,
	beforeAll,
	describe,
	expect,
	setDefaultTimeout,
	test,
} from "bun:test";
import {
	existsSync,
	mkdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { freePort } from "../../../scripts/test-port.ts";
import {
	cleanup,
	cli,
	type RunningDaemon,
	rawRequest,
	startDaemon,
	tempDir,
} from "./helpers.ts";

setDefaultTimeout(90_000);

const OLD_SHA = "0000000000000000000000000000000000001812";
const PUBLIC_URL = "https://fishcut-1812.example.ts.net:8444";
const PUBLIC_HOST = "fishcut-1812.example.ts.net:8444";
const REMOTE_ENV = (port: number) => ({
	FISHCUT_PORT: String(port),
	FISHCUT_PUBLIC_URL: PUBLIC_URL,
});

const temps: string[] = [];
const daemons: RunningDaemon[] = [];
let keepDaemon: string | undefined;
beforeAll(() => {
	// A CLI that restarts an idle daemon is the point of these tests: a developer's FISHCUT_KEEP_DAEMON=1 must not leak in.
	keepDaemon = process.env.FISHCUT_KEEP_DAEMON;
	delete process.env.FISHCUT_KEEP_DAEMON;
	// A plain start must not see the developer's remote mode either (scripts/test-preload.ts drops these too).
	for (const name of ["FISHCUT_PUBLIC_URL", "FISHCUT_PORT", "FISHCUT_HOST"])
		delete process.env[name];
});
afterAll(async () => {
	if (keepDaemon !== undefined) process.env.FISHCUT_KEEP_DAEMON = keepDaemon;
	for (const d of daemons) await d.stop().catch(() => {});
	for (const t of temps) {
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

function workspace(): { root: string; dataDir: string } {
	// /tmp is /private/tmp on macOS: the daemon names projects by their physical path
	const root = realpathSync(tempDir("fc-keep."));
	temps.push(root);
	return { root, dataDir: join(root, "data") };
}

async function socketJson(
	dataDir: string,
	path: string,
	init?: RequestInit,
	// biome-ignore lint/suspicious/noExplicitAny: test reads whatever the daemon answered
): Promise<any> {
	const res = await fetch(`http://localhost${path}`, {
		...init,
		unix: join(dataDir, "daemon.sock"),
	});
	return res.json();
}

const post = (dataDir: string, path: string, body: unknown) =>
	socketJson(dataDir, path, { method: "POST", body: JSON.stringify(body) });

/** Open a project by path on the socket, the way `open` and the home screen do. */
async function openProject(dataDir: string, folder: string, create = true) {
	const answer = await post(dataDir, "/api/projects/open", {
		path: folder,
		create,
		name: folder.split("/").at(-1),
	});
	expect(answer.ok).toBe(true);
	return answer.project as { id: string; path: string; opened_at: string };
}

async function openPaths(dataDir: string): Promise<string[]> {
	const answer = await socketJson(dataDir, "/api/projects");
	return (answer.projects as { path: string }[]).map((p) => p.path);
}

describe("the remote mode survives a restart", () => {
	test("stop, then a plain health with no remote environment: the public URL and the port are the same", async () => {
		const { dataDir } = workspace();
		const port = freePort();
		const first = await cli(dataDir, ["health", "--json"], {
			env: REMOTE_ENV(port),
		});
		expect(first.code).toBe(0);
		expect(first.json.started).toBe(true);
		expect(first.json.public_url).toBe(PUBLIC_URL);
		expect(first.json.port).toBe(port);
		// the remote mode is written down by the daemon that runs it, not by the CLI, with the same mode as daemon.json
		const file = join(dataDir, "remote.json");
		expect(statSync(file).mode & 0o777).toBe(0o600);
		expect(JSON.parse(readFileSync(file, "utf8"))).toMatchObject({
			public_url: PUBLIC_URL,
			host: "127.0.0.1",
			port,
		});

		expect((await cli(dataDir, ["stop", "--json"])).json.stopped).toBe(true);
		// the daemon answers the shutdown and then exits
		for (let i = 0; i < 100 && alive(first.json.pid); i++) await Bun.sleep(50);
		expect(alive(first.json.pid)).toBe(false);

		const second = await cli(dataDir, ["health", "--json"]);
		expect(second.code).toBe(0);
		expect(second.json.started).toBe(true);
		expect(second.json.pid).not.toBe(first.json.pid);
		expect(second.json.public_url).toBe(PUBLIC_URL);
		expect(second.json.port).toBe(port);
		const web = await cli(dataDir, ["web-url", "--json"]);
		expect(web.json.public_url).toBe(PUBLIC_URL);
		// the desktop window still opens the loopback launch address (#1810)
		expect(web.json.url).toStartWith(`http://127.0.0.1:${port}/launch?key=`);
		const log = readFileSync(join(dataDir, "daemon.log"), "utf8");
		expect(log).toContain("remote mode kept from the last start");
	});

	// 7e4ae6ad0: a normal relaunch returns to the last chosen address. Changing
	// one remote setting must preserve the other across later, unconfigured starts.
	test("partial address changes survive repeated plain CLI restarts in either order", async () => {
		for (const first of ["port", "origin"] as const) {
			const { dataDir } = workspace();
			let port = freePort();
			let origin = `https://initial-${first}.example.test`;
			let lastPid = 0;
			const launch = async (env: Record<string, string>) => {
				const result = await cli(dataDir, ["health", "--json"], { env });
				expect(result.code, result.stderr).toBe(0);
				expect(result.json).toMatchObject({
					started: true,
					port,
					public_url: origin,
				});
				expect(result.json.pid).not.toBe(lastPid);
				lastPid = result.json.pid;
				expect(
					JSON.parse(readFileSync(join(dataDir, "remote.json"), "utf8")),
				).toMatchObject({
					port,
					public_url: origin,
					host: "127.0.0.1",
				});
			};
			const stop = async () => {
				const result = await cli(dataDir, ["stop", "--json"]);
				expect(result.json.stopped).toBe(true);
				for (let i = 0; i < 100 && alive(lastPid); i++) await Bun.sleep(50);
				expect(alive(lastPid)).toBe(false);
			};
			await launch({ FISHCUT_PUBLIC_URL: origin, FISHCUT_PORT: String(port) });
			for (const setting of [first, first === "port" ? "origin" : "port"]) {
				const env: Record<string, string> = {};
				if (setting === "port") {
					// The old daemon still holds its port, so the new free port must differ.
					port = freePort();
					env.FISHCUT_PORT = String(port);
				} else {
					origin = `https://updated-${first}.example.test:8444`;
					env.FISHCUT_PUBLIC_URL = origin;
				}
				await stop();
				await launch(env);
				await stop();
				await launch({});
			}
			await stop();
			await launch({});
			await stop();
		}
	});

	test("the restart that hurt: an idle daemon at another build of this program folder is restarted by a plain CLI and stays remote", async () => {
		const { root, dataDir } = workspace();
		const port = freePort();
		const old = await startDaemon(
			root,
			{ ...REMOTE_ENV(port), FISHCUT_BUILD_SHA: OLD_SHA },
			dataDir,
			[],
		);
		daemons.push(old);
		expect((await socketJson(dataDir, "/health")).public_url).toBe(PUBLIC_URL);

		const r = await cli(dataDir, ["health", "--json"]);
		expect(r.code).toBe(0);
		expect(r.json.restarted.pid).toBe(old.pid);
		expect(r.stderr).toContain("restarted the daemon");
		expect(r.json.pid).not.toBe(old.pid);
		expect(r.json.public_url).toBe(PUBLIC_URL);
		expect(r.json.port).toBe(port);
	});

	test("a cross-origin POST is still 403 after the inherited-remote restart, and the public origin still passes without a token", async () => {
		const { dataDir } = workspace();
		const port = freePort();
		await cli(dataDir, ["health", "--json"], { env: REMOTE_ENV(port) });
		await cli(dataDir, ["stop", "--json"]);
		const restarted = await cli(dataDir, ["health", "--json"]);
		expect(restarted.json.public_url).toBe(PUBLIC_URL);

		const publicGet = await rawRequest(port, [
			"GET /api/projects HTTP/1.1",
			`Host: ${PUBLIC_HOST}`,
			`Origin: ${PUBLIC_URL}`,
		]);
		expect(publicGet.status).toBe(200);

		const evilOrigin = await rawRequest(port, [
			"POST /api/projects/open HTTP/1.1",
			`Host: ${PUBLIC_HOST}`,
			"Origin: https://evil.example",
			"Content-Length: 0",
		]);
		expect(evilOrigin.status).toBe(403);
		expect(evilOrigin.body).toContain("forbidden_origin");
		const evilHost = await rawRequest(port, [
			"POST /api/projects/open HTTP/1.1",
			"Host: evil.example",
			`Origin: ${PUBLIC_URL}`,
			"Content-Length: 0",
		]);
		expect(evilHost.status).toBe(403);
		expect(evilHost.body).toContain("forbidden_host");
		const crossSite = await rawRequest(port, [
			"POST /api/projects/open HTTP/1.1",
			`Host: ${PUBLIC_HOST}`,
			`Origin: ${PUBLIC_URL}`,
			"Sec-Fetch-Site: cross-site",
			"Sec-Fetch-Mode: cors",
			"Content-Length: 0",
		]);
		expect(crossSite.status).toBe(403);
		expect(crossSite.body).toContain("forbidden_fetch_site");
	});

	test("an explicit empty FISHCUT_PUBLIC_URL goes back to local mode and the file is gone; the next plain start stays local", async () => {
		const { dataDir } = workspace();
		const port = freePort();
		await cli(dataDir, ["health", "--json"], { env: REMOTE_ENV(port) });
		await cli(dataDir, ["stop", "--json"]);

		const local = await cli(dataDir, ["health", "--json"], {
			env: { FISHCUT_PUBLIC_URL: "" },
		});
		expect(local.json.public_url).toBeNull();
		expect(local.json.port).not.toBe(port);
		expect(existsSync(join(dataDir, "remote.json"))).toBe(false);

		await cli(dataDir, ["stop", "--json"]);
		const again = await cli(dataDir, ["health", "--json"]);
		expect(again.json.public_url).toBeNull();
		expect(existsSync(join(dataDir, "remote.json"))).toBe(false);
	});

	test("an explicit new value wins over the saved one and is saved in its place", async () => {
		const { dataDir } = workspace();
		const port = freePort();
		await cli(dataDir, ["health", "--json"], { env: REMOTE_ENV(port) });
		await cli(dataDir, ["stop", "--json"]);
		const other = freePort();
		const r = await cli(dataDir, ["health", "--json"], {
			env: { FISHCUT_PORT: String(other) },
		});
		// the URL is inherited, the port is the one just named
		expect(r.json.public_url).toBe(PUBLIC_URL);
		expect(r.json.port).toBe(other);
		expect(
			JSON.parse(readFileSync(join(dataDir, "remote.json"), "utf8")).port,
		).toBe(other);
	});

	test("a damaged remote.json starts a local daemon and says so in the log", async () => {
		const { dataDir } = workspace();
		mkdirSync(dataDir, { recursive: true, mode: 0o700 });
		writeFileSync(join(dataDir, "remote.json"), "{not json", { mode: 0o600 });
		const r = await cli(dataDir, ["health", "--json"]);
		expect(r.code).toBe(0);
		expect(r.json.public_url).toBeNull();
		const log = readFileSync(join(dataDir, "daemon.log"), "utf8");
		expect(log).toContain("remote.json");
		expect(log).toContain("local mode");
	});
});

describe("the open projects come back after a restart", () => {
	test("a project outside the projects folder is open again, a removed one stays removed, a missing folder is skipped with a log line", async () => {
		const { root, dataDir } = workspace();
		const first = await cli(dataDir, ["health", "--json"]);
		expect(first.json.started).toBe(true);
		const kept = join(root, "outside-kept");
		const removed = join(root, "outside-removed");
		const gone = join(root, "outside-gone");
		const keptProject = await openProject(dataDir, kept);
		const removedProject = await openProject(dataDir, removed);
		await openProject(dataDir, gone);
		// 목록에서 빼기: an explicit close
		expect(
			(await post(dataDir, `/api/projects/${removedProject.id}/close`, {})).ok,
		).toBe(true);
		expect(await openPaths(dataDir)).toEqual([kept, gone]);
		expect(statSync(join(dataDir, "open-projects.json")).mode & 0o777).toBe(
			0o600,
		);

		// a plain stop and a plain start, nothing said about projects
		await cli(dataDir, ["stop", "--json"]);
		// the folder of one project is gone by the time the daemon starts again
		rmSync(gone, { recursive: true, force: true });
		const second = await cli(dataDir, ["health", "--json"]);
		expect(second.code).toBe(0);
		expect(second.json.pid).not.toBe(first.json.pid);

		expect(await openPaths(dataDir)).toEqual([kept]);
		// the same document, opened with the time it was last opened
		const reopened = (await socketJson(dataDir, "/api/projects")).projects[0];
		expect(reopened.id).toBe(keptProject.id);
		expect(reopened.opened_at).toBe(keptProject.opened_at);
		const log = readFileSync(join(dataDir, "daemon.log"), "utf8");
		expect(log).toContain("project could not be opened at startup");
		expect(log).toContain(gone);
		// the project that could not be opened is not remembered again
		expect(
			JSON.parse(
				readFileSync(join(dataDir, "open-projects.json"), "utf8"),
			).projects.map((p: { path: string }) => p.path),
		).toEqual([kept]);
	});

	test("a project inside the projects folder that was removed stays removed after the restart (the scan does not bring it back)", async () => {
		const { dataDir } = workspace();
		await cli(dataDir, ["health", "--json"]);
		const projects = join(realpathSync(dataDir), "projects");
		const kept = await openProject(dataDir, join(projects, "inside-kept"));
		const removed = await openProject(
			dataDir,
			join(projects, "inside-removed"),
		);
		expect(
			(await post(dataDir, `/api/projects/${removed.id}/close`, {})).ok,
		).toBe(true);
		await cli(dataDir, ["stop", "--json"]);
		await cli(dataDir, ["health", "--json"]);
		expect(await openPaths(dataDir)).toEqual([kept.path]);
		// opened again by path: an ordinary project, kept by the next restart too
		await openProject(dataDir, removed.path, false);
		await cli(dataDir, ["stop", "--json"]);
		await cli(dataDir, ["health", "--json"]);
		expect((await openPaths(dataDir)).sort()).toEqual(
			[kept.path, removed.path].sort(),
		);
	});

	test("the CLI restart of an idle daemon at another build keeps the open projects (the all-videos list is not empty)", async () => {
		const { root, dataDir } = workspace();
		const old = await startDaemon(
			root,
			{ FISHCUT_BUILD_SHA: OLD_SHA },
			dataDir,
		);
		daemons.push(old);
		const folder = join(root, "outside-restart");
		const project = await openProject(dataDir, folder);
		expect(project.path).toBe(folder);

		const r = await cli(dataDir, ["health", "--json"]);
		expect(r.json.restarted.pid).toBe(old.pid);
		expect(alive(old.pid)).toBe(false);
		expect(r.json.projects).toBe(1);
		expect(await openPaths(dataDir)).toEqual([folder]);
	});
});
