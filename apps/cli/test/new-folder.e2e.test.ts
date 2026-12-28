// A new project without a folder (#1017): the daemon picks `<projects-dir>/<yymmdd>-<slug>` (-2, -3... when taken),
// where projects-dir is its own $FISHCUT_PROJECTS_DIR or ~/.fishcut/projects, and answers the absolute path. The
// CLI's `create` without a folder and the web's create both use it. Without a name (#1733) the folder is
// `<yymmdd>-<hhmm>` and the document is named `YYYY-MM-DD HH.mm` for the same minute; the clock is the daemon's, so
// the tests match the shape and the date and never wait for a minute to turn. A temporary HOME and projects folder here, so
// nothing lands in the real ~/Movies.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	realpathSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { datePrefix, timePrefix } from "@fishcut/core/protocol/project-folder";
import {
	cleanup,
	cli,
	REPO,
	type RunningDaemon,
	startDaemon,
	tempDir,
} from "./helpers.ts";

let root: string;
let home: string;
let projects: string;
let daemon: RunningDaemon;
const today = () => datePrefix(new Date());
const hhmm = () => timePrefix(new Date());
/** `<projects>/<yymmdd>-<hhmm>` with an optional `-n`: the folder of a nameless project. */
const nameless = (dir: string) =>
	new RegExp(
		`^${dir.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/${today()}-\\d{4}(-\\d+)?$`,
	);
let firstMade = "";
// bun test runs its own clock in UTC (TZ is not in process.env), while a spawned daemon uses the machine's zone;
// between 00:00 and 09:00 KST the two dates differ. The daemons here run in UTC too, so `today()` is their date.
const UTC = { TZ: "UTC" };

const post = (d: RunningDaemon, body: unknown) =>
	fetch(`${d.url}/api/projects/open`, {
		method: "POST",
		headers: {
			authorization: `Bearer ${d.token}`,
			"content-type": "application/json",
		},
		body: JSON.stringify(body),
	});

beforeAll(async () => {
	root = realpathSync(tempDir("fc-newdir."));
	home = join(root, "home");
	projects = join(root, "projects");
	mkdirSync(home);
	daemon = await startDaemon(root, {
		...UTC,
		HOME: home,
		FISHCUT_PROJECTS_DIR: projects,
	});
});
afterAll(async () => {
	await daemon.stop();
	cleanup(root);
});

