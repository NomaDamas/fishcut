// 영상 출처 and 분석 프로젝트 (#2541) through real daemons and the CLI, each daemon with its own temporary data folder
// and projects folder. No network: the reference is a generated video with a yt-dlp info file, and the template skill
// is a copy of the bundled fullscreen frame under a new name.
//   analysis   `create --analysis`: one project per video in any link form, nothing downloaded; kept through a rename,
//              a daemon restart, a removal from the list and a 프로젝트 묶음 (a second copy beside the
//              workspace's own); it has no 언어판.
//   sources    the template's source and the references' links, kept through an unrelated undo, the skill being
//              removed or replaced, a 프로젝트 묶음 (into a data folder without the skill) and a 언어판.
//   access     the remote address reads them and makes nothing.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
	cpSync,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	realpathSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import {
	BUNDLED_TEMPLATES,
	type Frame,
	type Style,
	startCommands,
} from "@fishcut/core/templates";
import { makeReferenceFixture } from "../../../packages/core/providers/test/reference-fixture.ts";
import {
	cleanup,
	type RunningDaemon,
	rawRequest,
	cli as runCli,
	startDaemon,
	tempDir,
} from "./helpers.ts";

const VIDEO = "AAAAAAAAAAA";
const SHORTS = `https://www.youtube.com/shorts/${VIDEO}`;
const SHARED = `${SHORTS}?si=SHARERTOKEN`;
const PUBLIC = "https://fishcut.example.ts.net:8444";
const SKILL = "seen-cut";

let root: string;
/** Where projects are made. */
let a: RunningDaemon;
/** Another data folder without the skill. */
let b: RunningDaemon;
let videoFile: string;
let videoSha = "";
let analysisDir = "";
let analysisId = "";
let referenceId = "";
let videoDir = "";

// every daemon here is started by the test; the CLI never starts or replaces one
const cli = (daemon: RunningDaemon, args: string[]) =>
	runCli(daemon.dataDir, ["--no-start", ...args, "--json"]);
const ok = async (daemon: RunningDaemon, args: string[]) => {
	const got = await cli(daemon, args);
	expect(got.code, `${args.join(" ")}: ${got.stderr || got.stdout}`).toBe(0);
	return got.json;
};
const projects = async (daemon: RunningDaemon) => {
	const res = await fetch("http://localhost/api/projects", {
		unix: daemon.socket,
	});
	return ((await res.json()) as { projects: Project[] }).projects;
};
interface Project {
	id: string;
	path: string;
	name: string;
	sources?: unknown[];
	analysis?: {
		url: string;
		video_id: string;
		reference_id: string | null;
		skill: string | null;
	};
}
const listed = async (daemon: RunningDaemon, id: string) =>
	(await projects(daemon)).find((p) => p.id === id);
const apply = (daemon: RunningDaemon, dir: string, command: object) =>
	ok(daemon, ["--project", dir, "apply", JSON.stringify(command)]);
const start = (name: string, args?: string[]) => {
	const dir = join(root, name);
	mkdirSync(dir, { recursive: true });
	return startDaemon(dir, {}, join(dir, "data"), args);
};

/** A template skill folder: the bundled fullscreen frame and its default style under `name`. */
function writeSkill(
	folder: string,
	name: string,
	source: Record<string, string> | undefined,
): string {
	const base = BUNDLED_TEMPLATES.frames.find((f) => f.id === "fullscreen");
	const style = BUNDLED_TEMPLATES.styles.find(
		(s) => s.id === base?.default_style,
	);
	if (!base || !style) throw new Error("no fullscreen frame");
	const renamed = <T>(value: T): T =>
		JSON.parse(JSON.stringify(value).replaceAll('"fullscreen.', `"${name}.`));
	const { frames: _frames, ...own } = style;
	const files: Record<string, unknown> = {
		[`assets/frames/${name}.json`]: {
			...renamed(base),
			id: name,
			default_style: name,
		},
		[`assets/styles/${name}.json`]: {
			...renamed(own),
			id: name,
			frame: name,
			...(source ? { source_video: source } : {}),
		},
	};
	for (const preset of BUNDLED_TEMPLATES.textStyles) {
		if (!preset.id.startsWith("fullscreen.")) continue;
		const copy = { ...renamed(preset), frame: name };
		files[`assets/text-styles/${copy.id}.json`] = copy;
	}
	const dir = join(folder, name);
	for (const [path, value] of Object.entries(files)) {
		mkdirSync(dirname(join(dir, path)), { recursive: true });
		writeFileSync(join(dir, path), JSON.stringify(value));
	}
	writeFileSync(
		join(dir, "SKILL.md"),
		`---\nname: ${name}\ndescription: synthetic template\n---\nSynthetic.\n`,
	);
	return dir;
}

