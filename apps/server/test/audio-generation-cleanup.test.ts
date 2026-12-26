import { afterEach, expect, test } from "bun:test";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type { Json } from "@fishcut/core/kernel";
import { discardGeneratedAudio } from "../src/audio-generation-jobs.ts";
import { placeImported } from "../src/import-file.ts";
import { JobQueue, type JobType } from "../src/jobs.ts";
import type { Project } from "../src/project.ts";

const dirs: string[] = [];
afterEach(() => {
	for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
async function fixture() {
	const dir = mkdtempSync("/tmp/fc-audio-cleanup-");
	dirs.push(dir);
	mkdirSync(join(dir, "media/imported"), { recursive: true });
	const temp = join(dir, "media/imported/.tmp");
	writeFileSync(temp, "fixture bytes");
	const placed = await placeImported(dir, "generated-job.wav", temp);
	const raw = {
		path: placed.rel,
		created: placed.created,
		guard: placed.hashed.guard,
	} as unknown as Json;
	const project = {
		id: "project",
		dir,
		doc: { assets: [] },
	} as unknown as Project;
	return { dir, placed, raw, project };
}
test("late cancellation discards owned output after result but before finish", async () => {
	const { dir, placed, raw, project } = await fixture();
	let finished = false;
	let discarded = false;
	const type: JobType = {
		type: "test.audio-result",
		description: "test",
		prepare: () => ({
			worker: { result: raw },
			finish: () => {
				finished = true;
				return null;
			},
			discard: (p, r) => {
				discarded = true;
				discardGeneratedAudio(p, r);
			},
		}),
	};
	const queue = new JobQueue(
		join(dir, "data"),
		(job) => {
			if (job.progress === 0.99 && job.status === "running")
				queue.cancel(job.id);
		},
		1,
		[type],
		join(import.meta.dir, "fixtures/late-result-worker.ts"),
	);
	const job = queue.submit(project, type.type, {}, () => project);
	const done = await queue.wait(job.id, 10000);
	expect(done.status).toBe("canceled");
	expect(discarded).toBe(true);
	expect(finished).toBe(false);
	expect(existsSync(placed.file)).toBe(false);
	queue.stop();
}, 15000);

test("discard preserves existing same-content, referenced, and replaced files", async () => {
	const { dir, placed, raw, project } = await fixture();
	const temp = join(dir, "media/imported/.second");
	writeFileSync(temp, "fixture bytes");
	const reused = await placeImported(dir, "generated-job.wav", temp);
	expect(reused.created).toBe(false);
	discardGeneratedAudio(project, {
		path: reused.rel,
		created: reused.created,
		guard: reused.hashed.guard,
	} as unknown as Json);
	expect(existsSync(placed.file)).toBe(true);
	const referenced = {
		...project,
		doc: { assets: [{ source: { root: "project", path: placed.rel } }] },
	} as unknown as Project;
	discardGeneratedAudio(referenced, raw);
	expect(existsSync(placed.file)).toBe(true);
	rmSync(placed.file);
	writeFileSync(placed.file, "replacement owned elsewhere");
	discardGeneratedAudio(project, raw);
	expect(existsSync(placed.file)).toBe(true);
});
