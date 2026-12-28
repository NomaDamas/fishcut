// Job process lifecycle: the worker leads its own process group and a cancel signals that group. A job reads
// `canceled` (or finishes) only when every process of that group is gone, even one that outlives the worker.
import { afterEach, describe, expect, test } from "bun:test";
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { CommandRunner, createDefaultCommands } from "@fishcut/core/commands";
import { createDefaultKinds } from "@fishcut/core/kinds";
import { JobQueue, type JobType } from "../src/jobs.ts";
import type { Project } from "../src/project.ts";
import { ProjectRegistry } from "../src/projects.ts";

const LINGERING = join(import.meta.dir, "fixtures", "lingering-worker.ts");

/**
 * Whether the process still runs. `kill(pid, 0)` also answers for one that has ended and waits to be reaped, which the
 * daemon rightly counts as gone (`groupPids` in packages/core/providers/local.ts), so its state is asked too.
 */
const alive = (pid: number) => {
	try {
		process.kill(pid, 0);
	} catch {
		return false;
	}
	const ps = Bun.spawnSync(["ps", "-o", "stat=", "-p", String(pid)]);
	const state = ps.stdout.toString().trim();
	return state !== "" && !state.startsWith("Z");
};

const dirs: string[] = [];
afterEach(() => {
	delete process.env.FISHCUT_WORKER_DELAY_MS;
	for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const slowType: JobType = {
	type: "media.probe",
	description: "test",
	prepare: () => ({ worker: { file: "/nonexistent" }, finish: () => null }),
};

test("media.probe cannot finish in a different open project with the same document ID", async () => {
	const root = mkdtempSync(join("/tmp", "fc-jobs."));
	dirs.push(root);
	const registry = new ProjectRegistry(
		new CommandRunner(createDefaultKinds(), createDefaultCommands()),
	);
	const original = registry.open(join(root, "original"), {
		create: true,
	}).project;
	const inserted = original.apply({
		commands: {
			type: "segment.insert",
			params: {
				id: "seg_a",
				at_us: 0,
				duration_us: 1_000_000,
				asset: {
					id: "asset_a",
					kind: "placeholder",
					props: { for_kind: "video", label: "importing" },
					provenance: { provider: "import", recipe_hash: "a".repeat(64) },
				},
			},
		},
		actor: "human",
		label: "insert",
	});
	expect(inserted.ok).toBe(true);
	copyFileSync(
		join(import.meta.dir, "../../../scripts/proof/fixtures/sample.mkv"),
		join(original.dir, "media.mkv"),
	);
	const copyDir = join(root, "copy");
	mkdirSync(copyDir);
	copyFileSync(original.documentPath, join(copyDir, "document.json"));
	const queue = new JobQueue(root, () => {});
	try {
		const job = queue.submit(
			original,
			"media.probe",
			{ placeholder_id: "asset_a", path: "media.mkv" },
			(id) => registry.get(id),
		);
		await Promise.resolve();
		expect(queue.workerPid(job.id)).toBeDefined();
		registry.close(original.id);
		const copy = registry.open(copyDir).project;
		expect(copy.id).toBe(original.id);
		expect(queue.list(copy)).toEqual([]);
		const done = await queue.wait(job.id, 10000);
		expect(done.status).toBe("failed");
		expect(done.error).toContain("project was closed");
		expect(copy.doc.assets[0]?.kind).toBe("placeholder");
		expect(readFileSync(copy.documentPath, "utf8")).toBe(
			readFileSync(original.documentPath, "utf8"),
		);
	} finally {
		queue.stop();
		registry.closeAll();
	}
}, 15000);

test("queued project work never starts after replacement; independent work still gets the next slot", async () => {
	const dir = mkdtempSync(join("/tmp", "fc-jobs."));
	dirs.push(dir);
	const started = join(dir, "started");
	const original = { id: "p", dir } as Project;
	const replacement = { id: original.id, dir } as Project;
	let current = original;
	const worker = {
		started_file: started,
		exit_after_result: true,
		result: "ready",
	};
	const types: JobType[] = [
		{
			type: "hold",
			description: "",
			prepare: () => ({
				worker: { ...worker, exit_after_result: false },
				finish: () => null,
			}),
		},
		{
			type: "project",
			description: "",
			prepare: () => ({ worker, finish: () => null }),
		},
		{
			type: "independent",
			description: "",
			prepare: () => ({
				worker,
				requiresOpenProject: false,
				finish: (_p, result) => result,
			}),
		},
	];
	const queue = new JobQueue(
		dir,
		(job) => {
			if (
				job.type === "hold" &&
				job.status === "running" &&
				job.message === "result awaiting exit"
			) {
				current = replacement;
				queue.cancel(job.id);
			}
		},
		1,
		types,
		join(import.meta.dir, "fixtures/late-result-worker.ts"),
	);
	try {
		const submit = (type: string) =>
			queue.submit(original, type, {}, () => current);
		const hold = submit("hold");
		const bound = submit("project");
		const earlyCancel = submit("independent");
		queue.cancel(earlyCancel.id);
		const independent = submit("independent");
		expect((await queue.wait(hold.id)).status).toBe("canceled");
		expect((await queue.wait(bound.id)).status).toBe("failed");
		expect((await queue.wait(earlyCancel.id)).status).toBe("canceled");
		expect((await queue.wait(independent.id)).result).toBe("ready");
		expect(readFileSync(started, "utf8").trim().split("\n")).toEqual([
			"hold",
			"independent",
		]);
	} finally {
		queue.stop();
	}
});

describe("job cancel", () => {
	test("the worker leads its own process group and a cancel stops it as `canceled`", async () => {
		process.env.FISHCUT_WORKER_DELAY_MS = "30000";
		const dir = mkdtempSync(join("/tmp", "fc-jobs."));
		dirs.push(dir);
		const queue = new JobQueue(dir, () => {}, 2, [slowType]);
		const project = { id: "p1" } as unknown as Project;
		const job = queue.submit(project, "media.probe", {}, () => project);
		for (let i = 0; i < 100 && queue.workerPid(job.id) === undefined; i++)
			await Bun.sleep(20);
		const pid = queue.workerPid(job.id) as number;
		const pgid = Number(
			Bun.spawnSync(["ps", "-o", "pgid=", "-p", String(pid)])
				.stdout.toString()
				.trim(),
		);
		expect(pgid).toBe(pid);
		const started = Date.now();
		queue.cancel(job.id);
		const done = await queue.wait(job.id, 10_000);
		expect(done.status).toBe("canceled");
		expect(Date.now() - started).toBeLessThan(8000);
		expect(() => process.kill(-pid, 0)).toThrow();
	}, 20_000);

	for (const cancelBeforeApply of [true, false]) {
		test(`draft finish applies a result only when cancellation comes after its turn (cancel before: ${cancelBeforeApply})`, async () => {
			const dir = mkdtempSync(join("/tmp", "fc-jobs."));
			dirs.push(dir);
			let enter!: () => void;
			let release!: () => void;
			const entered = new Promise<void>((resolve) => {
				enter = resolve;
			});
			const held = new Promise<void>((resolve) => {
				release = resolve;
			});
			const project = {
				id: "draft",
				isDraft: true,
				async draftTurn(_lookup: boolean, finish: () => Promise<void>) {
					enter();
					await held;
					return finish();
				},
			} as unknown as Project;
			const actions: string[] = [];
			const type: JobType = {
				type: "test.draft",
				description: "test",
				prepare: () => ({
					worker: { result: "ready", exit_after_result: true },
					endsByApply: true,
					finish: () => {
						actions.push("apply");
						return "ready";
					},
					discard: () => {
						actions.push("discard");
					},
				}),
			};
			const states: string[] = [];
			const queue = new JobQueue(
				dir,
				(job) => states.push(job.status),
				1,
				[type],
				join(import.meta.dir, "fixtures/late-result-worker.ts"),
			);
			const job = queue.submit(project, type.type, {}, () => project);
			await entered;
			expect(queue.workerPid(job.id)).toBeUndefined();
			if (cancelBeforeApply) queue.cancel(job.id);
			release();
			const done = await queue.wait(job.id);
			const expected = cancelBeforeApply ? "canceled" : "done";
			expect(queue.cancel(job.id).status).toBe(expected);
			expect(done.result).toBe(cancelBeforeApply ? null : "ready");
			expect(states.filter((state) => state === expected)).toHaveLength(1);
			expect(actions).toEqual([cancelBeforeApply ? "discard" : "apply"]);
		});
	}

	test("a reopened draft cannot receive a result whose worker already finished while waiting for its draft turn", async () => {
		const dir = mkdtempSync(join("/tmp", "fc-jobs."));
		dirs.push(dir);
		let applyCount = 0;
		const type: JobType = {
			type: "test.draft",
			description: "test",
			prepare: () => ({
				worker: { result: "ready", exit_after_result: true },
				endsByApply: true,
				finish: () => ++applyCount,
			}),
		};
		const reopened = { id: "draft", dir } as Project;
		const project = {
			id: reopened.id,
			dir,
			isDraft: true,
			async draftTurn(_lookup: boolean, finish: () => Promise<void>) {
				current = reopened;
				return finish();
			},
		} as unknown as Project;
		let current = project;
		const queue = new JobQueue(
			dir,
			() => {},
			1,
			[type],
			join(import.meta.dir, "fixtures/late-result-worker.ts"),
		);
		const job = queue.submit(project, type.type, {}, () => current);
		const done = await queue.wait(job.id);
		expect(done.status).toBe("failed");
		expect(done.error).toContain("project was closed");
		expect(applyCount).toBe(0);
		expect(queue.list(reopened)).toEqual([done]);
	});

	test.each(["publish.upload", "publish.metrics", "test.ordinary"])(
		"%s cancellation waits for the worker group and preserves in-progress publishing writes",
		async (type) => {
			const dir = mkdtempSync(join("/tmp", "fc-pending-write."));
			dirs.push(dir);
			const definition: JobType = {
				type,
				description: "test",
				prepare: () => ({ worker: {}, finish: () => null }),
			};
			const queue = new JobQueue(
				dir,
				() => {},
				1,
				[definition],
				join(import.meta.dir, "fixtures/pending-write-worker.ts"),
			);
			const project = { id: "p1" } as Project;
			const job = queue.submit(project, type, {}, () => project);
			const marker = (name: string) => join(dir, name);
			const waitFor = async (name: string) => {
				for (let i = 0; i < 500 && !existsSync(marker(name)); i++)
					await Bun.sleep(10);
				expect(existsSync(marker(name))).toBe(true);
			};
			try {
				await waitFor("ready");
				const child = Number(readFileSync(marker("ready"), "utf8"));
				const pid = queue.workerPid(job.id);
				expect(pid).toBeDefined();
				queue.cancel(job.id);
				await waitFor("cancel-received");
				writeFileSync(marker("release"), "");
				expect((await queue.wait(job.id)).status).toBe("canceled");
				expect(existsSync(marker("completed"))).toBe(type !== "test.ordinary");
				expect(alive(child)).toBe(false);
				expect(() => process.kill(-(pid as number), 0)).toThrow();
			} finally {
				writeFileSync(marker("release"), "");
				queue.cancel(job.id);
				await queue.wait(job.id);
			}
		},
		15_000,
	);

	// 42b20105a (#818), 2059aa0d8 (#947): the cancel result is only visible after the last member of the synthetic worker group exits.
	test.each([0.05, 0.3, 1.5])(
		"a child taking %i seconds to stop is gone before the job reads canceled",
		async (delay) => {
			const dir = mkdtempSync(join("/tmp", "fc-jobs."));
			dirs.push(dir);
			const pidFile = join(dir, "child.pid");
			const lingering: JobType = {
				type: "test.lingering",
				description: "test",
				prepare: () => ({
					worker: { pid_file: pidFile, linger_s: delay },
					finish: () => null,
				}),
			};
			const queue = new JobQueue(dir, () => {}, 2, [lingering], LINGERING);
			const project = { id: "p1" } as unknown as Project;
			const job = queue.submit(project, "test.lingering", {}, () => project);
			for (let i = 0; i < 250 && !existsSync(pidFile); i++) await Bun.sleep(20);
			const child = Number(readFileSync(pidFile, "utf8"));
			expect(alive(child)).toBe(true);
			const workerPid = queue.workerPid(job.id) as number;
			queue.cancel(job.id);
			const done = await queue.wait(job.id, 15_000);
			expect(done.status).toBe("canceled");
			// no sleep: the moment the job reads canceled, nothing of its group is left
			expect(alive(child)).toBe(false);
			expect(() => process.kill(-workerPid, 0)).toThrow();
			expect(done.notes.some((n) => n.includes(String(child)))).toBe(true);
		},
		30_000,
	);
});
