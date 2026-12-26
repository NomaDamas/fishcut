import { afterEach, expect, test } from "bun:test";
import { CliFailure, DaemonClient } from "../src/client.ts";

const endpoint = {
	dataDir: "/tmp/fishcut-test-data",
	socket: "/tmp/fishcut-test.sock",
};
const originalFetch = globalThis.fetch;

async function expectFailure(promise: Promise<unknown>, code: string) {
	try {
		await promise;
		throw new Error(`expected ${code} failure`);
	} catch (error) {
		expect(error).toBeInstanceOf(CliFailure);
		expect((error as CliFailure).error.code).toBe(code);
		return error as CliFailure;
	}
}

afterEach(() => {
	globalThis.fetch = originalFetch;
});

// b3df3c88b: a malformed daemon reply remains a structured CLI failure. Internal response
// content never enters the diagnostic and retryability depends on the server status.
test("generated bad reply bodies preserve the safe error contract across statuses", async () => {
	const client = new DaemonClient(endpoint, () => ({}) as never);
	for (const status of [200, 400, 404, 500, 503]) {
		for (const body of [
			"fixture-internal-data",
			"[]",
			JSON.stringify({ ok: false, error: "fixture-internal-data" }),
		]) {
			globalThis.fetch = (async () =>
				new Response(body, { status })) as unknown as typeof fetch;
			const failure = await expectFailure(
				client.request("GET", "/api/projects"),
				"bad_answer",
			);
			expect(failure.error.retryable).toBe(status >= 500);
			expect(failure.error.message).not.toContain("fixture-internal-data");
		}
	}
});

test("request turns a non-JSON daemon response into a safe structured error", async () => {
	globalThis.fetch = (async () =>
		new Response("secret=/tmp/fishcut-secret.env", {
			status: 500,
		})) as unknown as typeof fetch;
	const client = new DaemonClient(endpoint, () => ({}) as never);

	const error = await expectFailure(
		client.request("GET", "/api/projects"),
		"bad_answer",
	);
	expect(error.error.message).not.toContain("secret");
});

test("request rejects an HTTP success-shaped error response", async () => {
	globalThis.fetch = (async () =>
		new Response(JSON.stringify({ ok: true }), {
			status: 503,
			headers: { "content-type": "application/json" },
		})) as unknown as typeof fetch;
	const client = new DaemonClient(endpoint, () => ({}) as never);

	const answer = await client.request("GET", "/api/projects");
	expect(answer).toMatchObject({
		ok: false,
		error: { code: "daemon_http_error", retryable: true },
	});
});

test("health distinguishes an unavailable daemon from a malformed response", async () => {
	globalThis.fetch = (async () => {
		throw new TypeError("connection refused");
	}) as unknown as typeof fetch;
	const client = new DaemonClient(endpoint, () => ({}) as never);
	expect(await client.health()).toBeUndefined();

	globalThis.fetch = (async () =>
		new Response("broken", { status: 200 })) as unknown as typeof fetch;
	await expectFailure(client.health(), "bad_answer");
});

test("requestOk returns the daemon result and preserves structured failures", async () => {
	const client = new DaemonClient(endpoint, () => ({}) as never);
	const reply = { ok: true, projects: [{ id: "sample" }] };
	globalThis.fetch = (async () =>
		Response.json(reply)) as unknown as typeof fetch;
	expect(await client.requestOk("GET", "/api/projects")).toEqual(reply);

	const error = {
		code: "project_busy",
		message: "Project is busy",
		retryable: true,
		next_command: "fishcut status",
		next_argv: ["status"],
		details: { project: "sample" },
	};
	globalThis.fetch = (async () =>
		Response.json(
			{ ok: false, error },
			{ status: 409 },
		)) as unknown as typeof fetch;
	const failure = await expectFailure(
		client.requestOk("GET", "/api/projects"),
		error.code,
	);
	expect(failure.error).toEqual(error);
});

test("request reports unserializable bodies before attempting transport", async () => {
	let called = false;
	globalThis.fetch = (async () => {
		called = true;
		return new Response(JSON.stringify({ ok: true }), { status: 200 });
	}) as unknown as typeof fetch;
	const client = new DaemonClient(endpoint, () => ({}) as never);
	const body: { self?: unknown } = {};
	body.self = body;

	await expectFailure(
		client.request("POST", "/api/projects", body),
		"invalid_request",
	);
	expect(called).toBe(false);
});

test("upload reports a missing file separately from daemon transport", async () => {
	const client = new DaemonClient(endpoint, () => ({}) as never);
	await expectFailure(
		client.upload("/api/import", "/tmp/does-not-exist-fishcut.bin"),
		"upload_file_unreadable",
	);
});