const TEMPLATE_SOURCE = () => ({
	video_id: `youtube:${VIDEO}`,
	url: SHORTS,
	title: "원본 제목",
	channel: "원본 채널",
	role: "template",
	recorded_at: "2026-12-23T00:00:00.000Z",
});
const REFERENCE_SOURCE = () => ({
	video_id: `youtube:${VIDEO}`,
	url: SHORTS,
	title: "원본 제목",
	channel: "원본 채널",
	role: "reference",
	recorded_at: null,
});
// a video started from the template holds the analysed reference too (#2905), so its source is listed in both roles
const MADE_SOURCES = () => [TEMPLATE_SOURCE(), REFERENCE_SOURCE()];

beforeAll(async () => {
	// the daemon answers real paths (/tmp is /private/tmp on macOS)
	root = realpathSync(tempDir("fc-sources."));
	videoFile = join(root, "ref.mp4");
	await makeReferenceFixture(videoFile);
	videoSha = new Bun.CryptoHasher("sha256")
		.update(readFileSync(videoFile))
		.digest("hex");
	writeFileSync(
		join(root, "ref.info.json"),
		JSON.stringify({
			webpage_url: SHARED,
			title: "원본 제목",
			channel: "원본 채널",
		}),
	);
	a = await start("a");
	b = await start("b");
});

afterAll(async () => {
	await a?.stop();
	await b?.stop();
	cleanup(root);
});

