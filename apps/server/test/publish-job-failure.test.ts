// What a failed publish job hands to the job record (#2222, #2223): the code, the parts of the failure and the record id, in
// words the record's own redaction leaves whole.
import { expect, test } from "bun:test";
import { failureOf, failureText } from "@fishcut/core/protocol/failure";
import { PublishError } from "@fishcut/core/publishing";
import { fail } from "../src/publishing/publishing-work.ts";

const thrown = (error: unknown): unknown => {
	try {
		return fail(error);
	} catch (e) {
		return e;
	}
};
const refusal = (retry: "now" | "later" | "cause_unknown" | "after_check") => {
	const error = new PublishError(
		"upload_failed",
		"Instagram publish: refused (Meta code 99, HTTP 400)",
		retry === "after_check",
		{
			step: "publish",
			why: "unmapped",
			published: retry === "after_check" ? "unknown" : "no",
			retry,
			service: {
				name: "Instagram",
				httpStatus: 400,
				code: 99,
				traceId: "AFake01",
			},
		},
	);
	error.recordId = "pub_0123456789ab";
	return error;
};

test("the job's failure has the publish code, the step, the numbers and the record", () => {
	const e = thrown(refusal("cause_unknown"));
	const text =
		"Instagram publish: refused (Meta code 99, HTTP 400) (publish record pub_0123456789ab)";
	expect(failureText(e)).toBe(`upload_failed: ${text}`);
	const job = failureOf(e);
	expect(job).toMatchObject({
		code: "upload_failed",
		message: text,
		retryable: false,
		details: {
			step: "publish",
			why: "unmapped",
			published: "no",
			retry: "cause_unknown",
			service: { httpStatus: 400, code: 99, traceId: "AFake01" },
			record_id: "pub_0123456789ab",
		},
	});
	expect(JSON.stringify(job)).not.toContain('"cause":');
});

test("retryable only where nothing was published and it is safe at once: a limit waits", () => {
	expect(failureOf(thrown(refusal("now"))).retryable).toBe(true);
	expect(failureOf(thrown(refusal("later"))).retryable).toBe(false);
	expect(failureOf(thrown(refusal("after_check"))).retryable).toBe(false);
	expect(
		failureOf(thrown(new PublishError("duplicate", "not sent"))).retryable,
	).toBe(false);
});

test("an unexpected error gives its kind, not its words", () => {
	const e = thrown(new TypeError("https://upload.example/session?sig=SECRET"));
	expect(JSON.stringify(failureOf(e)) + failureText(e)).not.toContain("SECRET");
	expect(failureText(e)).toContain("TypeError");
});
