// End to end through the real daemon and CLI with the real HyperFrames provider over a fake binary
// (packages/core/providers/test/fake-hyperframes.ts via FISHCUT_PROVIDER_MODULES): composition.render refuses
// paths outside the project and pages without a root composition, places one placeholder segment as long as the
// root's data-duration, then fills it with the alpha clip; the composition folder stays as it was and undo takes the
// render back. The real binary runs in scripts/proof/heavy/hf-render-smoke.sh.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	symlinkSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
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
let project: string;

beforeAll(async () => {
	root = tempDir("fc-composition.");
	daemon = await startDaemon(root, {
		FISHCUT_PROVIDER_MODULES: FAKE,
		FISHCUT_FAKE_HF_DELAY_MS: "600",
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
const assetOf = (doc: Node, id: string): Node =>
	doc.assets.find((m: Node) => m.id === id);
const run = (args: string[]) =>
	cli(daemon.dataDir, ["--project", project, ...args]);
const job = (params: object) =>
	run([
		"job",
		"composition.render",
		"--params",
		JSON.stringify(params),
		"--json",
	]);

const PAGE = `<!doctype html><html><body>
<div id="root" data-composition-id="main" data-start="0" data-duration="0.2" data-width="64" data-height="96"></div>
</body></html>`;

describe("HyperFrames composition job through the daemon", () => {
	test("refuse bad params, place a placeholder, fill it with the clip, undo", async () => {
		expect(
			(await cli(daemon.dataDir, ["create", project, "--json"])).code,
		).toBe(0);
		mkdirSync(join(project, "hf"));
		writeFileSync(join(project, "hf", "index.html"), PAGE);
		writeFileSync(join(project, "hf", "empty.html"), "<div></div>");
		// a page under a media name: a received bundle can bring one, and the renderer draws any file it is given
		writeFileSync(join(project, "hf", "page.mp4"), PAGE);
		// symbolic links that leave the project: the composition folder, the entry file, the output folder
		const outside = join(root, "outside");
		mkdirSync(join(outside, "hf"), { recursive: true });
		mkdirSync(join(outside, "media"));
		writeFileSync(join(outside, "hf", "index.html"), PAGE);
		symlinkSync(join(outside, "hf"), join(project, "hf-link"));
		symlinkSync(
			join(outside, "hf", "index.html"),
			join(project, "hf", "outside.html"),
		);
		const revision = readDoc();

		const refusals: [object, string, string][] = [
			[{ dir: "../x" }, "bad_params", "portable path"],
			[{ dir: "nope" }, "not_found", "not a folder"],
			[{ dir: "hf", entry: "../document.json" }, "bad_params", "portable path"],
			[{ dir: "hf", entry: "-rf" }, "bad_params", "portable path"],
			[{ dir: "hf", entry: "empty.html" }, "bad_params", "data-composition-id"],
			[{ dir: "hf", entry: "page.mp4" }, "bad_params", "an .html file"],
			[{ dir: "hf", alpha: "yes" }, "bad_params", "alpha"],
			[
				{ dir: "hf", model: "blocks-kit" },
				"unknown_model",
				"visual_composition",
			],
			[{ dir: "hf-link" }, "bad_params", "resolves outside the project"],
			[
				{ dir: "hf", entry: "outside.html" },
				"bad_params",
				"resolves outside the project",
			],
		];
		for (const [params, code, message] of refusals) {
			const refused = await job(params);
			expect(refused.json.error.code).toBe(code);
			expect(refused.json.error.message).toContain(message);
		}
		expect(readDoc()).toEqual(revision);
		expect(existsSync(join(project, "media"))).toBe(false);
		symlinkSync(join(outside, "media"), join(project, "media"));
		const media = await job({ dir: "hf" });
		expect(media.json.error.code).toBe("bad_params");
		expect(media.json.error.message).toContain("output folder");
		unlinkSync(join(project, "media"));
		expect(readdirSync(join(outside, "media"))).toEqual([]);
		expect(readDoc()).toEqual(revision);

		// a file link out of the composition folder passes the daemon (it is not the entry) but the provider refuses
		// to copy it: the job fails before HyperFrames runs, and undo takes the placeholder back
		const leaked = await job({ dir: "hf", model: "fake-hyperframes-model" });
		const failed = await run([
			"job-status",
			leaked.json.job.id,
			"--wait",
			"--json",
		]);
		expect(failed.json.job.status).toBe("failed");
		expect(failed.json.job.error).toContain("outside the composition folder");
		expect((await run(["undo", "--json"])).code).toBe(0);
		expect(segments(readDoc())).toEqual([]);
		unlinkSync(join(project, "hf", "outside.html"));

		const started = await job({
			dir: "hf",
			alpha: true,
			model: "fake-hyperframes-model",
			at_us: 100_000,
		});
		expect(started.code).toBe(0);
		let doc = readDoc();
		const [placed] = segments(doc);
		expect(assetOf(doc, placed.asset_id).kind).toBe("placeholder");
		expect([placed.at_us, placed.duration_us]).toEqual([100_000, 200_000]);

		const done = await run([
			"job-status",
			started.json.job.id,
			"--wait",
			"--json",
		]);
		expect(done.json.job.status).toBe("done");
		expect(done.json.job.result).toMatchObject({
			segment_id: placed.id,
			alpha: true,
			frames: 6,
			browser_gpu: "software",
		});
		doc = readDoc();
		const [seg] = segments(doc);
		expect(seg.id).toBe(placed.id);
		const clip = assetOf(doc, seg.asset_id);
		expect(clip.kind).toBe("video");
		expect(clip.props).toMatchObject({
			duration_us: 200_000,
			width: 64,
			height: 96,
			has_alpha: true,
			has_audio: false,
		});
		expect(clip.source.path).toMatch(
			/^media\/composition\/run_[^/]+\/clip\.webm$/,
		);
		expect(clip.provenance.provider).toBe("fake-hyperframes");
		expect(clip.provenance.params).toMatchObject({
			model: "fake-hyperframes-model",
			composition_dir: "hf",
			entry: "index.html",
			alpha: true,
			composition_id: "main",
			browser_gpu: "software",
		});
		expect(clip.provenance.params.render_recipe).toMatch(/^[0-9a-f]{64}$/);
		expect(clip.provenance.job_id).toMatch(/^job_/);
		const bytes = readFileSync(join(project, clip.source.path));
		expect(createHash("sha256").update(bytes).digest("hex")).toBe(
			clip.source.sha256,
		);
		// HyperFrames rendered a copy: the person's composition folder has no .hyperframes/
		expect(readdirSync(join(project, "hf")).sort()).toEqual([
			"empty.html",
			"index.html",
			"page.mp4",
		]);

		// a rerender takes its entry from the clip's provenance, which is the document's word, and holds it to the same
		const claimed = {
			...clip,
			id: "asset_claimed",
			provenance: {
				...clip.provenance,
				params: { ...clip.provenance.params, entry: "page.mp4" },
			},
		};
		const replaced = await run([
			"apply",
			JSON.stringify([
				{
					type: "asset.replace",
					params: { segment_id: seg.id, asset: claimed },
				},
			]),
			"--json",
		]);
		expect(replaced.code).toBe(0);
		const before = readDoc();
		const again = await run([
			"job",
			"composition.rerender",
			"--params",
			JSON.stringify({ segment_id: seg.id }),
			"--json",
		]);
		expect(again.json.error?.code).toBe("bad_params");
		expect(again.json.error?.message).toContain("an .html file");
		expect(readDoc()).toEqual(before);
		expect((await run(["undo", "--json"])).code).toBe(0);

		expect((await run(["undo", "--json"])).code).toBe(0);
		expect(segments(readDoc())).toEqual([]);

		// the rule is about the file's name, in any case: a page in a folder below is an entry too
		mkdirSync(join(project, "hf", "scenes"));
		writeFileSync(join(project, "hf", "scenes", "Second.HTML"), PAGE);
		const nested = await job({
			dir: "hf",
			entry: "scenes/Second.HTML",
			model: "fake-hyperframes-model",
		});
		expect(nested.json.error).toBeUndefined();
		const drawn = await run([
			"job-status",
			nested.json.job.id,
			"--wait",
			"--json",
		]);
		expect(drawn.json.job.status).toBe("done");
	}, 60_000);
});
