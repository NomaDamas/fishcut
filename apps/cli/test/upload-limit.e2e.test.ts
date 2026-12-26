// Bun refuses a request body over 128 MiB with an empty 413 unless the server raises its limit; the browser then shows
// only "Failed to fetch" for a 4K phone clip. The daemon takes big uploads (streamed to disk) and still caps a JSON body.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
	cleanup,
	cli,
	type RunningDaemon,
	startDaemon,
	tempDir,
} from "./helpers.ts";

let root: string;
let daemon: RunningDaemon;
let id: string;

beforeAll(async () => {
	root = tempDir("fc-upload.");
	daemon = await startDaemon(root);
	const project = join(root, "p");
	await cli(daemon.dataDir, ["create", project, "--name", "p"]);
	const shown = await cli(daemon.dataDir, [
		"--project",
		project,
		"show",
		"--json",
	]);
	id = shown.json.project.id;
});
afterAll(async () => {
	await daemon?.stop();
	cleanup(root);
});

const post = (path: string, body: string | Uint8Array) =>
	fetch(`http://localhost${path}`, {
		method: "POST",
		body,
		unix: daemon.socket,
	});

describe("request body limits", () => {
	// a0b3a5ea8 (#947): ordinary media uploads on either side of Bun's default limit reach Fishcut's media probe.
	test("a file just below or above 128 MiB reaches media import", async () => {
		const bytes = new Uint8Array(140 * 1024 * 1024);
		const boundary = 128 * 1024 * 1024;
		for (const size of [boundary - 1, boundary + 1, bytes.length]) {
			const response = await post(
				`/api/projects/${id}/import?name=big.bin`,
				bytes.subarray(0, size),
			);
			expect(response.status, `${size} bytes`).toBe(415);
			expect(
				((await response.json()) as { error: { code: string } }).error.code,
			).toBe("unsupported_media");
		}
	}, 60_000);

	test("the import streams the body to disk: the daemon's memory does not grow by the upload", async () => {
		const rss = () =>
			Number(
				Bun.spawnSync(["ps", "-o", "rss=", "-p", String(daemon.pid)])
					.stdout.toString()
					.trim(),
			) * 1024;
		const before = rss();
		const size = 400 * 1024 * 1024;
		const chunk = new Uint8Array(4 * 1024 * 1024);
		let sent = 0;
		const body = new ReadableStream<Uint8Array>({
			pull(controller) {
				if (sent >= size) return controller.close();
				controller.enqueue(chunk);
				sent += chunk.byteLength;
			},
		});
		const r = await fetch(
			`http://localhost/api/projects/${id}/import?name=huge.bin`,
			{
				method: "POST",
				body,
				duplex: "half",
				unix: daemon.socket,
			} as RequestInit & { unix: string },
		);
		expect(r.status).toBe(415);
		// a buffered upload would add its 400 MiB; streaming adds a few chunks
		expect(rss() - before).toBeLessThan(200 * 1024 * 1024);
	}, 120_000);

	test("a JSON body over the cap is refused with a named error", async () => {
		const r = await post(
			"/api/projects/open",
			`{"path":"${"x".repeat(33 * 1024 * 1024)}"}`,
		);
		expect(r.status).toBe(413);
		expect(((await r.json()) as { error: { code: string } }).error.code).toBe(
			"body_too_large",
		);
	}, 60_000);
});

describe("bundle import body limit", () => {
	test("an uploaded bundle over the cap is refused with a named 413; one under it is read", async () => {
		const capRoot = tempDir("fc-bundlecap.");
		const capped = await startDaemon(capRoot, {
			FISHCUT_MAX_BUNDLE_BYTES: String(1024 * 1024),
		});
		try {
			const post = (body: Uint8Array) =>
				fetch("http://localhost/api/bundles/import", {
					method: "POST",
					body,
					unix: capped.socket,
				});
			// 897749f7d (#947): exactly the configured cap is accepted by the transport and reaches the bundle reader.
			const limit = 1024 * 1024;
			for (const size of [1024, limit - 1, limit, limit + 1, 2 * limit]) {
				const response = await post(new Uint8Array(size).fill(7));
				expect(response.status, `${size} bytes`).toBe(size > limit ? 413 : 422);
				const { error } = (await response.json()) as {
					error: { code: string };
				};
				expect(error.code).toBe(
					size > limit ? "bundle_too_large" : "bundle_invalid",
				);
			}
		} finally {
			await capped.stop();
			cleanup(capRoot);
		}
	}, 60_000);
});
