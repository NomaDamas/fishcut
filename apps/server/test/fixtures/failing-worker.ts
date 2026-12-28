// A worker that fails the way `params.how` says (job-failure.test.ts).

import { failureOf, failureText } from "@fishcut/core/protocol/failure";
import { ProviderError } from "@fishcut/core/providers";

const { params } = JSON.parse(await new Response(Bun.stdin.stream()).text());
const emit = (line: object) => console.log(JSON.stringify(line));
const report = (error: unknown) =>
	emit({
		event: "error",
		message: failureText(error),
		failure: failureOf(error),
	});

if (params.how === "provider") {
	const inner = new ProviderError("rate_limited", "wait a minute", true, "60");
	report(
		new Error(`${inner.code}: ${inner.message}`, {
			cause: inner,
		}),
	);
	process.exit(1);
}
if (params.how === "message-only") {
	emit({ event: "error", message: "an older worker says only this" });
	process.exit(1);
}
if (params.how === "untrusted") {
	// a worker that did not redact: the daemon does it again
	emit({
		event: "error",
		message: `GET https://h.example/x?sig=${params.secret}`,
		failure: {
			code: "bad_result",
			message: `Authorization: Bearer ${params.secret}`,
			retryable: false,
			details: { stderr: `cookie: s=${params.secret}` },
		},
	});
	process.exit(1);
}
console.error(`tool said: Authorization: Bearer ${params.secret}`);
if (params.how === "killed") process.kill(process.pid, "SIGKILL");
if (params.how === "silent") process.exit(7);
