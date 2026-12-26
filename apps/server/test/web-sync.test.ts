// #2152: a checkout's daemon makes the web bundle it serves match its own build when it starts. The fake program folders
// are temp folders with the layout the sync reads (apps/web/build.ts, apps/web/dist, build.json); the build runner is
// a fake that writes a bundle, so the folder logic runs without Bun.build. The last cases run the real runner and the
// real apps/web/build.ts, and the Daemon's own hook.
import {
	afterAll,
	afterEach,
	beforeEach,
	describe,
	expect,
	test,
} from "bun:test";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { PROGRAM_BUILD_FILE } from "@fishcut/core/program-root";
import type { BuildIdentity } from "@fishcut/core/protocol/build";
import { WEB_BUILD_FILE } from "../src/build.ts";
import { Daemon } from "../src/daemon.ts";
import {
	describeWebSync,
	isWebBundleCurrent,
	readWebBuild,
	runWebBuild,
	syncWebBundle,
	WEB_SYNC_ENV,
	type WebBuildJob,
	type WebBuildRunner,
} from "../src/web-sync.ts";

const REPO = resolve(import.meta.dir, "../../..");
const OLD: BuildIdentity = {
	git_sha: "0ld0ld0ld0ld",
	source_stamp: "0ldstamp0ldstamp",
};
const NEW: BuildIdentity = {
	git_sha: "n3wn3wn3wn3w",
	source_stamp: "n3wstampn3wstamp",
};

const roots: string[] = [];
let root: string;

function tempRoot(): string {
	const dir = mkdtempSync(join("/tmp", "fc-websync."));
	roots.push(dir);
	return dir;
}

/** A program folder of a checkout: the build script exists (the fake runner never runs it) and no build.json. */
function checkout(dir: string): string {
	mkdirSync(join(dir, "apps/web"), { recursive: true });
	writeFileSync(join(dir, "apps/web/build.ts"), "// stub\n");
	return dir;
}

function bundle(dir: string, identity: BuildIdentity | undefined, tag = "x") {
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, "index.html"), `<!doctype html>${tag}`);
	if (identity)
		writeFileSync(
			join(dir, WEB_BUILD_FILE),
			JSON.stringify({ ...identity, built_at: "2026-12-09T00:00:00.000Z" }),
		);
}

const dist = () => join(root, "apps/web/dist");
const page = () => readFileSync(join(dist(), "index.html"), "utf8");
const siblings = () =>
	readdirSync(join(root, "apps/web")).filter(
		(n) => n === "dist" || n.startsWith("dist."),
	);

/** What `bun apps/web/build.ts --out <dir>` leaves, built from the identity in the job's environment. */
function writes(calls: WebBuildJob[], tag = "built"): WebBuildRunner {
	return (job) => {
		calls.push(job);
		bundle(
			job.cmd[3] as string,
			{
				git_sha: job.env.FISHCUT_BUILD_SHA as string,
				source_stamp: job.env.FISHCUT_BUILD_STAMP as string,
			},
			tag,
		);
		return { ok: true, output: "" };
	};
}

const never: WebBuildRunner = () => {
	throw new Error("the web build must not run");
};

beforeEach(() => {
	root = checkout(tempRoot());
});

afterEach(() => {
	rmSync(root, { recursive: true, force: true });
});

afterAll(() => {
	for (const dir of roots) rmSync(dir, { recursive: true, force: true });
});

