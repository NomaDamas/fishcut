import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
import { createLanguageVersion } from "../src/bundle.ts";
import { Daemon } from "../src/daemon.ts";
import {
	productionCliHelp,
	productionCliLimits,
	runProductionCli,
} from "../src/pi-production-cli.ts";
import type { Project } from "../src/project.ts";

// 언어판 from the AI 작업실 (#2175): the real CLI and daemon, only the model is absent.
const root = realpathSync(mkdtempSync("/tmp/fc-pi-lang-"));
let daemon: Daemon;
let source: Project;
let other: Project;
const here = (argv: readonly string[], stdin?: string) =>
	runProductionCli(
		source,
		daemon.socketPath,
		argv,
		undefined,
		stdin,
		undefined,
		true,
	);
const away = (argv: readonly string[]) =>
	runProductionCli(source, daemon.socketPath, argv);
/** A tailnet device the Mac allowed: a language version, and nothing else of this computer. */
const device = (argv: readonly string[]) =>
	runProductionCli(
		source,
		daemon.socketPath,
		argv,
		undefined,
		undefined,
		undefined,
		false,
		undefined,
		undefined,
		undefined,
		true,
	);
const folders = () => readdirSync(join(root, "projects")).sort();
const versionsOf = (id: string) =>
	daemon.projects.list().filter((p) => p.doc.derived_from?.document_id === id);

beforeAll(async () => {
	daemon = Daemon.launch({
		dataDir: join(root, "data"),
		socket: join(root, "s"),
		projectsRoot: join(root, "projects"),
		channelSync: { auto: false },
		gitSha: "fixture",
	});
	source = daemon.projects.open(join(root, "source"), {
		create: true,
		name: "Dev demo",
	}).project;
	other = daemon.projects.open(join(root, "other"), {
		create: true,
		name: "Another video",
	}).project;
	const batch = [
		{ type: "frame.apply", params: { frame: "letterbox", style: "dev-demo" } },
		{
			type: "script.set",
			params: {
				lines: [
					{ id: "intro", text: "안녕하세요, 오늘은 Fishcut을 봅니다." },
					{ id: "main", text: "영상을 한 번에 만듭니다." },
				],
			},
		},
	];
	await runProductionCli(
		source,
		daemon.socketPath,
		["apply", JSON.stringify(batch)],
		undefined,
		undefined,
		undefined,
		true,
	);
	await runProductionCli(
		other,
		daemon.socketPath,
		[
			"apply",
			JSON.stringify({
				type: "script.set",
				params: { lines: [{ id: "x", text: "다른 영상" }] },
			}),
		],
		undefined,
		undefined,
		undefined,
		true,
	);
});
afterAll(async () => {
	await daemon?.stop();
	rmSync(root, { recursive: true, force: true });
});

test("a window on this computer makes one language version of this project, and only that comes out", async () => {
	const revision = source.revision;
	const before = daemon.projects.list().length;
	const answer = (await here([
		"create",
		"--lang",
		"en",
		"--name",
		"Dev demo EN",
	])) as Record<string, unknown>;
	expect(answer).toMatchObject({
		ok: true,
		name: "Dev demo EN",
		language: "en",
		script_lines: 2,
		removed_narration_segments: expect.any(Number),
		removed_subtitle_segments: expect.any(Number),
	});
	expect(typeof answer.project_id).toBe("string");
	// no folder, URL or process detail reaches the model
	expect(JSON.stringify(answer)).not.toContain(root);
	expect(Object.keys(answer)).not.toContain("path");
	expect(String(answer.message)).toContain("모든 영상");
	// exactly one new project, derived from this one; the source is untouched
	expect(daemon.projects.list()).toHaveLength(before + 1);
	const made = versionsOf(source.doc.id);
	expect(made).toHaveLength(1);
	expect(made[0]?.id).toBe(String(answer.project_id));
	expect(made[0]?.doc.language).toBe("en");
	expect(made[0]?.doc.derived_from).toMatchObject({
		document_id: source.doc.id,
		path: source.dir,
	});
	expect(source.revision).toBe(revision);
	expect(source.doc.script.lines.map((l) => l.text)).toEqual([
		"안녕하세요, 오늘은 Fishcut을 봅니다.",
		"영상을 한 번에 만듭니다.",
	]);
	// the new project is a list row of the daemon, which is what the main screen shows
	expect(
		daemon.projects
			.list()
			.map((p) => p.id)
			.includes(String(answer.project_id)),
	).toBe(true);
}, 20_000);