describe("an analysis project", () => {
	// covers(command): reference-open-in-analysis
	test("one project per video in any link form, with nothing downloaded", async () => {
		const made = await ok(a, [
			"create",
			"--analysis",
			`https://youtu.be/${VIDEO}?si=SHARERTOKEN`,
		]);
		expect(made).toMatchObject({ created: true, opened: true });
		analysisDir = made.project.path;
		analysisId = made.project.id;
		expect(made.project.analysis).toEqual({
			url: `https://www.youtube.com/watch?v=${VIDEO}`,
			video_id: `youtube:${VIDEO}`,
			reference_id: null,
			skill: null,
		});
		expect(made.project.sources).toBeUndefined();
		const doc = JSON.parse(
			readFileSync(join(analysisDir, "document.json"), "utf8"),
		);
		expect(doc.assets).toEqual([]);
		expect(JSON.stringify(doc)).not.toContain(VIDEO);

		for (const link of [
			SHARED,
			`https://m.youtube.com/watch?v=${VIDEO}&t=3&utm_source=x`,
		]) {
			const again = await ok(a, ["create", "--analysis", link]);
			expect(again).toMatchObject({ created: false, opened: false });
			expect(again.project.id).toBe(analysisId);
		}
		expect(await projects(a)).toHaveLength(1);
		const list = await ok(a, ["--project", analysisDir, "sources"]);
		expect(list).toMatchObject({ sources: [], analysis: { skill: null } });
	});

	test("a link that is no video page makes no folder, and other create options are refused", async () => {
		const folders = readdirSync(join(root, "a/projects"));
		for (const link of [
			"https://example.com/watch?v=1",
			"https://vm.tiktok.com/sample/",
			"not a link",
		]) {
			const got = await cli(a, ["create", "--analysis", link]);
			expect(got.code).not.toBe(0);
			expect(got.stdout + got.stderr).toContain("analysis_link_unsupported");
		}
		const mixed = await cli(a, [
			"create",
			"--analysis",
			SHORTS,
			"--frame",
			"letterbox",
		]);
		expect(mixed.code).not.toBe(0);
		expect(readdirSync(join(root, "a/projects"))).toEqual(folders);
	});

	test("its downloaded reference is a source and its reference_id", async () => {
		const added = await ok(a, [
			"--project",
			analysisDir,
			"reference",
			"add",
			videoFile,
		]);
		referenceId = added.reference_id;
		const got = await ok(a, ["--project", analysisDir, "sources"]);
		expect(got.sources).toEqual([REFERENCE_SOURCE()]);
		expect(got.analysis.reference_id).toBe(referenceId);
		expect(JSON.stringify(got)).not.toContain("SHARERTOKEN");
		// the plain listing for a person says the same
		const text = await runCli(a.dataDir, [
			"--no-start",
			"--project",
			analysisDir,
			"sources",
		]);
		expect(text.stdout).toContain(`reference youtube:${VIDEO} ${SHORTS}`);
		expect(text.stdout).toContain(`reference ${referenceId}`);
	});

	test("the same video in other bytes: the link finds the project, the file alone only the download held", async () => {
		const install = async (name: string, source: Record<string, string>) => {
			await ok(a, [
				"skills",
				"install",
				writeSkill(join(root, `skills-${name}`), name, source),
			]);
			return (await listed(a, analysisId))?.analysis?.skill;
		};
		// another download quality: other bytes of the same video
		const otherBytes = join(root, "again.mp4");
		writeFileSync(
			otherBytes,
			Buffer.concat([
				readFileSync(videoFile),
				Buffer.from([
					0,
					0,
					0,
					16,
					...Buffer.from("free"),
					0,
					0,
					0,
					0,
					0,
					0,
					0,
					0,
				]),
			]),
		);
		const otherSha = new Bun.CryptoHasher("sha256")
			.update(readFileSync(otherBytes))
			.digest("hex");
		expect(otherSha).not.toBe(videoSha);
		expect(await install("no-link", { sha256: otherSha })).toBeNull();
		expect(await install("by-link", { sha256: otherSha, url: SHARED })).toBe(
			"by-link",
		);
		// once the analysis holds that download too, its bytes are enough, and one video stays one source
		cpSync(join(root, "ref.info.json"), join(root, "again.info.json"));
		await ok(a, ["--project", analysisDir, "reference", "add", otherBytes]);
		expect(await install("second-copy", { sha256: otherSha })).toBe(
			"second-copy",
		);
		const got = await ok(a, ["--project", analysisDir, "sources"]);
		expect(got.sources).toEqual([REFERENCE_SOURCE()]);
		expect(got.analysis.reference_id).toBe(referenceId);
	});

	test("installing a template made from its reference records the skill", async () => {
		// a skill with a link is matched by the link alone, even when the project holds a file with its sha256
		const other = writeSkill(join(root, "skills-other"), "unrelated", {
			sha256: videoSha,
			url: "https://www.youtube.com/shorts/CCCCCCCCCCC",
		});
		await ok(a, ["skills", "install", other]);
		expect((await listed(a, analysisId))?.analysis?.skill).toBe("second-copy");

		// a stranger's skill: what does not pass is dropped from the field, or the whole field, and the skill installs
		await ok(a, [
			"skills",
			"install",
			writeSkill(join(root, "skills-bad"), "broken", {
				sha256: "not a hash",
				url: SHORTS,
			}),
		]);
		await ok(a, [
			"skills",
			"install",
			writeSkill(join(root, "skills-odd"), "odd", {
				sha256: "2".repeat(64),
				url: "https://example.com/v/1",
				title: "한\u202e제\u200b목\n끝",
				path: "/tmp/somewhere",
			}),
		]);
		const res = await fetch("http://localhost/api/templates?skills=1", {
			unix: a.socket,
		});
		const { skill_templates } = (await res.json()) as {
			skill_templates: { styles: { id: string; source_video?: object }[] };
		};
		const source = (id: string) =>
			skill_templates.styles.find((s) => s.id === id);
		expect(source("broken")).toBeDefined();
		expect(source("broken")?.source_video).toBeUndefined();
		expect(source("odd")?.source_video).toEqual({
			sha256: "2".repeat(64),
			title: "한제목 끝",
		});

		const skill = writeSkill(join(root, "skills-src"), SKILL, {
			sha256: videoSha,
			url: SHARED,
			title: "원본 제목",
			channel: "원본 채널",
			recorded_at: "2026-12-23T00:00:00Z",
		});
		await ok(a, ["skills", "install", skill]);
		expect((await listed(a, analysisId))?.analysis?.skill).toBe(SKILL);
	});
});

