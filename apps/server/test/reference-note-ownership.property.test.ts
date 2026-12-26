import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CommandRunner, createDefaultCommands } from "@fishcut/core/commands";
import { NOTE_ACTORS, referenceNotes } from "@fishcut/core/document";
import { createDefaultKinds } from "@fishcut/core/kinds";
import type { ProviderSet } from "@fishcut/core/providers";
import { bundleToReplace } from "../src/analysis-bundle.ts";
import type { Job } from "../src/jobs.ts";
import { Project } from "../src/project.ts";
import {
	referenceAnalyzeJob,
	referenceSeparateJob,
} from "../src/reference-jobs.ts";

const providers = {
	catalog: { pick: () => ({ id: "rea-video", served_by: "rea-video" }) },
	registry: { require: () => {}, get: () => ({ implements: () => true }) },
} as unknown as ProviderSet;

// c18db6fa1, 756eeafd2 (#904, #1423): reanalysis used to drop unrelated system notes; typed sound events supersede old sound candidates only when the analysis supplies them.
test("analysis and separation replace only their own notes on the chosen reference", () => {
	for (const jobKind of ["analysis", "separation"]) {
		for (const typed of [0, 1, 3]) {
			const dir = mkdtempSync(join(tmpdir(), "fishcut-reference-notes-"));
			const project = Project.open(
				dir,
				new CommandRunner(createDefaultKinds(), createDefaultCommands()),
				{ create: true, name: "Reference notes" },
			);
			try {
				writeFileSync(join(dir, "source.mp4"), "synthetic worker input");
				for (const ref of ["chosen", "untouched"]) {
					const add = project.apply({
						actor: "human",
						label: "Seed reference",
						commands: [
							{
								type: "asset.add",
								params: {
									id: ref,
									kind: "reference",
									source: {
										root: "project",
										path: "source.mp4",
										sha256: "a".repeat(64),
									},
									props: { duration_us: 5_000_000, width: 32, height: 32 },
								},
							},
						],
					});
					if (!add.ok) throw new Error(JSON.stringify(add.errors));
					for (const actor of NOTE_ACTORS) {
						const addNotes = project.apply({
							actor,
							label: "Seed notes",
							commands: ["편집점", "전사", "효과음 후보", "other"].map(
								(prefix, i) => ({
									type: "note.add",
									params: {
										id: `${ref}_${actor}_${i}`,
										text: `${prefix}: seed`,
										at_us: 100_000 * i,
										reference_id: ref,
									},
								}),
							),
						});
						if (!addNotes.ok) throw new Error(JSON.stringify(addNotes.errors));
					}
				}
				const before = referenceNotes(project.doc, "chosen");
				const unrelated = referenceNotes(project.doc, "untouched");
				const artifacts = bundleToReplace(dir, "chosen");
				mkdirSync(artifacts, { recursive: true });
				const events = Array.from({ length: typed }, (_, i) => ({
					type: "pop",
					t: i + 1,
					dur: 0.1,
				}));
				writeFileSync(
					join(artifacts, "breakdown.json"),
					JSON.stringify({
						summary: { duration: 5 },
						shots: [],
						audio: { sfx: { events } },
					}),
				);
				const job =
					jobKind === "analysis"
						? referenceAnalyzeJob(providers)
						: referenceSeparateJob(providers);
				const task = job.prepare(
					project,
					{ reference_id: "chosen" },
					{ local: true },
				);
				if (jobKind === "analysis")
					task.finish(
						project,
						{ cuts_us: [500_000], lines: [], transcript_source: null },
						{} as Job,
					);
				else
					task.finish(
						project,
						{
							vocals_path: "media/stems/run/vocals.wav",
							background_path: "media/stems/run/background.wav",
							separated_with: "fake",
							candidates: [{ at_us: 400_000, rise_db: 12 }],
						},
						{} as Job,
					);
				const after = referenceNotes(project.doc, "chosen");
				const survivors = before.filter((note) => {
					if (note.author !== "system") return true;
					if (note.text.startsWith("효과음 후보:"))
						return jobKind === "analysis" && typed === 0;
					if (note.text.startsWith("편집점:") || note.text.startsWith("전사:"))
						return jobKind === "separation";
					return true;
				});
				const originalIds = new Set(before.map((n) => n.id));
				expect(after.filter((n) => originalIds.has(n.id))).toEqual(survivors);
				expect(referenceNotes(project.doc, "untouched")).toEqual(unrelated);
				const newSounds = after
					.filter(
						(n) => !originalIds.has(n.id) && n.text.startsWith("효과음 후보:"),
					)
					.map((n) => n.at_us);
				expect(newSounds).toEqual(
					typed
						? events.map((e) => e.t * 1_000_000)
						: jobKind === "analysis"
							? []
							: [400_000],
				);
			} finally {
				project.close();
				rmSync(dir, { recursive: true, force: true });
			}
		}
	}
});
