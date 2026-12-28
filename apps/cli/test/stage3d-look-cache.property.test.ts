import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { VideoDocument } from "@fishcut/core/document";
import { cleanup, cli, REPO, startDaemon, tempDir } from "./helpers.ts";

// 7944ffa67 (#837): requesting the current look draws it fresh, while selecting a previously drawn
// alternative can reuse its clip. Naming the kit's implicit default still requests the current look.
test("regenerating a 3D cut calls the provider according to the looks already drawn", async () => {
	const root = tempDir("fc-look-cache.");
	const project = join(root, "short");
	const trace = join(root, "draws");
	const daemon = await startDaemon(root, {
		FISHCUT_PROVIDER_MODULES: join(
			REPO,
			"packages/core/providers/test/fake-stage3d.ts",
		),
		FISHCUT_FAKE_STAGE3D_TRACE: trace,
	}).catch((error) => {
		cleanup(root);
		throw error;
	});
	try {
		const run = async (args: string[]) => {
			const r = await cli(daemon.dataDir, [
				"--project",
				project,
				...args,
				"--json",
			]);
			expect(r.code, r.stderr || r.stdout).toBe(0);
			return r.json;
		};
		const clip = () => {
			const doc: VideoDocument = JSON.parse(
				readFileSync(join(project, "document.json"), "utf8"),
			);
			const [segment] = doc.tracks.flatMap((t) => t.segments);
			const asset = doc.assets.find((a) => a.id === segment?.asset_id);
			if (
				!segment ||
				asset?.kind !== "video" ||
				asset.source?.root !== "project"
			) {
				throw new Error("expected a rendered 3D cut in the project");
			}
			const bytes = readFileSync(join(project, asset.source.path));
			return {
				segment,
				asset,
				hash: createHash("sha256").update(bytes).digest("hex"),
			};
		};
		const draws = () =>
			readFileSync(trace, "utf8")
				.trimEnd()
				.split("\n")
				.map((line) => JSON.parse(line));
		const cut = {
			id: "c1",
			frames: 3,
			prop: "mug",
			motion: "present",
			stage: "void",
		};
		await run(["create", project]);
		writeFileSync(
			join(project, "cuts.json"),
			JSON.stringify({ w: 64, h: 96, fps: 30, cuts: [cut] }),
		);
		const { job } = await run([
			"job",
			"visual3d.render",
			"--params",
			JSON.stringify({ cuts: "cuts.json", model: "fake-stage3d-model" }),
			"--wait",
		]);
		expect(job.status).toBe("done");
		const initial = clip();
		const id = initial.segment.id;
		let current = "block";
		let assetId = initial.asset.id;
		const hashes = new Map([[current, initial.hash]]);
		const expectedDraws = [{ id: cut.id, look: current }];
		expect(draws()).toEqual(expectedDraws);
		const remake = async (look: string) => {
			await run([
				"apply",
				JSON.stringify({
					type: "stage3d.set_cut",
					params: { segment_id: id, set: { look } },
				}),
				"--actor",
				"human",
			]);
			expect(clip().asset.id).toBe(assetId);
			expect(draws()).toEqual(expectedDraws);
			const { job } = await run([
				"job",
				"visual3d.regenerate_cut",
				"--params",
				JSON.stringify({ segment_id: id }),
				"--wait",
			]);
			expect(job.status).toBe("done");
			const made = clip();
			expect(made.segment.id).toBe(id);
			expect(made.segment.stage3d_cut?.look).toBe(look);
			expect(made.asset.provenance?.params?.cut).toMatchObject({
				id: cut.id,
				look,
			});
			const priorHash = hashes.get(look);
			if (look === current || priorHash === undefined)
				expectedDraws.push({ id: cut.id, look });
			else expect(made.hash).toBe(priorHash);
			expect(draws()).toEqual(expectedDraws);
			hashes.set(look, made.hash);
			current = look;
			assetId = made.asset.id;
		};
		const looks = ["block", "neon", "paper"];
		for (const from of looks) {
			for (const to of looks) {
				if (current !== from) await remake(from);
				await remake(to);
			}
		}
	} finally {
		await daemon.stop().finally(() => cleanup(root));
	}
}, 60_000);