describe("a video made with the template", () => {
	test("keeps the template's source, also after an unrelated edit is undone", async () => {
		videoDir = join(root, "video");
		const made = await ok(a, [
			"create",
			videoDir,
			"--frame",
			SKILL,
			"--style",
			SKILL,
		]);
		expect(made.project.path).toBe(videoDir);
		const sources = async () =>
			(await ok(a, ["--project", videoDir, "sources"])).sources;
		expect(await sources()).toEqual(MADE_SOURCES());
		const doc = JSON.parse(
			readFileSync(join(videoDir, "document.json"), "utf8"),
		);
		expect(doc.template_snapshot.style.source_video.sha256).toBe(videoSha);
		await apply(a, videoDir, {
			type: "document.set_name",
			params: { name: "renamed video" },
		});
		expect(await sources()).toEqual(MADE_SOURCES());
		await ok(a, ["--project", videoDir, "undo"]);
		expect(await sources()).toEqual(MADE_SOURCES());
	});

	test("keeps it when the skill is removed and replaced by one from another video", async () => {
		await ok(a, ["skills", "remove", SKILL]);
		const sources = async () =>
			(await ok(a, ["--project", videoDir, "sources"])).sources;
		expect(await sources()).toEqual(MADE_SOURCES());
		// the record of what was made from the analysis stays
		expect((await listed(a, analysisId))?.analysis?.skill).toBe(SKILL);
		const replaced = writeSkill(join(root, "skills-new"), SKILL, {
			sha256: "1".repeat(64),
			url: "https://www.youtube.com/shorts/BBBBBBBBBBB",
		});
		await ok(a, ["skills", "install", replaced]);
		await apply(a, videoDir, {
			type: "frame.apply",
			params: { frame: SKILL, style: SKILL },
		});
		expect(await sources()).toEqual(MADE_SOURCES());
	});

	test("its language version keeps it, and an analysis project has none", async () => {
		const version = await ok(a, [
			"create",
			join(root, "video-en"),
			"--from",
			videoDir,
			"--lang",
			"en",
		]);
		expect(version.project.sources).toEqual(MADE_SOURCES());
		// it would be an ordinary project with the stranger's video in it
		const into = join(root, "analysis-en");
		const refused = await cli(a, [
			"create",
			into,
			"--from",
			analysisDir,
			"--lang",
			"en",
		]);
		expect(refused.code).not.toBe(0);
		expect(refused.stdout).toContain("language_version_of_analysis");
		const res = await fetch(
			`http://localhost/api/projects/${analysisId}/language-version`,
			{
				unix: a.socket,
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ language: "en", into }),
			},
		);
		expect(res.status).toBe(409);
		expect(existsSync(into)).toBe(false);
	});
});

test("the marker and the sources stay through a rename, a daemon restart and a removal from the list", async () => {
	await apply(a, analysisDir, {
		type: "document.set_name",
		params: { name: "분석 하나" },
	});
	await a.stop();
	a = await start("a");
	const after = await listed(a, analysisId);
	expect(after).toMatchObject({
		name: "분석 하나",
		sources: [REFERENCE_SOURCE()],
		analysis: { reference_id: referenceId, skill: SKILL },
	});

	const closed = await fetch(
		`http://localhost/api/projects/${analysisId}/close`,
		{ unix: a.socket, method: "POST" },
	);
	expect(closed.status).toBe(200);
	expect(await listed(a, analysisId)).toBeUndefined();
	const back = await ok(a, ["create", "--analysis", SHORTS]);
	expect(back).toMatchObject({ created: false, opened: true });
	expect(back.project.id).toBe(analysisId);
});

