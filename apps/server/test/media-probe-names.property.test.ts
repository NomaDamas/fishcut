import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CommandRunner, createDefaultCommands } from "@fishcut/core/commands";
import { createDefaultKinds } from "@fishcut/core/kinds";
import { fillFromFileJob, type Job } from "../src/jobs.ts";
import { Project } from "../src/project.ts";

// 9e796c6b5 (#1164): filling an unnamed placeholder shows the input file's basename; an explicit label survives.
test("probing a file preserves the user's label or derives one from the filename at any folder depth", () => {
	const root = mkdtempSync(join(tmpdir(), "fishcut-probe-name-"));
	try {
		let id = 0;
		for (const kind of ["video", "image", "audio"] as const) {
			for (const depth of [0, 1, 3]) {
				for (const label of [undefined, "내 소재"]) {
					const dir = join(root, String(id++));
					const project = Project.open(
						dir,
						new CommandRunner(createDefaultKinds(), createDefaultCommands()),
						{ create: true, name: "probe", managed: true },
					);
					try {
						const parents = Array<string>(depth).fill("data");
						mkdirSync(join(dir, ...parents), { recursive: true });
						const name = `점검 ${id}.${{ video: "mp4", image: "png", audio: "wav" }[kind]}`;
						const path = [...parents, name].join("/");
						writeFileSync(join(dir, path), "fixture");
						const r = project.apply({
							commands: [
								{
									type: "asset.add",
									params: {
										id: "input",
										kind: "placeholder",
										...(label ? { name: label } : {}),
										props: { for_kind: kind },
										provenance: {
											provider: "import",
											recipe_hash: "b".repeat(64),
										},
									},
								},
							],
							actor: "human",
							label: "fixture",
						});
						expect(r.ok, r.ok ? "" : JSON.stringify(r.errors)).toBe(true);
						const prepared = fillFromFileJob.prepare(
							project,
							{ placeholder_id: "input", path },
							{ local: true },
						);
						prepared.finish(
							project,
							{
								sha256: "a".repeat(64),
								bytes: 7,
								cached: false,
								metadata: {
									duration_us: 1_000_000,
									width: 100,
									height: 100,
									has_audio: true,
									has_alpha: false,
								},
							},
							{ id: "job-test" } as Job,
						);
						const asset = project.doc.assets.find(
							(a) => a.source?.path === path,
						);
						expect(asset).toMatchObject({ kind, name: label ?? name });
					} finally {
						project.close();
					}
				}
			}
		}
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});
