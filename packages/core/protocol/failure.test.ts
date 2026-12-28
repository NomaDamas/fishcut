// #2222: a failure keeps its cause and never carries a secret. Every value below is made up.
import { describe, expect, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";
import { ProviderError } from "../providers/provider.ts";
import {
	asFailure,
	detailLines,
	failureOf,
	failureText,
	redactSecrets,
	safeDetails,
	systemCause,
	withCause,
} from "./failure.ts";

const SECRET = ["s3cr3tVALUE", "0123456789"].join("");

describe("secrets never reach an error", () => {
	for (const text of [
		`Authorization: Bearer ${SECRET}`,
		`authorization=${SECRET}`,
		`{"authorization": "Bearer ${SECRET}"}`,
		`{"access_token":"${SECRET}"}`,
		`refresh_token=${SECRET}&grant_type=x`,
		`client_secret: ${SECRET}`,
		`x-api-key: ${SECRET}`,
		`api key = ${SECRET}`,
		`xi-api-key: ${SECRET}`,
		`Cookie: a=1; session=${SECRET}; b=2`,
		`request sent with Bearer ${SECRET}`,
		`GET https://cdn.example.com/a/b.mp4?X-Amz-Signature=${SECRET}&X-Amz-Date=1 failed`,
		`https://example.com/cb#access_token=${SECRET}`,
		`https://user:${SECRET}@example.com/file`,
		`key sk-${SECRET} was refused`,
		`AIza${SECRET}${SECRET} is not valid`,
		`eyJhbGciOiJIUzI1NiJ9.${SECRET}.${SECRET}`,
	])
		test(text.replaceAll(SECRET, "***").slice(0, 70), () => {
			expect(redactSecrets(text)).not.toContain(SECRET);
			expect(failureText(new Error(text))).not.toContain(SECRET);
			const body = failureOf(
				new Error("x", {
					cause: new ProviderError("refused", text),
				}),
			);
			expect(JSON.stringify(body)).not.toContain(SECRET);
			expect(
				JSON.stringify(safeDetails({ a: [{ b: text }], token: SECRET })),
			).not.toContain(SECRET);
		});

	// the whole value goes, whatever stands before the name and whatever the value holds (PR #2230 review)
	const PARTS = ["HEADaaa", "MIDDLEbbb", "TAILccc"] as const;
	const [head, middle, tail] = PARTS;
	const odd = `${head}&${middle}|${tail}`;
	for (const text of [
		`botToken=${head}`,
		`dbPassword: ${head}&${middle}|x<y>${tail}`,
		`clientSecret=${odd}`,
		`accessToken: ${odd}`,
		`refresh_token=${odd}`,
		`MY_APP_REFRESH_TOKEN=${odd}`,
		`AWS_SECRET_ACCESS_KEY=${head}/${middle}+${tail}`,
		`x-api-key: ${odd}`,
		`myServiceApiKey=${odd}`,
		`privateKey=${odd}`,
		`{"botToken":"${head} ${middle}, ${tail}"}`,
		`{"dbPassword": "${head}\\"${middle};${tail}"}`,
		`{'apiKey': '${head} "${middle}" ${tail}'}`,
		`body {\\"botToken\\":\\"${head} ${middle},${tail}\\"}`,
		`{"token":["${head}"]}`,
		`password => "${head} ${middle}"`,
		`password="${head} ${middle} cut off`,
		`Authorization: Bearer ${odd}`,
		`Authorization: Custom ${odd}`,
		`Authorization: AWS4-HMAC-SHA256 Credential=${head}/x, SignedHeaders=host, Signature=${tail}`,
		`"proxy-authorization":"Basic ${odd}"`,
		`sent Bearer ${odd}`,
		`{"pageToken":"${head}","n":1}`,
		`page_token=${odd}`,
		`page-token: ${odd}`,
		`https://h.example.com/a?access_token=${odd}&b=<${tail}>`,
		`https://h.example.com/a?b=1&X-Amz-Signature=${head}&c=${tail}`,
		`next=https%3A%2F%2Fa.example%3Ftoken%3D${odd}`,
		`myapp://cb?token=${odd}`,
		`h.example.com/a?b=1&sessionToken=${odd}`,
		`https://user:${head}<${tail}@h.example.com/a`,
	])
		test(`whole value: ${text.slice(0, 60)}`, () => {
			const said = [
				redactSecrets(text),
				// text that is cleaned twice (the worker, then the daemon) stays clean
				redactSecrets(redactSecrets(text)),
				failureText(new Error(text)),
				JSON.stringify(safeDetails({ a: text })),
			];
			for (const one of said)
				for (const part of PARTS) expect(one).not.toContain(part);
			expect(redactSecrets(redactSecrets(text))).toBe(redactSecrets(text));
		});

	test("a private key block goes whole, cut off or not", () => {
		// made for this run only, so that no key is in the repository
		const pem = generateKeyPairSync("ed25519")
			.privateKey.export({ type: "pkcs8", format: "pem" })
			.toString()
			.trim();
		const body = pem.split("\n")[1] ?? "";
		expect(body.length).toBeGreaterThan(40);
		expect(redactSecrets(`read ${pem} failed`)).toBe("read <redacted> failed");
		expect(redactSecrets(pem.slice(0, 60))).toBe("<redacted>");
	});

	test("what follows a secret stays", () => {
		expect(redactSecrets("botToken=abc, HTTP 401")).toBe(
			"botToken=<redacted>, HTTP 401",
		);
		expect(redactSecrets('{"botToken":"a b","status":401}')).toBe(
			'{"botToken":"<redacted>","status":401}',
		);
	});

	test("under a secret's name any value goes, with any prefix", () => {
		const said = safeDetails({
			botToken: head,
			pageToken: head,
			page_token: { deep: [{ er: middle }] },
			dbPassword: 123456,
			"x-api-key": { value: middle },
			refreshTokens: [tail],
			userCredentials: { a: head },
		});
		expect(said).toEqual({
			botToken: "<redacted>",
			pageToken: "<redacted>",
			page_token: "<redacted>",
			dbPassword: "<redacted>",
			"x-api-key": "<redacted>",
			refreshTokens: "<redacted>",
			userCredentials: "<redacted>",
		});
	});

	test("token counts and other words are not secrets", () => {
		for (const plain of [
			"tokens: 1200",
			"tokens=1200",
			"used 5300 tokens",
			"max_tokens=4096, input_tokens: 12",
			'{"usage":{"total_tokens":1200,"maxTokens":8}}',
			"token_count: 5",
			"monkey: banana",
			"keyframe: 12, key: value",
			"passwordless: yes",
		])
			expect(redactSecrets(plain)).toBe(plain);
		const usage = {
			tokens: 1200,
			max_tokens: 4096,
			outputTokens: "12",
			token_count: 5,
			has_token: true,
			token: null,
			keyframe: 3,
		};
		expect(safeDetails(usage)).toEqual(usage);
	});

	test("long text without a secret is read in reasonable time", () => {
		const started = performance.now();
		// one line of 100 KB each, made of what the patterns start or stop at
		for (const unit of [
			"a",
			"a-",
			"a.",
			"token",
			"token=",
			"token:'",
			'"token":"',
			'\\"',
			"%3D",
			"://",
			"https://a",
			"a:",
			"bearer ",
			"key ",
			"-----BEGIN KEY-----",
			`/${"Users"}/`,
		])
			redactSecrets(unit.repeat(Math.ceil(100_000 / unit.length)));
		expect(performance.now() - started).toBeLessThan(5000);
	});

	test("the address keeps its host and path, a home folder loses the account's name, other words stay", () => {
		expect(redactSecrets("https://cdn.example.com/a.mp4?sig=abc")).toBe(
			"https://cdn.example.com/a.mp4?<redacted>",
		);
		expect(
			redactSecrets(`cannot read /${"Users"}/someone/Movies/a b.mov`),
		).toBe("cannot read ~/Movies/a b.mov");
		const plain = "JSON Parse error: Unexpected token '<' (12 tokens: 3 used)";
		expect(redactSecrets(plain)).toBe(plain);
	});

	test("long text and deep details are bounded", () => {
		expect(failureText(new Error("x".repeat(9000))).length).toBe(4000);
		const body = failureOf({
			code: "a_b",
			message: "m",
			details: { stderr: "y".repeat(9000) },
		});
		expect((body.details as { stderr: string }).stderr.length).toBe(600);
		const loop: { self?: unknown } = {};
		loop.self = loop;
		expect(() => JSON.stringify(safeDetails(loop))).not.toThrow();
	});
});

describe("failureOf", () => {
	test("keeps a provider's code, retryable and retry-after", () => {
		const body = failureOf(
			new ProviderError("rate_limited", "wait", true, "30"),
		);
		expect(body).toMatchObject({
			code: "rate_limited",
			message: "wait",
			retryable: true,
			details: { retry_after: "30" },
		});
	});

	test("the `<code>: <message>` wrapper a worker throws does not lose the code or retryable", () => {
		const inner = new ProviderError("unreachable", "no answer", true);
		const body = failureOf(
			new Error("unreachable: no answer", { cause: inner }),
		);
		expect(body).toMatchObject({
			code: "unreachable",
			message: "no answer",
			retryable: true,
		});
		expect(body.details).toBeUndefined();
	});

	test("a wrapper's own sentence stays and the wrapped one becomes details.cause", () => {
		const body = failureOf(
			new Error("could not restore the draft", {
				cause: Object.assign(new Error("EACCES: permission denied"), {
					code: "EACCES",
				}),
			}),
		);
		expect(body).toMatchObject({
			code: "job_failed",
			message: "could not restore the draft",
			retryable: false,
			details: { cause: ["EACCES: permission denied"], system_code: "EACCES" },
		});
	});

	test("an error without a message says the cause is not known instead of inventing one", () => {
		expect(failureOf(new Error("")).message).toContain("cause is not known");
		expect(failureOf(undefined).message).toContain("cause is not known");
	});

	test("an ApiError's body passes through with its next command", () => {
		const body = failureOf({
			body: {
				code: "not_found",
				message: "no",
				retryable: false,
				next_command: "x",
				next_argv: ["bun", "apps/cli/main.ts", "jobs", "--types"],
			},
		});
		expect(body.next_argv).toEqual([
			"bun",
			"apps/cli/main.ts",
			"jobs",
			"--types",
		]);
	});

	test("a value from another process is taken only when it is an error body, and is redacted again", () => {
		expect(asFailure("text")).toBeUndefined();
		expect(asFailure({ code: 1, message: "m" })).toBeUndefined();
		expect(
			asFailure({ code: "a_b", message: `token=${SECRET}` })?.message,
		).toBe("token=<redacted>");
	});
});

test("systemCause names the system's error and never repeats its message", () => {
	const refused = Object.assign(
		new Error(`connect https://h/x?key=${SECRET}`),
		{ code: "ConnectionRefused" },
	);
	expect(systemCause(refused)).toBe("ConnectionRefused");
	expect(withCause("no connection", refused)).toBe(
		"no connection (ConnectionRefused)",
	);
	expect(withCause("no connection", new Error("?"))).toBe(
		"no connection (cause not reported)",
	);
	expect(systemCause(new DOMException("late", "TimeoutError"))).toBe(
		"TimeoutError",
	);
	expect(systemCause(new ProviderError("bad_result", "m"))).toBeUndefined();
});

test("detailLines prints scalars, short lists and nested facts", () => {
	expect(
		detailLines({
			reason: "deadline_exceeded",
			flushed: false,
			frame: 4,
			cause: ["a", "b"],
			decoder: { state: "configured" },
			rows: [{ a: 1 }],
		}),
	).toEqual([
		"reason: deadline_exceeded",
		"frame: 4",
		"cause: a; b",
		"decoder.state: configured",
	]);
});
