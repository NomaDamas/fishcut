// The HyperFrames frames end to end through the real daemon and CLI (row 13), with the real HyperFrames provider over
// the fake binary (packages/core/providers/test/fake-hyperframes.ts): `create --frame canvas` adds the frame's tracks
// and starts its composition in hf/ (fonts, GSAP of the pinned HyperFrames, title filled), a second start is refused,
// composition.render puts the clip on the frame's screen track, and after the HTML is edited composition.rerender
// renders it into the same segment (one undo takes it back). `create --frame fullscreen --aspect 16:9` makes a
// 1920x1080 document. The real render of the frames is AC-9 (scripts/proof/checks/ac-9.sh).
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	cleanup,
	cli,
	REPO,
	type RunningDaemon,
	startDaemon,
	tempDir,
} from "./helpers.ts";

const FAKE = join(REPO, "packages/core/providers/test/fake-hyperframes.ts");
let root: string;
let daemon: RunningDaemon;

beforeAll(async () => {
	// composition.start copies the GSAP file the pinned HyperFrames ships: install it from bun.lock (fast when present)
	const install = Bun.spawnSync(
		["bun", "install", "--frozen-lockfile", "--silent"],
		{ cwd: join(REPO, "packages/core/providers/visual/hyperframes") },
	);
	if (install.exitCode !== 0)
		throw new Error(`HyperFrames install failed: ${install.stderr.toString()}`);
	root = tempDir("fc-hf-frames.");
	daemon = await startDaemon(root, { FISHCUT_PROVIDER_MODULES: FAKE });
});

afterAll(async () => {
	await daemon?.stop();
	cleanup(root);
});

// biome-ignore lint/suspicious/noExplicitAny: test reads the saved JSON document
type Node = any;
const readDoc = (project: string): Node =>
	JSON.parse(readFileSync(join(project, "document.json"), "utf8"));
const segments = (doc: Node): Node[] =>
	doc.tracks.flatMap((t: Node) => t.segments);
const assetOf = (doc: Node, id: string): Node =>
	doc.assets.find((m: Node) => m.id === id);

