// The one function that turns a thrown value into the screen's error line (#1681): no class name in front, the
// daemon's own sentence kept, a fixed Korean sentence when there is none.
import { afterEach, describe, expect, test } from "bun:test";
import { DaemonError, daemon, runJob } from "../src/shared/api/daemon.ts";
import {
	errorMessage,
	jobErrorMessage,
	plainSentence,
	UNKNOWN_ERROR_MESSAGE,
} from "../src/shared/lib/error-message.ts";
import { ERROR_SENTENCES } from "../src/shared/lib/error-sentences.ts";

const body = (message: string) => ({
	code: "x",
	message,
	retryable: false,
	next_command: null,
	next_argv: null,
});

describe("errorMessage", () => {
	test("a DaemonError shows the daemon's sentence without its class name", () => {
		const error = new DaemonError(
			500,
			body("프로젝트 목록을 읽지 못했습니다."),
		);
		expect(String(error)).toBe("DaemonError: 프로젝트 목록을 읽지 못했습니다.");
		expect(errorMessage(error)).toBe("프로젝트 목록을 읽지 못했습니다.");
	});

	test("any other Error shows its message without the class name", () => {
		expect(errorMessage(new TypeError("Failed to fetch"))).toBe(
			"Failed to fetch",
		);
		expect(errorMessage(new Error("저장하지 못했습니다"))).toBe(
			"저장하지 못했습니다",
		);
	});

	test("a DOMException shows its message, not `NotAllowedError: ...`", () => {
		const error = new DOMException("play() was blocked", "NotAllowedError");
		expect(String(error)).toContain("NotAllowedError");
		expect(errorMessage(error)).toBe("play() was blocked");
	});

	test("an empty or blank message falls back to the fixed sentence", () => {
		expect(errorMessage(new Error(""))).toBe(UNKNOWN_ERROR_MESSAGE);
		expect(errorMessage(new Error("  \n"))).toBe(UNKNOWN_ERROR_MESSAGE);
		expect(errorMessage(new DaemonError(500, body("")))).toBe(
			UNKNOWN_ERROR_MESSAGE,
		);
	});

	test("a daemon answer that is not an error envelope still gives a sentence", () => {
		// `{error:"boom"}`: the body is a string, so message and code are both undefined at run time
		const error = new DaemonError(500, "boom" as never);
		expect(error.message).toBe("");
		expect(errorMessage(error)).toBe(UNKNOWN_ERROR_MESSAGE);
	});

	test("values that are not Errors", () => {
		expect(errorMessage("저장하지 못했습니다")).toBe("저장하지 못했습니다");
		expect(errorMessage("")).toBe(UNKNOWN_ERROR_MESSAGE);
		expect(errorMessage({ message: "from an object" })).toBe("from an object");
		expect(errorMessage({ message: 42 })).toBe(UNKNOWN_ERROR_MESSAGE);
		expect(errorMessage({ code: "x" })).toBe(UNKNOWN_ERROR_MESSAGE);
		expect(errorMessage(undefined)).toBe(UNKNOWN_ERROR_MESSAGE);
		expect(errorMessage(null)).toBe(UNKNOWN_ERROR_MESSAGE);
		expect(errorMessage(404)).toBe(UNKNOWN_ERROR_MESSAGE);
	});

	test("the fixed sentence is Korean and has no class name", () => {
		expect(UNKNOWN_ERROR_MESSAGE).toMatch(/[가-힣]/);
		expect(UNKNOWN_ERROR_MESSAGE).not.toMatch(/Error/);
	});
});

describe("the Korean sentence for a daemon code (#1743)", () => {
	const coded = (code: string, message: string) =>
		new DaemonError(404, { ...body(message), code });

	// V1 #199, c707c40cb: the user-facing explanation is stable across diagnostic stacks and provider wording.
	test("every documented error presents its own sentence regardless of attached diagnostics", () => {
		for (const [code, sentence] of Object.entries(ERROR_SENTENCES)) {
			for (const diagnostic of [
				"unavailable input file",
				"job could not finish",
				"provider stopped",
			]) {
				const failure = coded(code, diagnostic);
				failure.stack = `Error: ${diagnostic}\n    at syntheticJob (worker.ts:1)`;
				expect(errorMessage(failure)).toBe(sentence);
				expect(errorMessage(failure)).not.toContain("syntheticJob");
			}
		}
	});

	test("a code in the table shows its sentence, not the daemon's English one and never the code", () => {
		const error = coded(
			"project_not_found",
			"no document.json in /work/folder-xyz",
		);
		expect(error.code).toBe("project_not_found");
		expect(errorMessage(error)).toBe(ERROR_SENTENCES.project_not_found);
		expect(errorMessage(error)).not.toContain("project_not_found");
		expect(errorMessage(error)).not.toContain("document.json");
	});

	test("a code the table lacks keeps the daemon's sentence, still without the code", () => {
		const error = coded("bad_params", "params.dir is required");
		expect(errorMessage(error)).toBe("params.dir is required");
	});

	test("a `{code, message}` the daemon sent inside an answer reads the same way", () => {
		expect(
			errorMessage({ code: "internal", message: "boom", at: "2026-11-25" }),
		).toBe(ERROR_SENTENCES.internal);
		expect(errorMessage({ code: "network", message: "offline" })).toBe(
			"offline",
		);
	});

	test("a code that is not a string, and a name every object has, are not looked up", () => {
		// a DOMException has a numeric `code`
		expect(errorMessage(new DOMException("blocked", "NotAllowedError"))).toBe(
			"blocked",
		);
		expect(errorMessage({ code: 7, message: "seven" })).toBe("seven");
		expect(errorMessage({ code: "constructor", message: "kept" })).toBe("kept");
	});

	test("a worker's `<code>: <sentence>` string loses its code", () => {
		expect(plainSentence("key_missing: model x needs X_KEY")).toBe(
			ERROR_SENTENCES.key_missing,
		);
		expect(plainSentence("bad_result: no image came back")).toBe(
			"no image came back",
		);
		expect(plainSentence("network: offline")).toBe("offline");
		expect(errorMessage("rate_limited: wait a minute")).toBe("wait a minute");
		expect(errorMessage(new Error("render_failed: x"))).toBe("x");
	});

	test("a sentence that only looks like it has a code is left alone", () => {
		for (const text of [
			"저장하지 못했습니다: 디스크가 가득 찼습니다",
			"ffmpeg exited 1: no space",
			"Failed to fetch: https://x",
			"worker exited (1) without a result: boom",
			"key_missing:no space after the colon",
			"프로젝트 없음",
		])
			expect(plainSentence(text), text).toBe(text);
	});
});