describe("a checkout's daemon with a bundle that is not its own (#2152)", () => {
	test("a stale bundle is rebuilt with the daemon's identity and swapped in; nothing is left beside dist", () => {
		bundle(dist(), OLD, "old page");
		const calls: WebBuildJob[] = [];
		const outcome = syncWebBundle(NEW, { root, env: {}, run: writes(calls) });
		expect(outcome.kind).toBe("rebuilt");
		expect(calls).toHaveLength(1);
		const [job] = calls as [WebBuildJob];
		// the script by its path, into a folder next to dist, with the identity in the environment
		expect(job.cmd[0]).toBe(process.execPath);
		expect(job.cmd[1]).toBe(join(root, "apps/web/build.ts"));
		expect(job.cmd[2]).toBe("--out");
		expect(job.cmd[3]?.startsWith(`${dist()}.build-`)).toBe(true);
		expect(job.cwd).toBe(root);
		expect(job.env.FISHCUT_BUILD_SHA).toBe(NEW.git_sha);
		expect(job.env.FISHCUT_BUILD_STAMP).toBe(NEW.source_stamp);
		expect(page()).toContain("built");
		expect(isWebBundleCurrent(dist(), NEW)).toBe(true);
		expect(siblings()).toEqual(["dist"]);
	});

	test("a different stamp alone is a different build", () => {
		bundle(dist(), { ...NEW, source_stamp: "0ldstamp0ldstamp" });
		const calls: WebBuildJob[] = [];
		expect(syncWebBundle(NEW, { root, env: {}, run: writes(calls) }).kind).toBe(
			"rebuilt",
		);
		expect(calls).toHaveLength(1);
	});

	test("no bundle at all is built", () => {
		const calls: WebBuildJob[] = [];
		const outcome = syncWebBundle(NEW, { root, env: {}, run: writes(calls) });
		expect(outcome.kind).toBe("rebuilt");
		expect(isWebBundleCurrent(dist(), NEW)).toBe(true);
		expect(siblings()).toEqual(["dist"]);
	});

	test("a bundle from before web-build.json, or with a damaged one, is a mismatch", () => {
		for (const damage of [
			() => bundle(dist(), undefined, "no identity file"),
			() => {
				bundle(dist(), undefined, "empty object");
				writeFileSync(join(dist(), WEB_BUILD_FILE), "{}");
			},
			() => {
				bundle(dist(), undefined, "not json");
				writeFileSync(join(dist(), WEB_BUILD_FILE), "{not json");
			},
			() => {
				bundle(dist(), undefined, "empty strings");
				writeFileSync(
					join(dist(), WEB_BUILD_FILE),
					JSON.stringify({ git_sha: "", source_stamp: "" }),
				);
			},
			() => {
				// an identity file with no page next to it is not a bundle
				mkdirSync(dist(), { recursive: true });
				writeFileSync(join(dist(), WEB_BUILD_FILE), JSON.stringify(NEW));
			},
		]) {
			rmSync(dist(), { recursive: true, force: true });
			damage();
			expect(readWebBuild(dist())).toBeUndefined();
			const calls: WebBuildJob[] = [];
			expect(
				syncWebBundle(NEW, { root, env: {}, run: writes(calls) }).kind,
			).toBe("rebuilt");
			expect(calls).toHaveLength(1);
		}
	});

	test("a bundle that is already the daemon's own is left alone", () => {
		bundle(dist(), NEW, "same page");
		expect(syncWebBundle(NEW, { root, env: {}, run: never })).toEqual({
			kind: "current",
		});
		expect(page()).toContain("same page");
	});

	test("a failed build keeps the old bundle, leaves nothing beside it, and says why", () => {
		bundle(dist(), OLD, "old page");
		const outcome = syncWebBundle(NEW, {
			root,
			env: {},
			run: (job) => {
				bundle(job.cmd[3] as string, undefined, "half built");
				return { ok: false, output: "error: Could not resolve: x" };
			},
		});
		expect(outcome.kind).toBe("failed");
		expect((outcome as { error: string }).error).toContain("Could not resolve");
		expect(page()).toContain("old page");
		expect(readWebBuild(dist())).toEqual({
			...OLD,
			built_at: "2026-12-09T00:00:00.000Z",
		});
		expect(siblings()).toEqual(["dist"]);
		expect(describeWebSync(outcome, NEW)).toContain("the old one stays");
	});

	test("a runner that throws, or a build that leaves another build's bundle, also keeps the old bundle", () => {
		bundle(dist(), OLD, "old page");
		const thrown = syncWebBundle(NEW, {
			root,
			env: {},
			run: () => {
				throw new Error("spawn failed");
			},
		});
		expect(thrown).toEqual({ kind: "failed", error: "spawn failed" });
		const wrong = syncWebBundle(NEW, {
			root,
			env: {},
			run: (job) => {
				bundle(job.cmd[3] as string, OLD, "wrong build");
				return { ok: true, output: "" };
			},
		});
		expect(wrong.kind).toBe("failed");
		expect(page()).toContain("old page");
		expect(siblings()).toEqual(["dist"]);
	});

	test("another daemon that finished first with the same build is accepted; the build of this one is dropped", () => {
		bundle(dist(), OLD, "old page");
		const outcome = syncWebBundle(NEW, {
			root,
			env: {},
			run: (job) => {
				writes([])(job);
				// while this daemon built, a second daemon of the checkout swapped its own bundle in
				rmSync(dist(), { recursive: true, force: true });
				bundle(dist(), NEW, "the other daemon's page");
				return { ok: true, output: "" };
			},
		});
		expect(outcome).toEqual({ kind: "current" });
		expect(page()).toContain("the other daemon's page");
		expect(siblings()).toEqual(["dist"]);
	});

	test("another daemon of another build that got in first is replaced", () => {
		bundle(dist(), OLD, "old page");
		const outcome = syncWebBundle(NEW, {
			root,
			env: {},
			run: (job) => {
				writes([], "mine")(job);
				rmSync(dist(), { recursive: true, force: true });
				bundle(
					dist(),
					{ ...NEW, git_sha: "0th3r0th3r0t" },
					"someone else's page",
				);
				return { ok: true, output: "" };
			},
		});
		expect(outcome.kind).toBe("rebuilt");
		expect(page()).toContain("mine");
		expect(siblings()).toEqual(["dist"]);
	});

	test("a folder in the way of the first move aside is gone around; with every name taken the old bundle stays", () => {
		bundle(dist(), OLD, "old page");
		const taken = (n: number) =>
			bundle(join(root, "apps/web", `dist.old-${process.pid}-${n}`), undefined);
		taken(0);
		expect(syncWebBundle(NEW, { root, env: {}, run: writes([]) }).kind).toBe(
			"rebuilt",
		);
		expect(page()).toContain("built");
		expect(siblings()).toEqual(["dist"]);
		bundle(dist(), OLD, "old page");
		for (const n of [0, 1, 2, 3]) taken(n);
		const outcome = syncWebBundle(NEW, { root, env: {}, run: writes([]) });
		expect(outcome.kind).toBe("failed");
		expect(page()).toContain("old page");
		expect(siblings().filter((n) => n.startsWith("dist.build-"))).toEqual([]);
	});

	test("folders a dead process left beside dist are removed; a live one's stay", () => {
		bundle(dist(), OLD);
		const dead = Bun.spawnSync([process.execPath, "-e", "0"]);
		const gone = String(dead.pid);
		for (const name of [
			`dist.build-${gone}`,
			`dist.old-${gone}-0`,
			`dist.build-${process.ppid}`,
			"dist.unrelated",
		])
			bundle(join(root, "apps/web", name), undefined);
		syncWebBundle(NEW, { root, env: {}, run: writes([]) });
		expect(siblings().sort()).toEqual(
			["dist", `dist.build-${process.ppid}`, "dist.unrelated"].sort(),
		);
	});
});

