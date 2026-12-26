// The screen's words for a publishing failure (#2223): the facts in Korean from a record or a daemon answer, the numbers
// behind a sync's line, the record a job's text names, and nothing from a record written before the facts were kept.
import { describe, expect, test } from "bun:test";
import { DaemonError } from "../src/shared/api/daemon.ts";
import {
	GAP_LABEL,
	publishFailureLines,
	publishJobError,
	syncErrorText,
} from "../src/shared/lib/index.ts";

const failure = {
	step: "publish",
	why: "unmapped",
	published: "unknown",
	retry: "after_check",
	service: {
		name: "Instagram",
		httpStatus: 400,
		code: 99,
		subcode: 2207999,
		said: "You cannot post now. pageToken=abc123",
	},
	check: { state: "IN_PROGRESS" },
};

describe("publish failures on the screen", () => {
	test("a record and a daemon answer say the same lines", () => {
		const lines = publishFailureLines({
			code: "upload_uncertain",
			message: "x",
			failure,
		});
		expect(lines).toEqual([
			"단계: 게시 요청",
			"이유: 서비스가 거절했지만 그 번호의 뜻은 공식 문서에서 확인하지 못했습니다 (Instagram: HTTP 400, code 99, subcode 2207999)",
			'서비스의 말: "You cannot post now. pageToken=<redacted>"',
			"확인: 서비스가 말한 상태 IN_PROGRESS",
			"게시 여부: 모름",
			"다시 하기: 서비스에서 올라갔는지 확인하기 전에는 다시 보내지 마세요",
		]);
		const answer = new DaemonError(409, {
			code: "action_uncertain",
			message: "x",
			retryable: false,
			next_command: null,
			next_argv: null,
			details: { failure },
		});
		expect(publishFailureLines(answer)).toEqual(lines);
		const job = new DaemonError(500, {
			code: "job_failed",
			message: "x",
			retryable: false,
			next_command: null,
			next_argv: null,
			details: {
				failure_code: "upload_failed",
				failure: {
					code: "upload_failed",
					message: "x",
					details: { ...failure, record_id: "pub_0123456789ab" },
				},
			},
		});
		expect(publishFailureLines(job)).toEqual(lines);
	});

	test("a record from before has no lines; a failure that is not one is not shown", () => {
		expect(
			publishFailureLines({ code: "a", message: "no answer came" }),
		).toEqual([]);
		expect(
			publishFailureLines({ failure: { ...failure, step: "<b>" } }),
		).toEqual([]);
	});

	test("the sentence of a failed job names the record its text names, once", () => {
		const text =
			"duplicate: not sent: publish record pub_0123456789ab (uncertain, t) may have sent this render";
		expect(publishJobError("이미 보냈습니다.", text)).toBe(
			"이미 보냈습니다. (게시 기록 pub_0123456789ab)",
		);
		expect(publishJobError("pub_0123456789ab 때문입니다.", text)).toBe(
			"pub_0123456789ab 때문입니다.",
		);
		expect(publishJobError("실패했습니다.", "")).toBe("실패했습니다.");
	});

	test("a sync's line keeps the numbers; a line stored before has none", () => {
		const line = { scope: "followers", reason: "rate_limited" };
		expect(syncErrorText(line)).not.toContain("HTTP");
		expect(
			syncErrorText({ ...line, service: { httpStatus: 400, code: 4 } }),
		).toEndWith("(HTTP 400, code 4)");
		expect(GAP_LABEL.no_answer).not.toBe(GAP_LABEL.not_available);
	});
});
