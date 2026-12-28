// #2222: a failed job's record says why in parts (`failure`), next to the `error` string that was always there.
import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Json } from "@fishcut/core/kernel";
import { apiError } from "../src/errors.ts";
import { type Job, JobQueue, type JobType } from "../src/jobs.ts";
import type { Project } from "../src/project.ts";

const dir = mkdtempSync(join(tmpdir(), "fishcut-job-failure-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const SECRET = ["s3cr3tVALUE", "0123456789"].join("");

async function run(
	params: { [key: string]: Json },
	worker = "failing-worker.ts",
	finish: () => Json = () => null,
): Promise<Job> {
	const type: JobType = {
		type: "test.fail",
		description: "test",
		prepare: () => ({ worker: params, finish }),
	};
	const queue = new JobQueue(
		dir,
		() => {},
		1,
		[type],
		join(import.meta.dir, "fixtures", worker),
	);
	const project = { id: "p", dir } as Project;
	const job = queue.submit(project, type.type, {}, () => project);
	return queue.wait(job.id);
}

test("a provider's code, retryable and retry-after reach the record; the `error` string is as before", async () => {
	const job = await run({ how: "provider" });
	expect(job.status).toBe("failed");
	expect(job.error).toBe("rate_limited: wait a minute");
	expect(job.failure).toMatchObject({
		code: "rate_limited",
		message: "wait a minute",
		retryable: true,
		details: { retry_after: "60" },
	});
});

test("a worker that sends only a message still gives a failure", async () => {
	const job = await run({ how: "message-only" });
	expect(job.error).toBe("an older worker says only this");
	expect(job.failure).toMatchObject({
		code: "job_failed",
		message: "an older worker says only this",
		retryable: false,
	});
});

test("the daemon redacts what a worker sends, in every field and in the notes", async () => {
	for (const how of ["untrusted", "silent", "killed"]) {
		const job = await run({ how, secret: SECRET });
		expect(job.status).toBe("failed");
		expect(JSON.stringify(job), how).not.toContain(SECRET);
	}
});

test("a worker that ends without a result gives its exit code or signal", async () => {
	const silent = await run({ how: "silent", secret: SECRET });
	expect(silent.failure).toMatchObject({
		code: "worker_exited",
		details: { exit_code: 7 },
	});
	const killed = await run({ how: "killed", secret: SECRET });
	expect(killed.failure).toMatchObject({
		code: "worker_exited",
		details: { signal: "SIGKILL" },
	});
	expect(killed.failure?.message).toContain("not known");
});

test("an ApiError while the result is applied keeps its code; a done job has no failure", async () => {
	const ok = { result: "ready", exit_after_result: true };
	const refused = await run(ok, "late-result-worker.ts", () => {
		throw apiError(409, "draft_changed", "the draft changed", {
			retryable: true,
		});
	});
	expect(refused.error).toBe("the draft changed");
	expect(refused.failure).toMatchObject({
		code: "draft_changed",
		retryable: true,
	});
	const done = await run(ok, "late-result-worker.ts");
	expect(done.status).toBe("done");
	expect(done.failure).toBeNull();
});