describe("the sync leaves the bundle alone", () => {
	test("in a packed app (its program folder has build.json): no build, no change", () => {
		bundle(dist(), OLD, "signed page");
		writeFileSync(
			join(root, PROGRAM_BUILD_FILE),
			JSON.stringify({ git_sha: NEW.git_sha, bun: "1.0.0" }),
		);
		expect(syncWebBundle(NEW, { root, env: {}, run: never })).toEqual({
			kind: "skipped",
			reason: "packed_app",
		});
		expect(page()).toContain("signed page");
		expect(siblings()).toEqual(["dist"]);
	});

	test("with a web folder given by FISHCUT_WEB_DIR (even an empty one, as webDir() reads it)", () => {
		for (const value of ["/somewhere/else", ""]) {
			expect(
				syncWebBundle(NEW, {
					root,
					env: { FISHCUT_WEB_DIR: value },
					run: never,
				}),
			).toEqual({ kind: "skipped", reason: "web_dir_given" });
		}
		expect(existsSync(dist())).toBe(false);
	});

	test("with FISHCUT_WEB_SYNC=off", () => {
		bundle(dist(), OLD, "old page");
		expect(
			syncWebBundle(NEW, { root, env: { [WEB_SYNC_ENV]: "off" }, run: never }),
		).toEqual({ kind: "skipped", reason: "switched_off" });
		expect(page()).toContain("old page");
	});

	test("in a folder without apps/web/build.ts", () => {
		rmSync(join(root, "apps/web/build.ts"));
		expect(syncWebBundle(NEW, { root, env: {}, run: never })).toEqual({
			kind: "skipped",
			reason: "no_build_script",
		});
	});

	test("says nothing about a skip or a bundle that was already right", () => {
		for (const outcome of [
			{ kind: "skipped", reason: "packed_app" },
			{ kind: "current" },
		] as const)
			expect(describeWebSync(outcome, NEW)).toBeUndefined();
		expect(describeWebSync({ kind: "rebuilt", ms: 812 }, NEW)).toContain(
			NEW.git_sha.slice(0, 12),
		);
	});
});