test("another project, a path, a folder or a missing language is refused and nothing is made", async () => {
	const before = folders();
	const count = daemon.projects.list().length;
	const refusals: [string[], string][] = [
		[
			["create", "--from", other.dir, "--lang", "en"],
			"language_version_source",
		],
		[["create", `--from=${other.id}`, "--lang=en"], "language_version_source"],
		// naming this project itself is not an argument either: the source is not the model's to say
		[
			["create", "--from", source.dir, "--lang", "en"],
			"language_version_source",
		],
		[
			["create", join(root, "somewhere"), "--lang", "en"],
			"language_version_source",
		],
		[["create", "../elsewhere", "--lang", "en"], "language_version_source"],
		[["create"], "language_version_language"],
		[["create", "--name", "Only a name"], "language_version_language"],
	];
	for (const [argv, code] of refusals) {
		const answer = await here(argv);
		expect(answer).toMatchObject({ ok: false, code });
		if (code === "language_version_source")
			expect(JSON.stringify(answer)).toContain("this conversation is open on");
	}
	// one project per call: no second language, no list of languages, no second name
	for (const argv of [
		["create", "--lang", "en", "--lang", "ja"],
		["create", "--lang", "en,ja"],
		["create", "--lang", "en", "--name", "a", "--name", "b"],
		["create", "--lang", "en", "--name", "a/b"],
		["create", "--lang", "en", "--name", "a\\b"],
		["create", "--lang", "en", "--into", join(root, "x")],
		["create", "--lang", "en", "--frame", "letterbox"],
	])
		expect(await here(argv)).toMatchObject({ ok: false });
	expect(
		await here(["create", "--lang", "en"], "stdin is not accepted"),
	).toMatchObject({
		ok: false,
	});
	expect(folders()).toEqual(before);
	expect(daemon.projects.list()).toHaveLength(count);
	expect(versionsOf(other.doc.id)).toHaveLength(0);
});

test("the daemon's own refusals come through as codes", async () => {
	const count = daemon.projects.list().length;
	expect(await here(["create", "--lang", "ko"])).toMatchObject({
		ok: false,
		code: "same_language",
	});
	expect(await here(["create", "--lang", "xx"])).toMatchObject({
		ok: false,
		code: "language_unsupported",
	});
	expect(daemon.projects.list()).toHaveLength(count);
});

test("an allowed device makes one too, of this project only, in the folder the daemon chooses", async () => {
	const before = daemon.projects.list().map((p) => p.id);
	expect(productionCliHelp(false, true, true)).toContain("create --lang");
	expect(productionCliHelp(false, true, true)).not.toContain("visual3d.");
	expect(
		await device(["create", "--from", other.dir, "--lang", "en"]),
	).toMatchObject({ ok: false, code: "language_version_source" });
	expect(
		await device(["create", join(root, "somewhere"), "--lang", "en"]),
	).toMatchObject({ ok: false, code: "language_version_source" });
	const answer = (await device([
		"create",
		"--lang",
		"en",
		"--name",
		"Device EN",
	])) as { ok: boolean; project_id: string };
	expect(answer).toMatchObject({ ok: true, name: "Device EN" });
	const made = daemon.projects.list().filter((p) => !before.includes(p.id));
	expect(made.map((p) => p.id)).toEqual([answer.project_id]);
	expect(made[0]?.dir.startsWith(join(root, "projects"))).toBe(true);
	expect(made[0]?.doc.derived_from?.document_id).toBe(source.doc.id);
}, 20_000);

