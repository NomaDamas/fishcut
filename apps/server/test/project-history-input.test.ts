import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CommandRunner, createDefaultCommands } from "@fishcut/core/commands";
import { DOCUMENT_VERSION } from "@fishcut/core/document";
import type { Json } from "@fishcut/core/kernel";
import { createDefaultKinds } from "@fishcut/core/kinds";
import { HISTORY_FILE } from "../src/project.ts";
import { ProjectRegistry } from "../src/projects.ts";

test("a non-regular saved history does not block discovery of managed projects", () => {
	const root = mkdtempSync(join(tmpdir(), "fc-project-history-input."));
	const runner = new CommandRunner(
		createDefaultKinds(),
		createDefaultCommands(),
	);
	const registry = new ProjectRegistry(runner, undefined, undefined, root);
	try {
		const { project } = registry.open(join(root, "first"), {
			create: true,
			name: "first",
		});
		const { project: next } = registry.open(join(root, "second"), {
			create: true,
			name: "second",
		});
		registry.closeAll();
		expect(
			Bun.spawnSync(["mkfifo", join(project.dir, HISTORY_FILE)]).exitCode,
		).toBe(0);

		const probe = Bun.spawnSync(
			[
				process.execPath,
				"-e",
				`
					import assert from "node:assert/strict";
					import { CommandRunner, createDefaultCommands } from "./packages/core/commands/index.ts";
					import { createDefaultKinds } from "./packages/core/kinds/index.ts";
					import { ProjectRegistry } from "./apps/server/src/projects.ts";
					const [, root, id, next] = process.argv;
					const runner = new CommandRunner(createDefaultKinds(), createDefaultCommands());
					const registry = new ProjectRegistry(runner, undefined, undefined, root);
					try {
						assert.equal(registry.openAll(root), 2);
						const reopened = registry.get(id);
						assert.equal(reopened.doc.name, "first");
						assert.match(reopened.summary().history_warning, /could not be read/);
						assert.deepEqual(reopened.undo(), []);
						assert.equal(registry.get(next).doc.name, "second");
					} finally {
						registry.closeAll();
					}
				`,
				root,
				project.id,
				next.id,
			],
			{ timeout: 3_000 },
		);
		if (probe.exitCode !== 0)
			throw new Error(`history probe failed: ${probe.stderr.toString()}`);
	} finally {
		registry.closeAll();
		rmSync(root, { recursive: true, force: true });
	}
});

test.each([true, false])(
	"restores a curved clip with a missing backdrop from undo/redo history (tip needs repair: %s)",
	(repairCurrent) => {
		const root = mkdtempSync(join(tmpdir(), "fc-history-backdrop."));
		const dir = join(root, "managed");
		const registry = new ProjectRegistry(
			new CommandRunner(createDefaultKinds(), createDefaultCommands()),
			undefined,
			undefined,
			root,
		);
		try {
			const project = registry.open(dir, {
				create: true,
				name: "legacy",
			}).project;
			const edit = (type: string, params: Record<string, Json>) =>
				expect(
					project.apply({
						commands: { type, params },
						actor: "human",
						label: type,
					}).ok,
				).toBe(true);
			edit("segment.insert", {
				id: "seg_s",
				at_us: 0,
				duration_us: 1_000_000,
				asset: {
					id: "asset_fg",
					kind: "video",
					props: { width: 100, height: 100, duration_us: 1_000_000 },
					source: { root: "project", path: "fg.mp4", sha256: "1".repeat(64) },
				},
			});
			edit("segment.set_speed_curve", {
				segment_id: "seg_s",
				points: [
					{ x: 0, speed: 0.5 },
					{ x: 1, speed: 1.5 },
				],
			});
			edit("segment.set_backdrop", {
				segment_id: "seg_s",
				props: { backdrop: "color" },
			});
			expect(
				project.apply({
					commands: [
						{ type: "document.set_name", params: { name: "current" } },
						{
							type: "segment.set_backdrop",
							params: { segment_id: "seg_s", props: { backdrop: "blur" } },
						},
					],
					actor: "human",
					label: "current version",
				}).ok,
			).toBe(true);
			if (repairCurrent) project.undo();
			registry.closeAll();
			for (const file of [project.documentPath, join(dir, HISTORY_FILE)]) {
				const serialized = JSON.stringify(
					JSON.parse(readFileSync(file, "utf8")),
					(_key, value) => {
						if (value?.backdrop === "color")
							return {
								...value,
								backdrop: "image",
								backdrop_asset: "old-deleted-image",
							};
						return value;
					},
				);
				writeFileSync(file, serialized);
			}
			const loaded = registry.open(dir).project;
			const props = () => loaded.doc.tracks[0]?.segments[0]?.props;
			if (!repairCurrent) loaded.undo();
			expect(loaded.doc.version).toBe(DOCUMENT_VERSION);
			expect(props()?.backdrop).toBe("image");
			expect(props()?.backdrop_asset).toBeUndefined();
			loaded.undo();
			expect(props()?.backdrop).not.toBe("image");
			loaded.redo();
			expect(props()?.backdrop).toBe("image");
			expect(props()?.backdrop_asset).toBeUndefined();
			loaded.redo();
			expect(props()?.backdrop).toBe("blur");
			expect(loaded.doc.tracks[0]?.segments[0]?.source_clock).toBeUndefined();
		} finally {
			registry.closeAll();
			rmSync(root, { recursive: true, force: true });
		}
	},
);

test("opening a project with a frame and no template snapshot changes nothing until its first committed edit", () => {
	const root = mkdtempSync(join(tmpdir(), "fc-history-template."));
	const registry = new ProjectRegistry(
		new CommandRunner(createDefaultKinds(), createDefaultCommands()),
		undefined,
		undefined,
		root,
	);
	try {
		const dir = join(root, "legacy");
		const original = registry.open(dir, {
			create: true,
			name: "legacy",
		}).project;
		const file = original.documentPath;
		registry.closeAll();
		const raw = JSON.stringify({
			...original.doc,
			frame: "letterbox",
			style: "dev-demo",
		});
		writeFileSync(file, raw);
		const loaded = registry.open(dir).project;
		expect(loaded.doc.version).toBe(DOCUMENT_VERSION);
		expect(loaded.doc.template_snapshot).toBeUndefined();
		expect(readFileSync(file, "utf8")).toBe(raw);
		registry.closeAll();
		expect(readFileSync(file, "utf8")).toBe(raw);
		const next = registry.open(dir).project;
		expect(
			next.apply({
				commands: { type: "document.set_name", params: { name: "edited" } },
				actor: "human",
				label: "rename",
			}).ok,
		).toBe(true);
		expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({
			...JSON.parse(raw),
			version: DOCUMENT_VERSION,
			name: "edited",
		});
		registry.closeAll();
		const again = registry.open(dir).project;
		again.undo();
		expect(again.doc.name).toBe("legacy");
		expect(again.doc.template_snapshot).toBeUndefined();
	} finally {
		registry.closeAll();
		rmSync(root, { recursive: true, force: true });
	}
});