describe("what the screen shows for a failed daemon call", () => {
	const realFetch = globalThis.fetch;
	afterEach(() => {
		globalThis.fetch = realFetch;
	});
	const answer = (status: number, text: string) => {
		globalThis.fetch = (async () =>
			new Response(text, { status })) as unknown as typeof fetch;
	};

	test("an unreachable daemon", async () => {
		globalThis.fetch = (async () => {
			throw new TypeError("Failed to fetch");
		}) as unknown as typeof fetch;
		const error = await daemon.listProjects().catch((e) => e);
		expect(errorMessage(error)).toBe(
			"데몬에 연결할 수 없습니다. 데몬을 다시 시작한 뒤 다시 시도하세요.",
		);
	});

	test("an error answer that is not an envelope (the audit's `{error:'boom'}`) gives the fixed sentence", async () => {
		answer(500, JSON.stringify({ error: "boom", code: "internal" }));
		const error = await daemon.listProjects().catch((e) => e);
		expect(error).toBeInstanceOf(DaemonError);
		expect(errorMessage(error)).toBe(UNKNOWN_ERROR_MESSAGE);
	});

	test("a daemon error envelope with a code the table knows shows the table's sentence", async () => {
		answer(
			404,
			JSON.stringify({
				ok: false,
				error: {
					...body("no document.json in /x"),
					code: "project_not_found",
				},
			}),
		);
		expect(errorMessage(await daemon.listProjects().catch((e) => e))).toBe(
			ERROR_SENTENCES.project_not_found,
		);
	});

	test("a daemon error envelope keeps the daemon's own sentence", async () => {
		answer(
			500,
			JSON.stringify({
				ok: false,
				error: body("프로젝트 목록을 읽지 못했습니다."),
			}),
		);
		expect(errorMessage(await daemon.listProjects().catch((e) => e))).toBe(
			"프로젝트 목록을 읽지 못했습니다.",
		);
	});
});

// #2222: the preview (an error of the page) and the export (a job record) say a frame's failure in the same words.
describe("a frame that was not decoded", () => {
	const failure = {
		code: "frame_not_decoded",
		message: "frame 415 was not decoded: ...",
		retryable: true,
		next_command: null,
		next_argv: null,
		details: {
			step: "decode",
			reason: "decoder_error",
			file: "clip.mov",
			frame_time_us: 13_833_000,
			error: { name: "EncodingError", message: "Decoding error." },
		},
	};
	const sentence =
		"clip.mov 13.83초 프레임을 읽지 못했습니다: 디코더가 오류를 냈습니다 (EncodingError: Decoding error.). 다시 시도하면 될 수 있습니다. 파일이 망가졌으면 다시 해도 실패합니다.";

	test("the job record's parts and a thrown error give one sentence", () => {
		expect(
			jobErrorMessage({ error: "frame 415 was not decoded", failure }),
		).toBe(sentence);
		expect(errorMessage(Object.assign(new Error("x"), failure))).toBe(sentence);
	});

	test("no reason is claimed that the record does not give", () => {
		const late = jobErrorMessage({
			error: "x",
			failure: {
				...failure,
				retryable: false,
				details: { reason: "flushed_without_frame" },
			},
		});
		expect(late).toBe(
			"영상 프레임을 읽지 못했습니다: 디코더가 오류 없이 끝났지만 이 프레임을 내지 않았습니다.",
		);
	});

	test("an older daemon's record has only the string", () => {
		expect(jobErrorMessage({ error: "bad_result: no image" })).toBe("no image");
		expect(jobErrorMessage({ error: null, failure: null })).toBeNull();
	});

	test("runJob keeps whether a retry can help and the job's own code", async () => {
		const real = daemon.startJob;
		daemon.startJob = (async () => ({
			id: "j",
			type: "t",
			project_id: "p",
			status: "failed",
			progress: 0,
			message: null,
			result: null,
			error: "frame 415 was not decoded",
			failure,
		})) as typeof daemon.startJob;
		try {
			const e = await runJob("p", "t", {}, () => {}).then(
				() => undefined,
				(error: DaemonError) => error,
			);
			expect(e?.message).toBe(`작업 실패: ${sentence}`);
			expect(e?.retryable).toBe(true);
			expect(e?.body.details).toMatchObject({
				failure_code: "frame_not_decoded",
			});
		} finally {
			daemon.startJob = real;
		}
	});
});