test("the rest of the remote address, a paired phone and a proxy cannot make one, as with project_create", async () => {
	const count = daemon.projects.list().length;
	// a caller that is not a window on this computer is the default of the Pi tools
	for (const argv of [
		["create", "--lang", "en"],
		["create", "--from", source.dir, "--lang", "en"],
	])
		expect(await away(argv)).toMatchObject({
			ok: false,
			code: "new_project_not_available_here",
		});
	expect(productionCliHelp(false)).not.toContain("create --lang");
	expect(productionCliHelp(true)).toContain("create --lang");
	expect(productionCliHelp(true)).toContain("[--lang VALUE]");
	expect(await away([])).toEqual({ ok: true, help: productionCliHelp(false) });
	expect(daemon.projects.list()).toHaveLength(count);
});

test("the main screen is told: the list a window reads has the new project and the presence stream signals it", async () => {
	const initial = await fetch(daemon.launchUrl, { redirect: "manual" });
	const cookie = initial.headers.get("set-cookie")?.split(";")[0] ?? "";
	const Client = WebSocket as unknown as new (
		url: string,
		options: { headers: Record<string, string> },
	) => WebSocket;
	const url = new URL("/api/presence", daemon.url);
	url.protocol = "ws:";
	const events: string[] = [];
	const ws = new Client(url.href, { headers: { cookie, origin: daemon.url } });
	ws.addEventListener("message", (e) =>
		events.push((JSON.parse(String(e.data)) as { event: string }).event),
	);
	try {
		for (let i = 0; i < 100 && events.length === 0; i++) await Bun.sleep(10);
		expect(events).toEqual(["hello"]);
		const answer = (await here([
			"create",
			"--lang",
			"en",
			"--name",
			"Signal EN",
		])) as { project_id: string };
		for (let i = 0; i < 300 && !events.includes("projects_changed"); i++)
			await Bun.sleep(10);
		expect(events).toContain("projects_changed");
		const list = (await (
			await fetch(new URL("/api/projects", daemon.url), {
				headers: { cookie },
			})
		).json()) as { projects: { id: string; name: string }[] };
		expect(list.projects.find((p) => p.id === answer.project_id)?.name).toBe(
			"Signal EN",
		);
	} finally {
		ws.close();
	}
}, 20_000);

test("a call that runs out of time is not a failed creation: it answers pending and says not to call again", async () => {
	const limit = productionCliLimits.languageVersionMs;
	productionCliLimits.languageVersionMs = 1;
	try {
		const answer = (await here([
			"create",
			"--lang",
			"en",
			"--name",
			"Too slow",
		])) as { ok: boolean; code: string; message: string };
		expect(answer).toMatchObject({
			ok: false,
			code: "language_version_pending",
		});
		expect(answer.message).toContain("Do not call create again");
		expect(answer.message).toContain("모든 영상");
		// the CLI's other commands keep their own limit
		expect(productionCliLimits.callMs).toBe(30_000);
	} finally {
		productionCliLimits.languageVersionMs = limit;
	}
	expect(limit).toBe(180_000);
});

test("the daemon refuses the same language version while the first is being made", async () => {
	const call = () =>
		createLanguageVersion(daemon.projects, source, {
			language: "en",
			name: "Twin EN",
			projectsRoot: join(root, "projects"),
		});
	const before = versionsOf(source.doc.id).length;
	const [first, second] = await Promise.allSettled([call(), call()]);
	expect(first.status).toBe("fulfilled");
	expect(second).toMatchObject({
		status: "rejected",
		reason: { body: { code: "language_version_in_progress" } },
	});
	expect(versionsOf(source.doc.id)).toHaveLength(before + 1);
	// once the first has finished the same call is a new request again
	expect((await Promise.allSettled([call()]))[0]?.status).toBe("fulfilled");
});