describe("a project bundle", () => {
	test("carries the template source into a data folder without the skill", async () => {
		const out = join(root, "video.fishcut-bundle");
		await ok(a, ["--project", videoDir, "bundle", "export", "--out", out]);
		const imported = await ok(b, [
			"bundle",
			"import",
			out,
			"--into",
			join(root, "b-video"),
		]);
		expect(imported.project.sources).toEqual(MADE_SOURCES());
		expect(imported.project.analysis).toBeUndefined();
	});

	test("carries the analysis marker: the workspace's analysis project, or a second copy beside it", async () => {
		const out = join(root, "analysis.fishcut-bundle");
		await ok(a, ["--project", analysisDir, "bundle", "export", "--out", out]);
		const marker = {
			url: `https://www.youtube.com/watch?v=${VIDEO}`,
			video_id: `youtube:${VIDEO}`,
			reference_id: referenceId,
			skill: SKILL,
		};
		const c = await start("c");
		try {
			const own = await ok(c, ["create", "--analysis", SHORTS]);
			const bundleInto = async (name: string) =>
				ok(c, ["bundle", "import", out, "--into", join(root, name)]);
			const second = await bundleInto("c-copy");
			expect(second.project.analysis).toEqual({ ...marker, copy: true });
			// a link opens the workspace's own, and a skill is written to it alone
			const again = await ok(c, ["create", "--analysis", SHORTS]);
			expect(again.project.id).toBe(own.project.id);
			await ok(c, [
				"skills",
				"install",
				writeSkill(join(root, "skills-c"), "for-own", {
					sha256: videoSha,
					url: SHORTS,
				}),
			]);
			expect((await listed(c, own.project.id))?.analysis?.skill).toBe(
				"for-own",
			);
			expect((await listed(c, analysisId))?.analysis?.skill).toBe(SKILL);
			// the copy's chat and versions are held back like any analysis project's
			const refused = await cli(c, [
				"create",
				join(root, "c-copy-en"),
				"--from",
				join(root, "c-copy"),
				"--lang",
				"en",
			]);
			expect(refused.stdout).toContain("language_version_of_analysis");

			// the same bundle again: not while the copy is open (one document id), and still a copy afterwards
			const twice = await cli(c, [
				"bundle",
				"import",
				out,
				"--into",
				join(root, "c-twice"),
			]);
			expect(twice.stdout).toContain("project_id_conflict");
			expect(existsSync(join(root, "c-twice"))).toBe(false);
			const closed = await fetch(
				`http://localhost/api/projects/${analysisId}/close`,
				{ unix: c.socket, method: "POST" },
			);
			expect(closed.status).toBe(200);
			expect((await bundleInto("c-twice")).project.analysis).toEqual({
				...marker,
				copy: true,
			});
			expect((await ok(c, ["create", "--analysis", SHORTS])).project.id).toBe(
				own.project.id,
			);
		} finally {
			await c.stop();
		}
		const imported = await ok(b, [
			"bundle",
			"import",
			out,
			"--into",
			join(root, "b-analysis"),
		]);
		expect(imported.project.analysis).toEqual(marker);
		const found = await ok(b, ["create", "--analysis", SHORTS]);
		expect(found).toMatchObject({ created: false });
		expect(found.project.id).toBe(analysisId);
	});

	test("an import whose marker cannot be saved leaves no project behind", async () => {
		const out = join(root, "analysis.fishcut-bundle");
		const d = await start("d");
		try {
			writeFileSync(join(d.dataDir, "project-analysis.json"), "{ broken");
			const into = join(root, "d-analysis");
			const failed = await cli(d, ["bundle", "import", out, "--into", into]);
			expect(failed.code).not.toBe(0);
			expect(failed.stdout).toContain("analysis_not_saved");
			expect(failed.stdout).toContain("project-analysis.json");
			expect(existsSync(into)).toBe(false);
			expect(await projects(d)).toEqual([]);
		} finally {
			await d.stop();
		}
	});
});

