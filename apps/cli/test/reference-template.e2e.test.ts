// `reference template-skill` (#2540) from the real CLI and daemon, on a temporary data folder: a generated reference
// video, a made-up rea-video 분석 묶음 beside it, the skill written and installed, then used for a new project.
import { afterAll, beforeAll, expect, test } from "bun:test";
import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { makeReferenceFixture } from "../../../packages/core/providers/test/reference-fixture.ts";
import {
	BREAKDOWN,
	JUDGEMENT,
	ON_SCREEN,
} from "../../../packages/core/test/synthetic-analysis-record.ts";
import {
	cleanup,
	cli,
	type RunningDaemon,
	startDaemon,
	tempDir,
} from "./helpers.ts";

const URL = "https://www.youtube.com/watch?v=synthetic01";
const NAME = "question-twist";
let root: string;
let daemon: RunningDaemon;
let project: string;
let refId = "";
let sha256 = "";

const run = (dir: string, args: string[], stdin?: string) =>
	cli(
		daemon.dataDir,
		["--project", dir, ...args, "--json"],
		stdin === undefined ? {} : { stdin },
	);

beforeAll(async () => {
	root = tempDir("fc-rtpl.");
	daemon = await startDaemon(root);
	project = join(root, "analysed");
	const video = join(root, "ref.mp4");
	await makeReferenceFixture(video);
	writeFileSync(
		join(root, "ref.info.json"),
		JSON.stringify({
			webpage_url: `${URL}&si=SHARERTOKEN`,
			title: "합성 시험용 제목",
			channel: "합성 채널",
		}),
	);
	expect((await run(project, ["create", project, "--name", "ref"])).code).toBe(
		0,
	);
	const added = await run(project, ["reference", "add", video]);
	expect(added.code, added.stderr).toBe(0);
	refId = added.json.reference_id;
	const doc = await run(project, ["show", "--doc"]);
	const asset = (doc.json.doc ?? doc.json.document).assets.find(
		(a: { id: string }) => a.id === refId,
	);
	sha256 = asset.source.sha256;
	// the project keeps the link as it was shared
	expect(asset.props.source_url).toContain("SHARERTOKEN");
});

afterAll(async () => {
	await daemon?.stop();
	cleanup(root);
});

const make = (out: string, extra: string[] = [], judgement = JUDGEMENT) =>
	run(
		project,
		[
			"reference",
			"template-skill",
			refId,
			"--frame",
			"fullscreen",
			"--out",
			out,
			"--params",
			"-",
			...extra,
		],
		JSON.stringify(judgement),
	);

test("a reference without an analysis writes nothing", async () => {
	const out = join(root, "none", NAME);
	const got = await make(out);
	expect(got.code).not.toBe(0);
	expect(got.stdout).toContain("not_analyzed");
	expect(existsSync(out)).toBe(false);
});