describe("the real runner and the real build script", () => {
	test("a failing or hanging build is reported, not thrown", () => {
		const fail = runWebBuild({
			cmd: [process.execPath, "-e", "console.error('boom'); process.exit(3)"],
			cwd: root,
			env: process.env,
			timeoutMs: 10_000,
		});
		expect(fail.ok).toBe(false);
		expect(fail.output).toContain("boom");
		const hang = runWebBuild({
			cmd: [process.execPath, "-e", "setTimeout(() => {}, 30000)"],
			cwd: root,
			env: process.env,
			timeoutMs: 300,
		});
		expect(hang.ok).toBe(false);
		expect(hang.output).toContain("timed out");
	});

	test("apps/web/build.ts, started the way the daemon starts it, leaves the daemon's identity in the bundle and in web-build.json", () => {
		// the program folder's script is a stub that calls the real build, so the checkout's own apps/web/dist is not touched
		writeFileSync(
			join(root, "apps/web/build.ts"),
			[
				`import { parseArgs } from "node:util";`,
				`import { buildWeb } from ${JSON.stringify(join(REPO, "apps/web/build.ts"))};`,
				`const { values } = parseArgs({ args: Bun.argv.slice(2), options: { out: { type: "string" } } });`,
				`await buildWeb(values.out);`,
			].join("\n"),
		);
		bundle(dist(), OLD, "old page");
		const env: NodeJS.ProcessEnv = { ...process.env, [WEB_SYNC_ENV]: "on" };
		env.FISHCUT_WEB_DIR = undefined;
		const outcome = syncWebBundle(NEW, { root, env });
		expect(outcome.kind).toBe("rebuilt");
		const built = readWebBuild(dist());
		expect(built?.git_sha).toBe(NEW.git_sha);
		expect(built?.source_stamp).toBe(NEW.source_stamp);
		expect(Number.isNaN(Date.parse(built?.built_at ?? ""))).toBe(false);
		const js = readdirSync(dist()).find(
			(f) => f.startsWith("index-") && f.endsWith(".js"),
		);
		expect(readFileSync(join(dist(), js as string), "utf8")).toContain(
			`"git_sha":"${NEW.git_sha}","source_stamp":"${NEW.source_stamp}"`,
		);
		expect(siblings()).toEqual(["dist"]);
	}, 60_000);
});

describe("Daemon#syncWeb", () => {
	function start(options: Partial<ConstructorParameters<typeof Daemon>[0]>) {
		const dir = tempRoot();
		const daemon = new Daemon({
			dataDir: join(dir, "data"),
			socket: join(dir, "d.sock"),
			gitSha: NEW.git_sha,
			sourceStamp: NEW.source_stamp,
			...options,
		});
		daemon.start();
		return daemon;
	}

	test("is called once at start with the daemon's own identity, and a daemon without the hook builds nothing", async () => {
		const seen: BuildIdentity[] = [];
		const daemon = start({ syncWeb: (identity) => void seen.push(identity) });
		await daemon.stop();
		expect(seen).toEqual([NEW]);
		// no hook: the test daemons of the rest of the suite
		await start({}).stop();
	});

	test("is not called when the daemon was given a web folder", async () => {
		const seen: BuildIdentity[] = [];
		const web = join(tempRoot(), "web");
		bundle(web, OLD);
		await start({
			webDir: web,
			syncWeb: (identity) => void seen.push(identity),
		}).stop();
		expect(seen).toEqual([]);
	});

	test("a hook that throws does not stop the daemon from starting", async () => {
		const errors: unknown[][] = [];
		const original = console.error;
		console.error = (...args: unknown[]) => void errors.push(args);
		try {
			const daemon = start({
				syncWeb: () => {
					throw new Error("disk full");
				},
			});
			expect(daemon.port).toBeGreaterThan(0);
			await daemon.stop();
		} finally {
			console.error = original;
		}
		expect(
			errors.some((a) => String(a[0]).includes("web bundle sync failed")),
		).toBe(true);
	});
});