test("a moved analysis project is found where it was last open", async () => {
	const link = "https://www.tiktok.com/@sample/video/7000000000000000001";
	const close = async (id: string) =>
		(
			await fetch(`http://localhost/api/projects/${id}/close`, {
				unix: b.socket,
				method: "POST",
			})
		).status;
	const first = await ok(b, ["create", "--analysis", link]);
	expect(await close(first.project.id)).toBe(200);
	const moved = join(root, "moved-analysis");
	renameSync(first.project.path, moved);
	await ok(b, ["open", moved]);
	expect(await close(first.project.id)).toBe(200);
	const again = await ok(b, ["create", "--analysis", `${link}?_r=1`]);
	expect(again).toMatchObject({ created: false, opened: true });
	expect(again.project).toMatchObject({ id: first.project.id, path: moved });
});

test("an analysis project whose folder is gone is made again", async () => {
	const link = "https://www.instagram.com/reel/SynthReel1/?igsh=SHARERTOKEN";
	const first = await ok(b, ["create", "--analysis", link]);
	const res = await fetch(
		`http://localhost/api/projects/${first.project.id}/close`,
		{ unix: b.socket, method: "POST" },
	);
	expect(res.status).toBe(200);
	const kept = `${first.project.path}.kept`;
	cpSync(first.project.path, kept, { recursive: true });
	rmSync(first.project.path, { recursive: true, force: true });
	const second = await ok(b, ["create", "--analysis", link]);
	expect(second.created).toBe(true);
	expect(second.project.id).not.toBe(first.project.id);
	expect(existsSync(second.project.path)).toBe(true);
});

test("the remote address reads sources and makes no project; a forwarded request makes none either", async () => {
	await a.stop();
	a = await start("a", ["--port", "0", "--public-url", PUBLIC]);
	const host = new URL(PUBLIC).host;
	const body = JSON.stringify({ analysis: { url: SHORTS } });
	const send = (lines: string[], payload?: string) =>
		rawRequest(a.port, [
			...lines,
			...(payload
				? [
						"Content-Type: application/json",
						`Content-Length: ${Buffer.byteLength(payload)}`,
						"",
						payload,
					]
				: []),
		]);
	const list = await send([`GET /api/projects HTTP/1.1`, `Host: ${host}`]);
	expect(list.status).toBe(200);
	expect(list.body).toContain(SHORTS);
	expect(list.body).toContain('"analysis"');
	expect(list.body).not.toContain("SHARERTOKEN");

	const before = (await projects(a)).length;
	// only a phone this Mac allowed makes a video there (#2717): the row is closed to a request without a tailnet login, and
	// a login without the phone's address is nobody's
	for (const [extra, why] of [
		[[], "remote_route_forbidden"],
		[["Tailscale-User-Login: someone@example.com"], "tailnet_unverified"],
	] as const) {
		const made = await rawRequest(a.port, [
			"POST /api/projects HTTP/1.1",
			`Host: ${host}`,
			`Origin: ${PUBLIC}`,
			...extra,
			"Content-Type: application/json",
			"Content-Length: 0",
		]);
		expect(made.status).toBe(403);
		expect(made.body).toContain(why);
	}
	// the token on the loopback Host behind a proxy is not this computer
	const forwarded = await fetch(`http://127.0.0.1:${a.port}/api/projects`, {
		method: "POST",
		headers: {
			authorization: `Bearer ${a.token}`,
			"x-forwarded-for": "203.0.113.7",
			"content-type": "application/json",
		},
		body,
	});
	expect(forwarded.status).toBe(403);
	const local = await fetch(`http://127.0.0.1:${a.port}/api/projects`, {
		method: "POST",
		headers: {
			authorization: `Bearer ${a.token}`,
			"content-type": "application/json",
		},
		body,
	});
	expect(local.status).toBe(200);
	expect(await local.json()).toMatchObject({ created: false });
	expect((await projects(a)).length).toBe(before);
});

