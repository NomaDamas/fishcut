import { expect, test } from "bun:test";
import {
	existsSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { JobQueue, type JobType } from "../src/jobs.ts";
import type { Project } from "../src/project.ts";

async function spawnedChild(pidFile: string) {
	for (let i = 0; i < 250; i++) {
		if (existsSync(pidFile)) {
			const pid = Number(readFileSync(pidFile, "utf8"));
			if (Number.isSafeInteger(pid) && pid > 0) return pid;
		}
		await Bun.sleep(10);
	}
	throw new Error("synthetic job did not start a child");
}

test("an empty worker PID file stays pending until the worker writes its PID", async () => {
	const dir = mkdtempSync(join(tmpdir(), "fishcut-worker-pid-"));
	try {
		const file = join(dir, "child.pid");
		writeFileSync(file, "");
		const pending = spawnedChild(file);
		writeFileSync(file, String(process.pid));
		expect(await pending).toBe(process.pid);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

function running(pid: number) {
	try {
		process.kill(pid, 0);
		const state = Bun.spawnSync(["ps", "-o", "stat=", "-p", String(pid)]);
		return !state.stdout.toString().trim().startsWith("Z");
	} catch {
		return false;
	}
}

// #669, 52b9dd132 and cbbab3554. A queued job may claim its slot only after every member of the old group exits.
test("each canceled worker releases its slot only after its owned processes are gone", async () => {
	const dir = mkdtempSync(join(tmpdir(), "fishcut-job-slots-"));
	try {
		for (const delay of [0.03, 0.12, 0.23]) {
			let oldChild: number | undefined;
			let nextId: string | undefined;
			const transitions = new Map<string, string[]>();
			let oldChildAliveAtNextStart: boolean | undefined;
			const worker = join(import.meta.dir, "fixtures", "lingering-worker.ts");
			const type: JobType = {
				type: "test.queue",
				description: "test",
				prepare: (_project, params) => ({
					worker: params,
					finish: () => {
						throw new Error("a canceled result must not be applied");
					},
				}),
			};
			const queue = new JobQueue(
				dir,
				(job) => {
					const history = transitions.get(job.id) ?? [];
					history.push(job.status);
					transitions.set(job.id, history);
					if (
						job.id === nextId &&
						job.status === "running" &&
						oldChild !== undefined &&
						oldChildAliveAtNextStart === undefined
					) {
						oldChildAliveAtNextStart = running(oldChild);
					}
				},
				1,
				[type],
				worker,
			);
			const project = { id: "p" } as Project;
			const launch = (order: number) => {
				const file = join(dir, `${delay}-${order}.pid`);
				const job = queue.submit(
					project,
					type.type,
					{ pid_file: file, linger_s: delay },
					() => project,
				);
				return { job, file };
			};
			const first = launch(1);
			try {
				oldChild = await spawnedChild(first.file);
				const second = launch(2);
				nextId = second.job.id;
				try {
					expect(second.job.status).toBe("queued");
					queue.cancel(first.job.id);
					expect((await queue.wait(first.job.id, 8000)).status).toBe(
						"canceled",
					);
					await spawnedChild(second.file);
					expect(oldChildAliveAtNextStart, `grace ${delay}s`).toBe(false);
					expect(first.job.result).toBeNull();
					// #79, bce9c9885: repeat cancel after completion never publishes a second terminal event.
					queue.cancel(first.job.id);
					const events = transitions.get(first.job.id);
					expect(events?.at(-1)).toBe("canceled");
					expect(events?.filter((s) => s === "canceled")).toHaveLength(1);
				} finally {
					queue.cancel(second.job.id);
					await queue.wait(second.job.id, 8000);
				}
			} finally {
				queue.cancel(first.job.id);
				await queue.wait(first.job.id, 8000);
				queue.stop();
			}
		}
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}, 45_000);
