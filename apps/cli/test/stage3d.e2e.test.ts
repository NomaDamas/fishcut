// End to end through the real daemon and CLI with the fake 3D stage provider (FISHCUT_PROVIDER_MODULES):
// visual3d.render places one placeholder segment per cut, fills each with an alpha WebM; a person trims, moves
// and turns down one cut; visual3d.regenerate_cut shows a placeholder in that segment, then a new clip lands in
// the same segment with the edits kept; undo takes the regenerate back to the first clip. 3D cut choices (#837):
// stage3d.set_cut is one entry per change and renders nothing; 다시 만들기 renders them and keeps them; the clip cache.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Planner } from "../../../packages/core/planner/index.ts";
import {
	cleanup,
	cli,
	REPO,
	type RunningDaemon,
	startDaemon,
	tempDir,
} from "./helpers.ts";

const FAKE = join(REPO, "packages/core/providers/test/fake-stage3d.ts");
let root: string;
let daemon: RunningDaemon;
let project: string;

beforeAll(async () => {
	root = tempDir("fc-stage3d.");
	daemon = await startDaemon(root, {
		FISHCUT_PROVIDER_MODULES: FAKE,
		FISHCUT_FAKE_STAGE3D_DELAY_MS: "600",
		FISHCUT_FAKE_STAGE3D_RUST: process.env.FISHCUT_FAKE_STAGE3D_RUST ?? "0",
	});
	project = join(root, "short");
});

afterAll(async () => {
	await daemon?.stop();
	cleanup(root);
});

// biome-ignore lint/suspicious/noExplicitAny: test reads the saved JSON document
type Node = any;
const readDoc = (): Node =>
	JSON.parse(readFileSync(join(project, "document.json"), "utf8"));
const segments = (doc: Node): Node[] =>
	doc.tracks.flatMap((t: Node) => t.segments);
const matOf = (doc: Node, id: string): Node =>
	doc.assets.find((m: Node) => m.id === id);
const run = (args: string[]) =>
	cli(daemon.dataDir, ["--project", project, ...args]);

const STAGE3D = {
	w: 64,
	h: 96,
	fps: 30,
	cuts: [
		{
			id: "c1",
			frames: 9,
			prop: "mug",
			motion: "present",
			stage: "void",
			seed: 0,
		},
		{
			id: "c2",
			frames: 6,
			prop: "bear",
			motion: "present",
			stage: "void",
			seed: 0,
		},
	],
};

function checkClip(doc: unknown, assetId: string): void {
	const m = matOf(doc, assetId);
	expect(m.kind).toBe("video");
	expect(m.props.has_alpha).toBe(true);
	expect(m.props.has_audio).toBe(false);
	expect(m.provenance.provider).toBe("fake-stage3d");
	expect(m.provenance.job_id).toMatch(/^job_/);
	const bytes = readFileSync(join(project, m.source.path));
	expect(createHash("sha256").update(bytes).digest("hex")).toBe(
		m.source.sha256,
	);
}

