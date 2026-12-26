import { afterAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeReferenceFixture } from "../../../packages/core/providers/test/reference-fixture.ts";
import {
	cleanup,
	cli,
	REPO,
	type RunningDaemon,
	startDaemon,
	tempDir,
} from "./helpers.ts";

const root = tempDir("fc-reviews.");
const project = join(realpathSync(root), "project");
let daemon: RunningDaemon;

afterAll(async () => {
	await daemon?.stop();
	cleanup(root);
});

const read = (file: string) => JSON.parse(readFileSync(file, "utf8"));

async function run(args: string[]) {
	const result = await cli(daemon.dataDir, [
		"--project",
		project,
		...args,
		"--json",
	]);
	expect(result.code, result.stderr || result.stdout).toBe(0);
	return result.json;
}

test("preparing and applying one reference's review leaves the other review intact", async () => {
	daemon = await startDaemon(root, {
		REA_VIDEO_HOME: join(root, "rea-home"),
		FISHCUT_REA_VIDEO_BIN: join(
			REPO,
			"packages/core/providers/test/fake-rea-video.sh",
		),
		FISHCUT_KEY_STORE: "memory",
		FISHCUT_API_FAKE_ONLY: "1",
	});
	await run(["create", project, "--name", "Reference reviews"]);
	const references: { id: string; dir: string; extension: string }[] = [];
	for (const extension of ["mp4", "webm"]) {
		const file = join(root, `example.${extension}`);
		await makeReferenceFixture(file);
		const { reference_id: id } = await run(["reference", "add", file]);
		await run([
			"reference",
			"analyze",
			id,
			"--params",
			JSON.stringify({ model: "rea-video-analysis" }),
			"--wait",
		]);
		const dir = join(project, "analysis", "references", id, "rea-video");
		const hash = createHash("sha256").update(readFileSync(file)).digest("hex");
		expect(read(join(dir, "fishcut-run.json")).source_sha256).toBe(hash);
		references.push({ id, dir, extension });
	}
	expect(new Set(references.map((ref) => ref.id)).size).toBe(references.length);
	const document = read(join(project, "document.json"));
	const answers = [];
	for (const { id, dir, extension } of references) {
		const { job } = await run(["reference", "review-prepare", id, "--wait"]);
		const tasksFile = join(dir, "review_tasks.json");
		const answersFile = join(dir, "review_answers.json");
		expect(job.result).toMatchObject({
			reference_id: id,
			artifact_dir: dir,
			tasks_file: tasksFile,
			answers_file: answersFile,
		});
		const tasks: { id: string; priority: string }[] = read(tasksFile).shots;
		const answer: {
			shots: {
				id: string;
				label_probs: Record<string, number>;
				description?: string;
			}[];
		} = read(answersFile);
		expect(answer.shots.map((shot) => shot.id)).toEqual(
			tasks.map((task) => task.id),
		);
		expect(tasks.length).toBeGreaterThan(0);
		expect(job.result.shots).toBe(tasks.length);
		expect(job.result.high_priority).toBe(
			tasks.filter((shot) => shot.priority === "high").length,
		);
		for (const shot of answer.shots) {
			shot.label_probs = { code_render: 1 };
			shot.description = `${extension} ${shot.id}`;
		}
		writeFileSync(answersFile, JSON.stringify(answer));
		answers.push(answer);
	}

	const breakdowns = new Map(
		references.map((ref) => [ref.id, read(join(ref.dir, "breakdown.json"))]),
	);
	const orders = references.flatMap((first) =>
		references.map((second) => [first, second]),
	);
	let revision = 0;
	for (const order of orders) {
		for (const { id, dir, extension } of order) {
			const reviewer = `${extension} reviewer ${++revision}`;
			const { job } = await run([
				"reference",
				"review-apply",
				id,
				"--params",
				JSON.stringify({ reviewer }),
				"--wait",
			]);
			const applied = read(join(dir, "breakdown.json"));
			expect(applied.summary.reviewed_by).toBe(reviewer);
			expect(job.result).toMatchObject({
				reference_id: id,
				artifact_dir: dir,
				reviewer,
				summary: applied.summary,
			});
			breakdowns.set(id, applied);
			for (const [i, ref] of references.entries()) {
				expect(read(join(ref.dir, "breakdown.json"))).toEqual(
					breakdowns.get(ref.id),
				);
				expect(read(join(ref.dir, "review_answers.json"))).toEqual(answers[i]);
			}
		}
	}
	expect(read(join(project, "document.json"))).toEqual(document);
}, 60_000);
