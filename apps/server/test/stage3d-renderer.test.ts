import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDefaultProviders } from "@fishcut/core/providers";
import type { Project } from "../src/project.ts";
import { visual3dRegenerateJob } from "../src/stage3d-jobs.ts";

const dir = mkdtempSync(join(tmpdir(), "fishcut-3d-owner-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const regenerate = visual3dRegenerateJob(createDefaultProviders());
function prepare(provider: string, recorded?: string, model?: string) {
	const params = {
		...(recorded ? { model: recorded } : {}),
		stage3d: { w: 216, h: 384, fps: 30 },
		cut: {
			id: "mug",
			frames: 8,
			prop: "mug",
			stage: "void",
			motion: "present",
			look: "block",
			camera: "static",
		},
	};
	// Exercise preparation only. No render or write to an existing project.
	const project = {
		dir,
		doc: {
			tracks: [
				{ id: "v", type: "visual", segments: [{ id: "s", asset_id: "a" }] },
			],
			assets: [
				{
					id: "a",
					kind: "video",
					provenance: { provider, params, recipe_hash: "a".repeat(64) },
				},
			],
		},
		apply: () => ({ ok: true }),
	} as unknown as Project;
	return regenerate.prepare(
		project,
		{ segment_id: "s", ...(model ? { model } : {}) },
		{ local: true },
	).worker;
}

test("a recorded Unity cut keeps Unity until an explicit renderer change", () => {
	for (const provider of ["blender-unity", "3d.blender-unity"]) {
		for (const recorded of [undefined, "blocks-kit"]) {
			expect(prepare(provider, recorded)).toMatchObject({
				provider: "blender-unity",
				model: "blocks-kit",
			});
		}
	}
	expect(prepare("blender-unity", "blocks-kit", "blocks-eevee")).toMatchObject({
		provider: "blender-eevee",
		model: "blocks-eevee",
	});
	expect(prepare("blender-eevee", "blocks-eevee", "blocks-kit")).toMatchObject({
		provider: "blender-unity",
		model: "blocks-kit",
	});
	expect(() =>
		prepare("blender-unity", "blocks-kit", "cozyclay-previz"),
	).toThrow("alpha WebM");
});