describe("create without a folder", () => {
	// 98a5296a4: the daemon's local calendar day names the new project, even when the caller's day differs.
	test("pathless create uses the daemon's local date and minute across midnight and the repeated DST hour", () => {
		const instants = [
			"2024-12-31T15:01:00Z",
			"2024-03-01T00:01:00Z",
			"2024-11-03T08:59:00Z",
			"2024-11-03T09:01:00Z",
		];
		const zones = [
			[
				"UTC",
				[
					"2024-12-31 15.01",
					"2024-03-01 00.01",
					"2024-11-03 08.59",
					"2024-11-03 09.01",
				],
			],
			[
				"Asia/Seoul",
				[
					"2025-01-01 00.01",
					"2024-03-01 09.01",
					"2024-11-03 17.59",
					"2024-11-03 18.01",
				],
			],
			[
				"America/Los_Angeles",
				[
					"2024-12-31 07.01",
					"2024-02-29 16.01",
					"2024-11-03 01.59",
					"2024-11-03 01.01",
				],
			],
		] as const;
		for (const [zone, localDates] of zones) {
			const sandbox = join(root, zone);
			const projects = join(sandbox, "projects");
			const child = Bun.spawnSync(
				[
					process.execPath,
					join(REPO, "apps/server/test/fixtures/create-at-local-time.ts"),
					...instants,
				],
				{
					cwd: REPO,
					env: {
						...process.env,
						TZ: zone,
						HOME: home,
						FISHCUT_DATA_DIR: join(sandbox, "data"),
						FISHCUT_PROJECTS_DIR: projects,
					},
				},
			);
			expect(child.exitCode, child.stderr.toString()).toBe(0);
			const expected = localDates.flatMap((local, i) => {
				const day = local.slice(2, 10).replaceAll("-", "");
				const minute = local.slice(11).replace(".", "");
				return [
					[local, join(projects, `${day}-${minute}`)],
					[`Film-${i}`, join(projects, `${day}-Film-${i}`)],
				];
			});
			expect(JSON.parse(child.stdout.toString())).toEqual(expected);
		}
	}, 30_000);

	test("CLI create makes <yymmdd>-<hhmm> under the daemon's projects folder, named for that minute, and prints it", async () => {
		const r = await cli(daemon.dataDir, ["create"], { env: { HOME: home } });
		expect(r.code).toBe(0);
		// the printed line names the folder
		const made = /^created (\S+) \(id /.exec(r.stdout)?.[1] ?? "";
		firstMade = made;
		expect(made).toMatch(nameless(projects));
		const doc = JSON.parse(readFileSync(join(made, "document.json"), "utf8"));
		// `2026-11-25 14.32`: the folder's day and minute, written as people read them
		const [, yy, mm, dd, hh, mi] =
			/^20(\d\d)-(\d\d)-(\d\d) (\d\d)\.(\d\d)$/.exec(doc.name) ?? [];
		expect(`${yy}${mm}${dd}`).toBe(basename(made).slice(0, 6));
		expect(`${hh}${mi}`).toBe(basename(made).slice(7, 11));
	});

	test("create --frame letterbox makes another folder and applies the frame", async () => {
		const r = await cli(
			daemon.dataDir,
			["create", "--frame", "letterbox", "--json"],
			{ env: { HOME: home } },
		);
		expect(r.code).toBe(0);
		expect(r.json.project.path).toMatch(nameless(projects));
		expect(r.json.project.path).not.toBe(firstMade);
		expect(r.json.project.name).toMatch(/^20\d\d-\d\d-\d\d \d\d\.\d\d$/);
		expect(r.json.frame).toBe("letterbox");
		expect(r.json.project.revision).toBeGreaterThan(0);
	});

	test("--name gives the folder slug and the document name", async () => {
		const r = await cli(
			daemon.dataDir,
			["create", "--name", "고양이 쇼츠", "--json"],
			{ env: { HOME: home } },
		);
		expect(r.code).toBe(0);
		expect(r.json.project.path).toBe(join(projects, `${today()}-고양이-쇼츠`));
		expect(r.json.project.name).toBe("고양이 쇼츠");
	});

	test("an existing folder of the name is skipped, not reused", async () => {
		// the folders of this minute, empty ones this test makes now and the projects made above
		const base = join(projects, `${today()}-${hhmm()}`);
		const taken = [base, `${base}-2`, `${base}-3`];
		const mine = taken.filter((d) => !existsSync(d));
		for (const d of mine) mkdirSync(d);
		const res = await post(daemon, { create: true });
		expect(res.status).toBe(200);
		const body = (await res.json()) as { project: { path: string } };
		expect(body.project.path).toMatch(nameless(projects));
		expect(taken).not.toContain(body.project.path);
		for (const d of mine) expect(readdirSync(d)).toEqual([]);
	});

	test("open without a path is still a bad request; create with a path still works", async () => {
		const res = await post(daemon, {});
		expect(res.status).toBe(400);
		expect(((await res.json()) as { error: { code: string } }).error.code).toBe(
			"bad_request",
		);
		const open = await cli(daemon.dataDir, ["open", "--json"]);
		expect(open.code).not.toBe(0);
		expect(open.json.error.code).toBe("usage");

		const at = join(root, "chosen/here");
		const r = await cli(daemon.dataDir, ["create", at, "--json"]);
		expect(r.code).toBe(0);
		expect(r.json.project.path).toBe(at);
		expect(basename(dirname(r.json.project.path))).toBe("chosen");
	});

	test("a relative path is still refused with path_not_absolute", async () => {
		const res = await post(daemon, {
			path: "Movies/Fishcut/rel",
			create: true,
		});
		expect(res.status).toBe(400);
		expect(((await res.json()) as { error: { code: string } }).error.code).toBe(
			"path_not_absolute",
		);
		expect(existsSync(join(REPO, "Movies"))).toBe(false);
	});
});

describe("the default projects folder", () => {
	test("the normal workspace discovers both projects after restart and rejects a foreign daemon", async () => {
		const temp = realpathSync(tempDir("fc-catalog."));
		const home = join(temp, "home");
		const workspace = join(home, ".fishcut");
		const env = { ...UTC, HOME: home, FISHCUT_PROJECTS_DIR: "" };
		let d = await startDaemon(temp, env, workspace);
		try {
			const names = ["short-a", "short-b"];
			const made = await Promise.all(
				names.map((name) =>
					post(d, { create: true, name }).then(
						async (r) =>
							(await r.json()) as { project: { id: string; path: string } },
					),
				),
			);
			const ids = made.map((r) => r.project.id).sort();
			for (const r of made)
				expect(dirname(r.project.path)).toBe(join(workspace, "projects"));
			await expect(
				startDaemon(temp, {
					...env,
					FISHCUT_PROJECTS_DIR: join(workspace, "projects"),
				}),
			).rejects.toThrow("belongs to workspace");
			await d.stop();
			d = await startDaemon(temp, env, workspace);
			const catalog = await fetch("http://localhost/api/projects", {
				unix: d.socket,
			}).then(async (r) => (await r.json()) as { projects: { id: string }[] });
			expect(catalog.projects.map((p) => p.id).sort()).toEqual(ids);
		} finally {
			await d.stop();
			cleanup(temp);
		}
	});
	test("without FISHCUT_PROJECTS_DIR the daemon uses the projects folder in its selected workspace", async () => {
		const other = realpathSync(tempDir("fc-newdir-home."));
		const otherHome = join(other, "home");
		mkdirSync(otherHome);
		const d = await startDaemon(other, {
			...UTC,
			HOME: otherHome,
			FISHCUT_PROJECTS_DIR: "",
		});
		try {
			const res = await post(d, { create: true });
			expect(res.status).toBe(200);
			const body = (await res.json()) as {
				project: { path: string; display_path: string };
			};
			expect(body.project.path).toMatch(nameless(join(d.dataDir, "projects")));
			expect(body.project.display_path).toBe(body.project.path);
		} finally {
			await d.stop();
			cleanup(other);
		}
	});

	test("a relative FISHCUT_PROJECTS_DIR is refused, not resolved against the daemon's folder", async () => {
		const other = realpathSync(tempDir("fc-newdir-rel."));
		const d = await startDaemon(other, {
			HOME: join(other, "home"),
			FISHCUT_PROJECTS_DIR: "rel/projects",
		});
		try {
			const res = await post(d, { create: true });
			expect(res.status).toBe(500);
			expect(
				((await res.json()) as { error: { code: string } }).error.code,
			).toBe("projects_dir_invalid");
			expect(existsSync(join(REPO, "rel"))).toBe(false);
		} finally {
			await d.stop();
			cleanup(other);
		}
	});
});