describe("HyperFrames frames through the CLI", () => {
	// covers(command): frame-composition-start
	test("create --frame canvas starts the composition; render, edit, rerender into the same segment, undo", async () => {
		const project = join(root, "canvas-short");
		const run = (args: string[]) =>
			cli(daemon.dataDir, ["--project", project, ...args]);
		const created = await cli(daemon.dataDir, [
			"create",
			project,
			"--name",
			"캔버스 <시험>",
			"--frame",
			"canvas",
			"--json",
		]);
		expect(created.code).toBe(0);
		expect(created.json.composition).toMatchObject({
			frame: "canvas",
			dir: "hf",
			entry: "index.html",
		});
		const hf = join(project, "hf");
		expect(created.json.composition.files).toContain(
			"assets/vendor/gsap.min.js",
		);
		for (const f of [
			"index.html",
			"data/timeline.js",
			"src/main.js",
			"assets/fonts/Pretendard-ExtraBold.otf",
			"assets/vendor/gsap.min.js",
		])
			expect(existsSync(join(hf, f))).toBe(true);
		const html = readFileSync(join(hf, "index.html"), "utf8");
		expect(html).toContain("캔버스 &lt;시험&gt;");
		expect(html).not.toContain("{{");
		// no leftover staging folder next to hf/
		expect(readdirSync(project).filter((n) => n.includes(".start-"))).toEqual(
			[],
		);
		let doc = readDoc(project);
		expect(doc.tracks.map((t: Node) => t.id)).toContain("trk_screen");
		// one undo entry (frame.apply); starting the composition changes no document
		const shown = await run(["show", "--json"]);
		expect(shown.json.project.undo.length).toBe(1);

		const again = await run([
			"job",
			"composition.start",
			"--params",
			"{}",
			"--json",
		]);
		expect(again.json.error.code).toBe("exists");
		const notHf = await run([
			"job",
			"composition.start",
			"--params",
			JSON.stringify({ frame: "letterbox", dir: "other" }),
			"--json",
		]);
		expect(notHf.json.error.code).toBe("no_composition");

		// the AI shortens the composition, renders it on the frame's screen track
		writeFileSync(
			join(hf, "index.html"),
			html.replaceAll('data-duration="32"', 'data-duration="1"'),
		);
		const rendered = await run([
			"job",
			"composition.render",
			"--wait",
			"--params",
			JSON.stringify({
				dir: "hf",
				track_id: "trk_screen",
				model: "fake-hyperframes-model",
			}),
			"--json",
		]);
		expect(rendered.json.job.status).toBe("done");
		doc = readDoc(project);
		const [seg] = segments(doc);
		const first = assetOf(doc, seg.asset_id);
		expect(first.kind).toBe("video");
		expect(
			doc.tracks.find((t: Node) => t.id === "trk_screen").segments,
		).toHaveLength(1);
		// a person moves the clip; the rerender keeps that and swaps only the clip. The screen track is the main track
		// (#1094): with its magnet on a lone clip always starts at 0, so the person turns the magnet off first
		expect(
			(
				await run([
					"apply",
					JSON.stringify([
						{
							type: "track.set_main",
							params: { track_id: "trk_screen", magnet: false },
						},
						{
							type: "segment.move",
							params: { segment_id: seg.id, at_us: 500_000 },
						},
					]),
					"--json",
				])
			).code,
		).toBe(0);
		writeFileSync(
			join(hf, "data/timeline.js"),
			readFileSync(join(hf, "data/timeline.js"), "utf8").replace(
				'"hook"',
				'"hook2"',
			),
		);
		const rerendered = await run([
			"job",
			"composition.rerender",
			"--wait",
			"--params",
			JSON.stringify({ segment_id: seg.id }),
			"--json",
		]);
		expect(rerendered.json.job.status).toBe("done");
		expect(rerendered.json.job.result).toMatchObject({ segment_id: seg.id });
		doc = readDoc(project);
		const [after] = segments(doc);
		expect(after.id).toBe(seg.id);
		expect(after.at_us).toBe(500_000);
		const second = assetOf(doc, after.asset_id);
		expect(second.id).not.toBe(first.id);
		expect(second.provenance.params).toMatchObject({
			model: "fake-hyperframes-model",
			composition_dir: "hf",
			entry: "index.html",
		});
		expect(second.source.path).not.toBe(first.source.path);
		// a segment that no composition made is refused
		const text = await run([
			"apply",
			JSON.stringify({
				type: "segment.add",
				params: {
					track_id: "trk_subtitle",
					id: "seg_t",
					at_us: 0,
					duration_us: 1_000_000,
					asset: { kind: "text", props: { text: "자막" } },
				},
			}),
			"--json",
		]);
		expect(text.code).toBe(0);
		const wrong = await run([
			"job",
			"composition.rerender",
			"--params",
			JSON.stringify({ segment_id: "seg_t" }),
			"--json",
		]);
		expect(wrong.json.error.code).toBe("not_a_composition");
		expect((await run(["undo", "--json"])).code).toBe(0);
		// undo of the rerender (the system entry that placed its placeholder) brings the first clip back
		expect((await run(["undo", "--json"])).code).toBe(0);
		doc = readDoc(project);
		expect(segments(doc)[0].asset_id).toBe(first.id);
	}, 60_000);

	test("create --frame fullscreen --aspect 16:9 is 1920x1080 and has no composition; bad shapes are refused; style check picks the one style that fits the frame or asks for one", async () => {
		const wide = join(root, "wide");
		const created = await cli(daemon.dataDir, [
			"create",
			wide,
			"--frame",
			"fullscreen",
			"--aspect",
			"16:9",
			"--json",
		]);
		expect(created.code).toBe(0);
		expect(created.json.composition).toBeUndefined();
		expect(readDoc(wide).canvas).toEqual({
			width: 1920,
			height: 1080,
			fps: { num: 30, den: 1 },
		});
		expect(existsSync(join(wide, "hf"))).toBe(false);
		// style check without --style: three styles fit fullscreen (explainer, what-if, hey-claude, row 15), so the caller names one
		const check = await cli(daemon.dataDir, [
			"--project",
			wide,
			"style",
			"check",
			"--json",
		]);
		expect(check.json.error.code).toBe("style_not_found");
		expect(check.json.error.message).toContain("3 styles fit");
		const named = await cli(daemon.dataDir, [
			"--project",
			wide,
			"style",
			"check",
			"--style",
			"what-if",
			"--json",
		]);
		expect(named.json.report).toMatchObject({
			style: "what-if",
			frame: "fullscreen",
		});
		const bad = await cli(daemon.dataDir, [
			"create",
			join(root, "bad"),
			"--frame",
			"canvas",
			"--aspect",
			"16:9",
			"--json",
		]);
		expect(bad.code).not.toBe(0);
		expect(JSON.stringify(bad.json.error)).toContain("takes 9:16");
		const noFrame = await cli(daemon.dataDir, [
			"create",
			join(root, "bad2"),
			"--aspect",
			"16:9",
			"--json",
		]);
		expect(noFrame.json.error.code).toBe("usage");
		// product-stage takes 60 fps
		const stage = join(root, "stage");
		expect(
			(
				await cli(daemon.dataDir, [
					"create",
					stage,
					"--frame",
					"product-stage",
					"--json",
				])
			).code,
		).toBe(0);
		expect(readDoc(stage).canvas.fps).toEqual({ num: 60, den: 1 });
		const stageCheck = await cli(daemon.dataDir, [
			"--project",
			stage,
			"style",
			"check",
			"--json",
		]);
		expect(stageCheck.json.report).toMatchObject({
			style: "motion-graphics",
			frame: "product-stage",
		});
		expect(existsSync(join(stage, "hf/assets/vendor/three.min.js"))).toBe(true);
	}, 60_000);

	test("templates list: explainer fits canvas and fullscreen; what-if and hey-claude fit fullscreen (row 15)", async () => {
		const list = await cli(daemon.dataDir, ["templates", "list", "--json"]);
		const explainer = list.json.styles.find((s: Node) => s.id === "explainer");
		expect(explainer.frames).toEqual(["canvas", "fullscreen"]);
		for (const id of ["what-if", "hey-claude"])
			expect(list.json.styles.find((s: Node) => s.id === id).frames).toEqual([
				"fullscreen",
			]);
		const mg = list.json.styles.find((s: Node) => s.id === "motion-graphics");
		expect(mg.frames).toEqual(["product-stage"]);
	});
});