test("create and the home screen start the same video from a template, with the analysed reference", async () => {
	const d = await start("card");
	try {
		const video = "DDDDDDDDDDD";
		const url = `https://www.youtube.com/shorts/${video}`;
		// the analysed link's download, then the template skill made from it
		const file = join(root, "analysed.mp4");
		cpSync(videoFile, file);
		writeFileSync(
			join(root, "analysed.info.json"),
			JSON.stringify({ webpage_url: url, title: "분석한 영상" }),
		);
		const analysis = (await ok(d, ["create", "--analysis", url])).project.path;
		const ref = (await ok(d, ["--project", analysis, "reference", "add", file]))
			.reference_id;
		await ok(d, [
			...["--project", analysis, "notes", "add", "--reference", ref],
			...["--text", "첫 화면이 결과", "--at", "0.5", "--actor", "human"],
		]);
		await ok(d, [
			"skills",
			"install",
			writeSkill(join(root, "skills-start"), "start-cut", {
				sha256: videoSha,
				url,
			}),
		]);

		const byCli = join(root, "from-cli");
		const made = await ok(d, ["create", byCli, "--style", "start-cut"]);
		expect(made.style_references).toEqual({
			style: "start-cut",
			added: [
				{
					template_source: true,
					video_id: `youtube:${video}`,
					reference_id: expect.any(String),
					// from an analysis only the video comes: the file is renamed and the person's note stays there
					name: `reference-${videoSha.slice(0, 8)}.mp4`,
					notes: 0,
					// and the report names no folder of an analysis
					from: { asset_id: ref },
				},
			],
			skipped: [],
		});

		// the home screen's card: a new project, then core's start commands on the port, where the person is the actor
		const send = async (path: string, body: object) => {
			const res = await fetch(`http://127.0.0.1:${d.port}${path}`, {
				method: "POST",
				headers: {
					authorization: `Bearer ${d.token}`,
					"content-type": "application/json",
				},
				body: JSON.stringify(body),
			});
			expect(res.status).toBe(200);
			return res.json() as Promise<{
				project: { id: string; path: string };
				style_references?: unknown;
			}>;
		};
		const { project } = await send("/api/projects", {});
		const card = { id: "start-cut", label: "start-cut" };
		const home = await send(
			`/api/projects/${project.id}/apply`,
			startCommands(card as Frame, card as Style),
		);
		expect(home.style_references).toEqual({
			...made.style_references,
			added: [
				{
					...made.style_references.added[0],
					reference_id: expect.any(String),
				},
			],
		});
		const made_of = (dir: string) => {
			const doc = JSON.parse(readFileSync(join(dir, "document.json"), "utf8"));
			return {
				frame: doc.frame,
				style: doc.style,
				references: doc.assets.map(
					({ id: _id, ...asset }: { id: string }) => asset,
				),
				notes: (doc.notes ?? []).map(
					(n: { text: string; at_us: number; author: string }) => [
						n.author,
						n.at_us,
						n.text,
					],
				),
			};
		};
		expect(made_of(project.path)).toEqual(made_of(byCli));
		expect(made_of(byCli).notes).toEqual([]);

		// the lines a person reads, also for a template whose video was never analysed here
		const said = async (name: string, style: string) =>
			(
				await runCli(d.dataDir, [
					"--no-start",
					...["create", join(root, name), "--style", style],
				])
			).stdout;
		expect(await said("said", "start-cut")).toMatch(
			new RegExp(
				`style references \\(start-cut\\): 1 added, 0 skipped\n  added template source youtube:${video} as asset_\\w+ \\(0 notes\\)`,
			),
		);
		await ok(d, [
			"skills",
			"install",
			writeSkill(join(root, "skills-received"), "received-cut", {
				sha256: "3".repeat(64),
				url: "https://www.youtube.com/shorts/EEEEEEEEEEE",
			}),
		]);
		expect(await said("said-received", "received-cut")).toContain(
			"  skipped template source youtube:EEEEEEEEEEE: no_analysis (",
		);

		// a link of another service is a source of an ordinary project, and still no analysis
		const elsewhere = join(root, "elsewhere.mp4");
		cpSync(videoFile, elsewhere);
		writeFileSync(
			join(root, "elsewhere.info.json"),
			JSON.stringify({ webpage_url: "https://example.com/v/1?utm_source=x" }),
		);
		await ok(d, ["--project", byCli, "reference", "add", elsewhere]);
		const listed = await ok(d, ["--project", byCli, "sources"]);
		expect(
			listed.sources.map((s: { role: string; url: string }) => [s.role, s.url]),
		).toContainEqual(["reference", "https://example.com/v/1"]);
	} finally {
		await d.stop();
	}
}, 60_000);