describe("3D stage jobs through the daemon", () => {
	test("render, edit, regenerate one cut in place, undo", async () => {
		expect(
			(await cli(daemon.dataDir, ["create", project, "--json"])).code,
		).toBe(0);
		writeFileSync(join(project, "stage3d.json"), JSON.stringify(STAGE3D));

		const bad = await run([
			"job",
			"visual3d.render",
			"--params",
			'{"cuts":"../x.json"}',
			"--json",
		]);
		expect(bad.json.error.code).toBe("bad_params");
		const missing = await run([
			"job",
			"visual3d.render",
			"--params",
			'{"cuts":"nope.json"}',
			"--json",
		]);
		expect(missing.json.error.code).toBe("not_found");

		// cut ids become file names and argv values: a path or an option is refused before anything happens
		const revision = readDoc();
		for (const bad of ["../evil", "-rf", "a/b", "$(x)"]) {
			writeFileSync(
				join(project, "evil.json"),
				JSON.stringify({ ...STAGE3D, cuts: [{ ...STAGE3D.cuts[0], id: bad }] }),
			);
			const refused = await run([
				"job",
				"visual3d.render",
				"--params",
				JSON.stringify({ cuts: "evil.json", model: "fake-stage3d-model" }),
				"--json",
			]);
			expect(refused.json.error.code).toBe("bad_params");
			expect(refused.json.error.message).toContain("must match");
		}
		expect(readDoc()).toEqual(revision);
		expect(existsSync(join(project, "media"))).toBe(false);
		expect(existsSync(join(root, "evil.webm"))).toBe(false);

		const started = await run([
			"job",
			"visual3d.render",
			"--params",
			JSON.stringify({
				cuts: "stage3d.json",
				model: "fake-stage3d-model",
				at_us: 100_000,
			}),
			"--json",
		]);
		expect(started.code).toBe(0);
		// placeholders are in the document before the worker finishes
		let doc = readDoc();
		const placed = segments(doc);
		expect(placed).toHaveLength(2);
		expect(placed.map((s) => matOf(doc, s.asset_id).kind)).toEqual([
			"placeholder",
			"placeholder",
		]);
		expect(placed.map((s) => [s.at_us, s.duration_us])).toEqual([
			[100_000, 300_000],
			[400_000, 200_000],
		]);

		const done = await run([
			"job-status",
			started.json.job.id,
			"--wait",
			"--json",
		]);
		expect(done.json.job.status).toBe("done");
		expect(
			done.json.job.result.cuts.map((c: { cut_id: string }) => c.cut_id),
		).toEqual(["c1", "c2"]);
		doc = readDoc();
		const segs = segments(doc);
		expect(segs.map((s) => s.id)).toEqual(placed.map((s) => s.id));
		for (const s of segs) {
			expect(s.kind).toBe("video");
			checkClip(doc, s.asset_id);
		}
		expect(
			doc.assets.some((m: { kind: string }) => m.kind === "placeholder"),
		).toBe(false);

		// a person trims, moves and turns down cut 1
		const c1 = segs[0];
		const firstClip = matOf(doc, c1.asset_id);
		const edits = await run([
			"apply",
			JSON.stringify([
				{
					type: "segment.trim",
					params: { segment_id: c1.id, edge: "end", to_us: 300_000 },
				},
				{ type: "segment.move", params: { segment_id: c1.id, at_us: 150_000 } },
				{
					type: "segment.set_audio",
					params: { segment_id: c1.id, props: { volume: 0.4 } },
				},
			]),
			"--actor",
			"human",
			"--json",
		]);
		expect(edits.code).toBe(0);
		const before = segments(readDoc()).find((s) => s.id === c1.id);
		expect([before.at_us, before.duration_us, before.props.volume]).toEqual([
			150_000, 200_000, 0.4,
		]);

		const regen = await run([
			"job",
			"visual3d.regenerate_cut",
			"--params",
			JSON.stringify({ segment_id: c1.id, cut: { seed: 3 } }),
			"--json",
		]);
		expect(regen.code).toBe(0);
		doc = readDoc();
		const during = segments(doc).find((s) => s.id === c1.id);
		expect(matOf(doc, during.asset_id).kind).toBe("placeholder");
		expect([during.at_us, during.duration_us, during.props.volume]).toEqual([
			150_000, 200_000, 0.4,
		]);
		const twice = await run([
			"job",
			"visual3d.regenerate_cut",
			"--params",
			JSON.stringify({ segment_id: c1.id }),
			"--json",
		]);
		expect(twice.json.error.code).toBe("busy");

		const regenDone = await run([
			"job-status",
			regen.json.job.id,
			"--wait",
			"--json",
		]);
		expect(regenDone.json.job.status).toBe("done");
		doc = readDoc();
		const after = segments(doc).find((s) => s.id === c1.id);
		expect(after.asset_id).not.toBe(c1.asset_id);
		checkClip(doc, after.asset_id);
		expect(matOf(doc, after.asset_id).source.sha256).not.toBe(
			firstClip.source.sha256,
		);
		expect(matOf(doc, after.asset_id).provenance.params.cut.seed).toBe(3);
		for (const field of ["at_us", "duration_us", "source", "edited"])
			expect(after[field]).toEqual(before[field]);
		expect(after.props.volume).toBe(0.4);
		expect(segments(doc).find((s) => s.id === segs[1].id)).toEqual(segs[1]);
		expect(existsSync(join(project, firstClip.source.path))).toBe(true);

		// undo takes back the regenerate (placeholder + filled clip), leaving cut 1 on its first clip and edits
		expect((await run(["undo", "--json"])).code).toBe(0);
		const undone = segments(readDoc()).find((s) => s.id === c1.id);
		expect(undone.asset_id).toBe(c1.asset_id);
		expect(undone.props.volume).toBe(0.4);
		// The original kit model and a different renderer share the same cut schema.
		const swap = (model: string) =>
			run([
				"job",
				"visual3d.regenerate_cut",
				"--params",
				JSON.stringify({ segment_id: c1.id, model }),
				"--json",
			]);
		const snapshot = readDoc();
		for (const model of ["cozyclay-previz", "not-an-installed-model"]) {
			const bad = await swap(model);
			expect(bad.code).not.toBe(0);
			expect(readDoc()).toEqual(snapshot);
		}
		const alternate = await swap("fake-stage3d-alt-model");
		expect(alternate.code, alternate.stderr || alternate.stdout).toBe(0);
		const wait = async (id: string) =>
			(await run(["job-status", id, "--wait", "--json"])).json.job;
		const duringEdit = await run([
			"apply",
			JSON.stringify({
				type: "segment.set_audio",
				params: { segment_id: c1.id, props: { volume: 0.25 } },
			}),
			"--actor",
			"human",
			"--json",
		]);
		expect(duringEdit.code).toBe(0);
		const finished = await wait(alternate.json.job.id);
		expect(finished.status, JSON.stringify(finished)).toBe("done");
		doc = readDoc();
		const changed = segments(doc).find((s) => s.id === c1.id);
		const altAsset = matOf(doc, changed.asset_id);
		expect(altAsset.provenance.provider).toBe("fake-stage3d-alt");
		expect(altAsset.provenance.params.model).toBe("fake-stage3d-alt-model");
		expect(altAsset.provenance.recipe_hash).not.toBe(
			firstClip.provenance.recipe_hash,
		);
		expect(altAsset.source.sha256).not.toBe(firstClip.source.sha256);
		expect(changed.props.volume).toBe(0.25);
		for (const field of ["at_us", "duration_us", "source"])
			expect(changed[field]).toEqual(before[field]);
		expect(segments(doc).find((s) => s.id === segs[1].id)).toEqual(segs[1]);
		const restored = await wait((await swap("fake-stage3d-model")).json.job.id);
		expect(restored.status).toBe("done");
		expect(restored.message).toContain("from the clip cache");
		expect(
			matOf(readDoc(), restored.result.cuts[0].asset_id).source.sha256,
		).toBe(firstClip.source.sha256);
		expect((await run(["undo", "--json"])).code).toBe(0);
		expect(segments(readDoc()).find((s) => s.id === c1.id)).toEqual(changed);
		// A same-size damaged file must miss the cache and be drawn again.
		const cacheFile = join(
			daemon.dataDir,
			"cache/3d/clips",
			`${firstClip.provenance.recipe_hash}.webm`,
		);
		const broken = readFileSync(cacheFile);
		broken[0] = 0;
		writeFileSync(cacheFile, broken);
		const repaired = await wait((await swap("fake-stage3d-model")).json.job.id);
		expect(repaired.status).toBe("done");
		expect(repaired.message ?? "").not.toContain("from the clip cache");
		expect(readFileSync(cacheFile)[0]).not.toBe(0);
		// A provider can report the requested frame count with an honest digest of a shorter clip.
		const prior = readDoc();
		const short = await swap("fake-stage3d-short");
		expect(short.code).toBe(0);
		const failed = await wait(short.json.job.id);
		expect(failed.status).toBe("failed");
		expect(JSON.stringify(failed)).toContain("does not match its stage");
		const pending = readDoc();
		const placeholder = matOf(
			pending,
			segments(pending).find((s) => s.id === c1.id).asset_id,
		);
		expect(placeholder.kind).toBe("placeholder");
		expect(
			existsSync(
				join(
					daemon.dataDir,
					"cache/3d/clips",
					`${placeholder.provenance.recipe_hash}.webm`,
				),
			),
		).toBe(false);
		expect((await run(["undo", "--json"])).code).toBe(0);
		expect(segments(readDoc())).toEqual(segments(prior));
	}, 60_000);

	// covers(command): stage3d-cut-edit
	test("3D cut choices (#837): one entry per change, nothing renders until 다시 만들기, which keeps them; the same input renders once", async () => {
		const dir = join(root, "cut-edit");
		const runP = (args: string[]) =>
			cli(daemon.dataDir, ["--project", dir, ...args]);
		const readP = (): Node =>
			JSON.parse(readFileSync(join(dir, "document.json"), "utf8"));
		const undoCount = async () =>
			(await runP(["show", "--json"])).json.project.undo.length;
		const jobCount = async () =>
			(await runP(["jobs", "--json"])).json.jobs.length;
		expect((await cli(daemon.dataDir, ["create", dir, "--json"])).code).toBe(0);
		writeFileSync(join(dir, "stage3d.json"), JSON.stringify(STAGE3D));
		const started = await runP([
			"job",
			"visual3d.render",
			"--params",
			JSON.stringify({ cuts: "stage3d.json", model: "fake-stage3d-model" }),
			"--json",
		]);
		expect(
			(await runP(["job-status", started.json.job.id, "--wait", "--json"])).json
				.job.status,
		).toBe("done");
		const seg = segments(readP())[0];
		const clip = seg.asset_id;
		const firstSha = matOf(readP(), clip).source.sha256;

		// a person picks a camera and a value: one history entry each, no job, the clip as it was
		const undo0 = await undoCount();
		const jobs0 = await jobCount();
		const setCut = (params: object) =>
			runP([
				"apply",
				JSON.stringify({
					type: "stage3d.set_cut",
					params: { segment_id: seg.id, ...params },
				}),
				"--actor",
				"human",
				"--json",
			]);
		expect((await setCut({ set: { camera: "orbit" } })).code).toBe(0);
		expect((await setCut({ params: { camera: { radius: 5 } } })).code).toBe(0);
		expect(await undoCount()).toBe(undo0 + 2);
		expect(await jobCount()).toBe(jobs0);
		let doc = readP();
		let now = segments(doc).find((s) => s.id === seg.id);
		expect(now.asset_id).toBe(clip);
		expect(now.stage3d_cut).toEqual({
			camera: "orbit",
			params: { camera: { radius: 5 } },
		});
		// the kit's module data refuses what it does not have; the document stays
		const refused = await setCut({ params: { camera: { radius: 99 } } });
		expect(refused.code).not.toBe(0);
		expect(refused.json.error.details[0].message).toContain("maximum 14");
		expect(await undoCount()).toBe(undo0 + 2);

		// 다시 만들기 renders the cut with the choices and keeps them on the segment
		const remake = await runP([
			"job",
			"visual3d.regenerate_cut",
			"--params",
			JSON.stringify({ segment_id: seg.id }),
			"--json",
		]);
		expect(remake.code).toBe(0);
		const remade = await runP([
			"job-status",
			remake.json.job.id,
			"--wait",
			"--json",
		]);
		expect(remade.json.job.status).toBe("done");
		doc = readP();
		now = segments(doc).find((s) => s.id === seg.id);
		expect(now.asset_id).not.toBe(clip);
		const made = matOf(doc, now.asset_id).provenance.params.cut;
		expect([made.camera, made.params.camera.radius]).toEqual(["orbit", 5]);
		expect(now.stage3d_cut).toEqual({
			camera: "orbit",
			params: { camera: { radius: 5 } },
		});

		const regenerate = async () => {
			const r = await runP([
				"job",
				"visual3d.regenerate_cut",
				"--params",
				JSON.stringify({ segment_id: seg.id }),
				"--json",
			]);
			expect(r.code).toBe(0);
			return (await runP(["job-status", r.json.job.id, "--wait", "--json"]))
				.json.job;
		};
		// asked again for the very cut the clip is: drawn again, not taken from the cache
		const fresh = await regenerate();
		expect(fresh.status).toBe("done");
		expect(fresh.message ?? "").not.toContain("from the clip cache");
		// back to the camera the first clip had: that input was rendered before, so its clip is used again
		expect((await setCut({ set: { camera: "static" } })).code).toBe(0);
		expect(segments(readP()).find((s) => s.id === seg.id).stage3d_cut).toEqual({
			camera: "static",
		});
		const back = await regenerate();
		expect(back.status).toBe("done");
		expect(back.message).toContain("from the clip cache");
		const reused = matOf(readP(), segments(readP())[0].asset_id);
		expect(reused.source.sha256).toBe(firstSha);
		expect(reused.provenance.params.cut.camera).toBe("static");

		// a combination the kit cannot render is refused before the clip is touched
		expect((await setCut({ set: { camera: "pass-through" } })).code).toBe(0);
		const before = readP();
		const bad = await runP([
			"job",
			"visual3d.regenerate_cut",
			"--params",
			JSON.stringify({ segment_id: seg.id }),
			"--json",
		]);
		expect(bad.json.error.code).toBe("bad_cut");
		expect(bad.json.error.message).toContain("pass-through");
		expect(readP()).toEqual(before);
	}, 60_000);

	// row 15 (#411): on the fullscreen frame the 3D cuts go on the screen track and fill the whole 9:16 canvas
	test("fullscreen: 3D cuts on the screen track cover the whole canvas", async () => {
		const full = join(root, "full");
		const runFull = (args: string[]) =>
			cli(daemon.dataDir, ["--project", full, ...args]);
		expect(
			(
				await cli(daemon.dataDir, [
					"create",
					full,
					"--frame",
					"fullscreen",
					"--json",
				])
			).code,
		).toBe(0);
		writeFileSync(
			join(full, "stage3d.json"),
			JSON.stringify({ ...STAGE3D, w: 108, h: 192 }),
		);
		const started = await runFull([
			"job",
			"visual3d.render",
			"--params",
			JSON.stringify({
				cuts: "stage3d.json",
				model: "fake-stage3d-model",
				track_id: "trk_screen",
			}),
			"--json",
		]);
		expect(started.code).toBe(0);
		const done = await runFull([
			"job-status",
			started.json.job.id,
			"--wait",
			"--json",
		]);
		expect(done.json.job.status).toBe("done");
		expect(done.json.job.result.track_id).toBe("trk_screen");
		const doc = JSON.parse(readFileSync(join(full, "document.json"), "utf8"));
		const screen = doc.tracks.find((t: Node) => t.id === "trk_screen");
		expect(screen.segments).toHaveLength(2);
		expect(doc.tracks).toHaveLength(5); // no extra "3D" track
		const planner = new Planner(doc);
		for (const s of screen.segments) {
			const k = Math.floor(
				((s.at_us + s.duration_us / 2) * planner.fps.num) /
					(planner.fps.den * 1e6),
			);
			const op = planner
				.frame(k)
				.ops.find((o) => o.kind === "video" && o.segment_id === s.id);
			expect(op?.kind === "video" && op.dst).toEqual({
				x: 0,
				y: 0,
				w: 1080,
				h: 1920,
			});
		}
	}, 60_000);
});
