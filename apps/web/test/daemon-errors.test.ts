import { afterEach, describe, expect, test } from "bun:test";
import {
	DaemonError,
	daemon,
	type JobRecord,
	jobStatusText,
	runJob,
	unanswered,
} from "../src/shared/api/daemon.ts";

const realFetch = globalThis.fetch;
const realStartJob = daemon.startJob;
const realJob = daemon.job;

afterEach(() => {
	globalThis.fetch = realFetch;
	daemon.startJob = realStartJob;
	daemon.job = realJob;
});

describe("daemon error boundaries", () => {
	test("shares in-flight provider and model catalog reads, then forgets them", async () => {
		let calls = 0;
		globalThis.fetch = (async (input: RequestInfo | URL) => {
			calls++;
			await new Promise((resolve) => setTimeout(resolve, 5));
			const path = String(input);
			const body = path.includes("/api/providers")
				? { ok: true, providers: [] }
				: { ok: true, models: [] };
			return new Response(JSON.stringify(body), {
				headers: { "content-type": "application/json" },
			});
		}) as unknown as typeof fetch;

		await Promise.all([daemon.providers(), daemon.providers()]);
		expect(calls).toBe(1);
		await daemon.providers();
		expect(calls).toBe(2);

		await Promise.all([daemon.models("alignment"), daemon.models("alignment")]);
		expect(calls).toBe(3);
		await daemon.models("translation");
		expect(calls).toBe(4);
	});

	test("turns a transport failure into a retryable DaemonError", async () => {
		globalThis.fetch = (async () => {
			throw new TypeError("Failed to fetch");
		}) as unknown as typeof fetch;

		await expect(daemon.providers()).rejects.toMatchObject({
			code: "daemon_unavailable",
			retryable: true,
			message:
				"데몬에 연결할 수 없습니다. 데몬을 다시 시작한 뒤 다시 시도하세요.",
		});
	});

	test("preserves structured job errors for the caller", async () => {
		const failed: JobRecord = {
			id: "job-1",
			type: "publish.upload",
			project_id: "project-1",
			status: "failed",
			progress: 1,
			message: null,
			result: null,
			error: {
				code: "token_expired",
				message: "다시 연결해야 합니다",
				retryable: false,
				next_command: "./fishcut publish connect youtube",
				next_argv: ["./fishcut", "publish", "connect", "youtube"],
				details: { platform: "youtube" },
			} as never,
		};
		daemon.startJob = (async () => failed) as typeof daemon.startJob;
		daemon.job = realJob;

		try {
			await runJob("project-1", "publish.upload", {}, () => {});
			expect.unreachable("runJob should reject failed jobs");
		} catch (error) {
			expect(error).toBeInstanceOf(DaemonError);
			expect((error as DaemonError).code).toBe("token_expired");
			expect((error as DaemonError).body.next_command).toBe(
				"./fishcut publish connect youtube",
			);
		}
	});

	test("a failed job without an error body names the status in Korean, not the job type or the raw status", async () => {
		const ended = (status: JobRecord["status"], error: string | null) =>
			({
				id: "job-2",
				type: "speech.align",
				project_id: "project-1",
				status,
				progress: 1,
				message: null,
				result: null,
				error,
			}) as JobRecord;
		const run = async (job: JobRecord) => {
			daemon.startJob = (async () => job) as typeof daemon.startJob;
			return runJob("project-1", "speech.align", {}, () => {}).then(
				() => expect.unreachable("runJob should reject"),
				(e) => e as DaemonError,
			);
		};

		const failed = await run(ended("failed", "disk full"));
		expect(failed).toBeInstanceOf(DaemonError);
		expect(failed.code).toBe("job_failed");
		expect(failed.message).toBe("작업 실패: disk full");

		const bare = await run(ended("failed", null));
		expect(bare.message).toBe("작업 실패");

		// a worker's failure is the string `<code>: <sentence>` (#1743): the code never shows, the table's sentence
		// stands in for a code it knows, the daemon's sentence follows an unknown one
		const known = await run(
			ended("failed", "key_missing: model x needs X_KEY"),
		);
		expect(known.message).toBe(
			"작업 실패: API 키가 없습니다. 설정의 API 키에서 넣으세요.",
		);
		const unknown = await run(
			ended("failed", "bad_result: no image came back"),
		);
		expect(unknown.message).toBe("작업 실패: no image came back");
		expect(unknown.code).toBe("job_failed");

		// the daemon words a cancel in English ("cancelled"): the status word replaces it
		const canceled = await run(ended("canceled", "cancelled"));
		expect(canceled.code).toBe("job_canceled");
		expect(canceled.message).toBe("작업 취소됨");

		for (const e of [failed, bare, canceled])
			expect(e.message).not.toMatch(/speech\.align|failed|canceled|cancelled/);
	});

	test("every job status has a word of its own in Korean", () => {
		const statuses: JobRecord["status"][] = [
			"queued",
			"running",
			"done",
			"failed",
			"canceled",
		];
		const words = statuses.map(jobStatusText);
		expect(new Set(words).size).toBe(statuses.length);
		for (const word of words) expect(word).toMatch(/^[가-힣 ]+$/);
	});

	test("a daemon answer that is not JSON or has no error body reads in Korean", async () => {
		const answer = (status: number, text: string) => {
			globalThis.fetch = (async () =>
				new Response(text, { status })) as unknown as typeof fetch;
		};
		answer(502, "<html>bad gateway</html>");
		await expect(daemon.providers()).rejects.toMatchObject({
			code: "bad_response",
			message: "데몬의 502 응답을 해석하지 못했습니다. 다시 시도하세요.",
		});
		answer(500, JSON.stringify({ ok: false }));
		await expect(daemon.providers()).rejects.toMatchObject({
			code: "bad_response",
			message: "데몬이 500 응답을 보냈습니다. 다시 시도하세요.",
		});
	});

	const failure = async (answer: () => Response) => {
		globalThis.fetch = (async () => answer()) as unknown as typeof fetch;
		return daemon.providers().catch((error: unknown) => error);
	};
	const nothing = () => {
		throw new TypeError("Failed to fetch");
	};
	/** Tailscale Serve while Fishcut is not running. */
	const instead = () => new Response("", { status: 502 });
	const missing = () => new Response("not here", { status: 404 });
	const refusal = (status: number) => () =>
		new Response(
			JSON.stringify({
				ok: false,
				error: { code: "internal", message: "거절", retryable: false },
			}),
			{ status },
		);

	test("nothing back, or an answer in the daemon's place, is no answer; its own refusal is one", async () => {
		expect(unanswered(await failure(nothing))).toBe(true);
		expect(unanswered(await failure(instead))).toBe(true);
		expect(unanswered(await failure(refusal(500)))).toBe(false);
		expect(unanswered(await failure(refusal(403)))).toBe(false);
		expect(unanswered(await failure(missing))).toBe(false);
		expect(unanswered(new Error("a fault of the page's own"))).toBe(false);
	});

	test("on another device the Mac is what is not there: nobody starts the daemon again from it", async () => {
		const words = async (hostname: string, answer: () => Response) => {
			const was = Object.getOwnPropertyDescriptor(globalThis, "location");
			Object.defineProperty(globalThis, "location", {
				value: { hostname },
				configurable: true,
			});
			try {
				return ((await failure(answer)) as Error).message;
			} finally {
				if (was) Object.defineProperty(globalThis, "location", was);
				else Reflect.deleteProperty(globalThis, "location");
			}
		};
		const away = "fishcut.example.ts.net";
		expect(await words(away, nothing)).toBe("Mac에 연결할 수 없습니다.");
		expect(await words(away, instead)).toBe("Mac에 연결할 수 없습니다.");
		// what the daemon did say is said there too
		expect(await words(away, refusal(500))).toBe("거절");
		expect(await words(away, missing)).toContain("404");
		expect(await words("127.0.0.1", nothing)).toContain("데몬을 다시 시작");
		expect(await words("127.0.0.1", instead)).toContain("데몬의 502");
	});
});