test("analysis record to an installed template that a new video is made from", async () => {
	const bundle = join(project, "analysis", "references", refId, "rea-video");
	mkdirSync(bundle, { recursive: true });
	writeFileSync(join(bundle, "breakdown.json"), JSON.stringify(BREAKDOWN));

	// a judgement that repeats the reference is refused before anything is written
	const out = join(root, "made", NAME);
	const copied = await make(out, [], {
		...JUDGEMENT,
		summary: `${ON_SCREEN[0]}`,
	});
	expect(copied.code).not.toBe(0);
	expect(copied.stdout).toContain("template_refused");
	expect(copied.stdout).toContain("summary");
	expect(existsSync(out)).toBe(false);

	const made = await make(out, ["--install"]);
	expect(made.code, made.stderr || made.stdout).toBe(0);
	expect(made.json).toMatchObject({ ok: true, name: NAME, installed: true });
	expect(made.json.files).toContain("references/cuts.md");
	// everything was read, so there is nothing to run
	expect(made.json.next).toBeUndefined();

	// an existing folder is never written into
	const before = readFileSync(join(out, "SKILL.md"), "utf8");
	writeFileSync(join(out, "SKILL.md"), `${before}mine\n`);
	const again = await make(out);
	expect(again.code).not.toBe(0);
	expect(again.stdout).toContain("conflict");
	expect(readFileSync(join(out, "SKILL.md"), "utf8")).toBe(`${before}mine\n`);
	expect(readdirSync(join(root, "made"))).toEqual([NAME]);

	// the installed skill holds the video it was made from as data (영상 출처, #2541)
	const sourceVideo = {
		sha256,
		url: URL,
		title: "합성 시험용 제목",
		channel: "합성 채널",
	};
	const installed = JSON.parse(
		readFileSync(
			join(daemon.dataDir, "skills", NAME, "assets/styles", `${NAME}.json`),
			"utf8",
		),
	);
	expect(installed.source_video).toEqual(sourceVideo);

	const check = await run(project, ["skills", "check", NAME]);
	expect(check.code, check.stdout).toBe(0);

	const second = join(root, "second");
	const created = await run(second, [
		"create",
		second,
		"--name",
		"second",
		"--frame",
		NAME,
		"--style",
		NAME,
	]);
	expect(created.code, created.stderr || created.stdout).toBe(0);
	const shown = await run(second, ["show", "--doc"]);
	const doc = shown.json.doc ?? shown.json.document;
	expect([doc.frame, doc.style]).toEqual([NAME, NAME]);
	// the source stays with the video made from the template
	expect(doc.template_snapshot.style.source_video).toEqual(sourceVideo);
	expect(doc.template_snapshot.style.source).toContain(URL);
	expect(doc.template_snapshot.style.source).toContain(sha256);
	expect(doc.template_snapshot.frame.source).toContain(sha256);
	// the skill does not pass on who shared the link
	expect(JSON.stringify(doc.template_snapshot)).not.toContain("SHARERTOKEN");
	expect(
		readFileSync(join(out, "references/source.json"), "utf8"),
	).not.toContain("SHARERTOKEN");

	const report = await run(second, ["style", "check", "--style", NAME]);
	expect(report.json.report, report.stdout).toMatchObject({
		style: NAME,
		frame: NAME,
	});
	const ids = report.json.report.checks.map((c: { id: string }) => c.id);
	expect(ids).toEqual(expect.arrayContaining(["duration", "narration", "bgm"]));
});

test("what a further analysis would fill in is told to the caller, never written into the skill", async () => {
	const unread = {
		...BREAKDOWN,
		// no transcript was made, and nobody looked at cuts the tools are not sure of
		speech: {},
		shots: BREAKDOWN.shots.map((s) => ({
			...s,
			base: { label: "ai_video", confidence: 0.4, decided_by: "deterministic" },
			deterministic: { probs: { ai_video: 0.4, cg_3d: 0.3 } },
		})),
	};
	writeFileSync(
		join(
			project,
			"analysis",
			"references",
			refId,
			"rea-video",
			"breakdown.json",
		),
		JSON.stringify(unread),
	);
	const out = join(root, "unread", NAME);
	const made = await make(out);
	expect(made.code, made.stderr || made.stdout).toBe(0);
	const next = made.json.next as string[];
	expect(next).toHaveLength(3);
	expect(next[0]).toContain(
		`reference analyze ${refId} --params '{"model":"rea-video-analysis","full_analysis":true}' --wait`,
	);
	expect(next[1]).toContain(`reference review-prepare ${refId} --wait`);
	expect(next[2]).toContain(
		`reference review-apply ${refId} --params '{"reviewer":"agent"}' --wait`,
	);
	for (const command of next) expect(command).toContain(`--project ${project}`);
	// whoever receives the skill has no reference to analyse again
	const skill = readFileSync(join(out, "SKILL.md"), "utf8");
	for (const word of ["full_analysis", "review-prepare", "review-apply"])
		expect(skill).not.toContain(word);
});

test("--install belongs to this command only", async () => {
	const got = await run(project, ["reference", "list", "--install"]);
	expect(got.code).not.toBe(0);
	expect(got.stdout).toContain("--install is only supported");
});
