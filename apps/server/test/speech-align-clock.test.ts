// Run the real speech.align completion on a real project; the transcript is synthetic to make its µs exact.
import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CommandRunner, createDefaultCommands } from "@fishcut/core/commands";
import { createDefaultKinds } from "@fishcut/core/kinds";
import { createDefaultProviders } from "@fishcut/core/providers";
import type { Job } from "../src/jobs.ts";
import { ProjectRegistry } from "../src/projects.ts";
import { speechAlignJob } from "../src/speech/speech-jobs.ts";

const root = mkdtempSync(join(tmpdir(), "fc-align-clock-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
test("speech.align uses the current split's original speed curve and clips word times to the playing interval", () => {
	const registry = new ProjectRegistry(
		new CommandRunner(createDefaultKinds(), createDefaultCommands()),
	);
	const { project } = registry.open(join(root, "p"), {
		create: true,
		name: "alignment",
	});
	writeFileSync(join(project.dir, "synthetic.wav"), "local fixture");
	const edits = project.apply({
		actor: "human",
		label: "split narration",
		commands: [
			{
				type: "script.set",
				params: { lines: [{ id: "line", text: "before word last" }] },
			},
			{
				type: "segment.insert",
				params: {
					id: "narrator",
					to: "audio",
					at_us: 0,
					duration_us: 1000000,
					asset: {
						id: "sound",
						kind: "audio",
						source: {
							root: "project",
							path: "synthetic.wav",
							sha256: "a".repeat(64),
						},
						props: { duration_us: 1000000 },
					},
				},
			},
			{
				type: "segment.set_speed_curve",
				params: {
					segment_id: "narrator",
					points: [
						{ x: 0, speed: 0.5 },
						{ x: 1, speed: 1.5 },
					],
				},
			},
			{
				type: "segment.split",
				params: { segment_id: "narrator", at_us: 500000, new_id: "right" },
			},
		],
	});
	if (!edits.ok) throw Error(JSON.stringify(edits.errors));
	const right = project.doc.tracks
		.flatMap((t) => t.segments)
		.find((s) => s.id === "right");
	expect(right?.source).toEqual({ in_us: 375000, out_us: 1000000 });
	expect(right?.source_clock).toBeDefined();
	const prepared = speechAlignJob(createDefaultProviders()).prepare(
		project,
		{ segment_id: "right", language: "en" },
		{ local: true },
	);
	const words = project.doc.script.lines[0]?.words;
	if (words?.length !== 3) throw Error("missing test words");
	const raw = {
		matched_ratio: 1,
		flags: [],
		words: [
			{
				word_id: words[0]?.id as string,
				start_us: 0,
				end_us: 300000,
				matched: true,
			},
			{
				word_id: words[1]?.id as string,
				start_us: 300000,
				end_us: 656250,
				matched: true,
			},
			{
				word_id: words[2]?.id as string,
				start_us: 656250,
				end_us: 1000001,
				matched: true,
			},
		],
	};
	prepared.finish(project, raw, {} as Job);
	expect(
		project.doc.script.lines[0]?.words.map((w) => [w.start_us, w.end_us]),
	).toEqual([
		[undefined, undefined],
		[500000, 750000],
		[750000, 1000000],
	]);
});
