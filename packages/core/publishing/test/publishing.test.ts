// Publishing against a fake platform server (no real service, no real consent): OAuth code exchange with PKCE (YouTube,
// TikTok), the pasted sign-in of Instagram, token refresh (TikTok's rotating refresh token), the resumable upload, the
// failure paths, the approval and duplicate guards, disconnecting, and a scan that no token reaches a file, an error, a
// result, or the output. The vault is in memory here; vault.test.ts covers the keychain.
import {
	afterAll,
	afterEach,
	beforeAll,
	describe,
	expect,
	spyOn,
	test,
} from "bun:test";
import {
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	appState,
	BUILT_IN_APPS_FILE,
	builtInAppsFromEnv,
	type Channel,
	clearAppSettings,
	MemoryVault,
	type PublishError,
	Publisher,
	type PublishRecord,
	type PublishRequest,
	readApp,
	readBuiltInApps,
	saveAppSettings,
} from "../index.ts";
import oauth from "../oauth.json" with { type: "json" };
import { AuthRelay, relayUrl } from "../relay.ts";
import {
	parseTikTokOptions,
	TIKTOK_DIRECT_SCOPES,
	TIKTOK_SCOPES,
	TIKTOK_STATS_SCOPE,
} from "../tiktok.ts";
import { withUploadSnapshot } from "../upload-file.ts";
import { saveCredentials } from "../vault.ts";
import {
	CANARY,
	type FakeServer,
	startFakePlatforms,
} from "./fake-platform-server.ts";
import { type FakeRelay, startFakeRelay } from "./fake-relay.ts";

const dirs: string[] = [];
/** Program folders holding a built-in app client file: its secret is there on purpose, so the final scan skips them. */
const roots: string[] = [];
let fake: FakeServer;
const output: string[] = [];
const spies: { mockRestore(): void }[] = [];

beforeAll(() => {
	// everything printed while these tests run is collected and scanned for a token
	for (const name of ["log", "info", "warn", "error", "debug"] as const)
		spies.push(
			spyOn(console, name).mockImplementation(
				(...a: unknown[]) => void output.push(a.map(String).join(" ")),
			),
		);
	spies.push(
		spyOn(process.stdout, "write").mockImplementation(((c: unknown) => {
			output.push(String(c));
			return true;
		}) as never),
	);
	spies.push(
		spyOn(process.stderr, "write").mockImplementation(((c: unknown) => {
			output.push(String(c));
			return true;
		}) as never),
	);
});
afterAll(() => {
	for (const s of spies) s.mockRestore();
	for (const d of [...dirs, ...roots])
		rmSync(d, { recursive: true, force: true });
});
afterEach(() => fake?.stop());

function setup(
	modes: Parameters<typeof startFakePlatforms>[0] = {},
	wrap?: (f: typeof fetch) => typeof fetch,
) {
	fake = startFakePlatforms(modes);
	const dir = mkdtempSync(join(tmpdir(), "fishcut-publish-"));
	dirs.push(dir);
	const env = {
		FISHCUT_API_FAKE_ONLY: "1",
		FISHCUT_API_BASE_YOUTUBE: fake.url,
		FISHCUT_API_BASE_INSTAGRAM: fake.url,
		FISHCUT_API_BASE_TIKTOK: fake.url,
		FISHCUT_KEYCHAIN_SERVICE: "fishcut-test-nothing-uses-this",
		FISHCUT_YOUTUBE_CLIENT_ID: "1234-abcd.apps.googleusercontent.com",
		FISHCUT_YOUTUBE_CLIENT_SECRET: CANARY.ytSecret,
		FISHCUT_INSTAGRAM_APP_ID: "123456789",
		FISHCUT_INSTAGRAM_CONFIG_ID: "987654321",
		FISHCUT_INSTAGRAM_APP_SECRET: CANARY.igSecret,
		FISHCUT_TIKTOK_CLIENT_KEY: "tt-key-1",
		FISHCUT_TIKTOK_CLIENT_SECRET: CANARY.ttSecret,
	} as NodeJS.ProcessEnv;
	const vault = new MemoryVault();
	const publisher = new Publisher({
		dir: join(dir, "publishing"),
		vault,
		env,
		// The Direct Post fixtures are synthetic bytes without an ffprobe stream.
		...(modes.ttScopes?.includes("video.publish")
			? { probeDuration: async () => 10 }
			: {}),
		...(wrap ? { fetch: wrap(fetch) } : {}),
		poll: { interval: 0, attempts: 5 },
		wait: async () => {},
		notReadyWait: 0,
	});
	return { dir, env, vault, publisher };
}

function setupCancelAfter(path: string, abort: AbortController) {
	return setup(
		{},
		(real) =>
			(async (input, init) => {
				const result = await real(input, init);
				const url = input instanceof Request ? input.url : String(input);
				if (new URL(url).pathname === path && init?.method === "POST")
					abort.abort();
				return result;
			}) as typeof fetch,
	);
}

function video(dir: string, bytes: number): string {
	const path = join(dir, "short.mp4");
	writeFileSync(
		path,
		new Uint8Array(bytes).map((_, i) => i % 251),
	);
	return path;
}

const copy = {
	title: "A test short",
	description: "Words that go out.",
	tags: ["a", "b"],
	pinnedComment: "",
};
const request = (
	channel: Channel,
	extra: Partial<PublishRequest> = {},
): PublishRequest => ({
	channel,
	copy,
	privacy: "private",
	madeForKids: false,
	containsSyntheticMedia: false,
	...extra,
});

/** The person's browser: follows the authorize address to the one-time server. */
async function browse(authorizeUrl: string): Promise<void> {
	const hop = await fetch(authorizeUrl, { redirect: "manual" });
	const back = hop.headers.get("location") ?? "";
	await fetch(back);
}
async function until<T>(f: () => T | undefined): Promise<T> {
	for (let i = 0; i < 200; i++) {
		const v = f();
		if (v) return v;
		await Bun.sleep(10);
	}
	throw new Error("timed out");
}

async function connectYouTube(p: Publisher): Promise<Channel> {
	const c = await p.startConnect("youtube", { name: "My YouTube" });
	await browse(c.authorizeUrl);
	const done = await until(() =>
		p.connection(c.id)?.status === "waiting" ? undefined : p.connection(c.id),
	);
	expect(done.status).toBe("connected");
	return p.store.channel(done.channel?.id ?? "") as Channel;
}

describe("YouTube", () => {
	// 70b4ad8a4: a completed YouTube record must agree with the privacy on the successful upload request.
	test.each(["public", "private", "unlisted"] as const)(
		"the saved record retains the YouTube upload's %s privacy",
		async (privacy) => {
			const received: PublishRequest["privacy"][] = [];
			const { publisher, dir } = setup(
				{},
				(transport) =>
					(async (input, init) => {
						const url = input instanceof Request ? input.url : String(input);
						if (
							new URL(url).pathname === "/upload/youtube/v3/videos" &&
							init?.method === "POST"
						) {
							const payload = JSON.parse(String(init.body)) as {
								status: { privacyStatus: PublishRequest["privacy"] };
							};
							received.push(payload.status.privacyStatus);
						}
						return transport(input, init);
					}) as typeof fetch,
			);
			const channel = await connectYouTube(publisher);
			const req = request(channel, { privacy }),
				path = video(dir, 2048);
			const { review } = await publisher.review(req, path);
			const record = await publisher.upload(req, path, review.hash);
			expect(received).toEqual([privacy]);
			expect(record).toMatchObject({ status: "complete", privacy });
			expect(received).toEqual(publisher.store.records().map((r) => r.privacy));
		},
	);

	test("connecting exchanges the code with PKCE and keeps the token only in the vault", async () => {
		const { vault, publisher, dir } = setup();
		const channel = await connectYouTube(publisher);
		expect(channel.account).toEqual({
			id: "UCfakechannel0001",
			title: "Fake Channel",
		});
		expect(channel.name).toBe("My YouTube");
		expect(vault.items.size).toBe(1);
		expect(publisher.channels()[0]?.connected).toBe(true);
		for (const text of filesOf(join(dir, "publishing"))) {
			expect(text).not.toContain(CANARY.ytRefresh);
			expect(text).not.toContain(CANARY.ytAccess);
		}
	});

	test("a sign-in with the wrong state is refused and nothing is saved", async () => {
		const { publisher, vault } = setup();
		const c = await publisher.startConnect("youtube");
		const hop = await fetch(c.authorizeUrl, { redirect: "manual" });
		const back = new URL(hop.headers.get("location") ?? "");
		back.searchParams.set("state", "forged");
		expect((await fetch(back)).status).toBe(400);
		expect(vault.items.size).toBe(0);
		publisher.connection(c.id);
	});

	test("a review, an approval, a resumable upload over three chunks, one request per chunk, and the record", async () => {
		const { publisher, dir } = setup();
		const channel = await connectYouTube(publisher);
		const path = video(dir, 17 * 1024 * 1024);
		const req = request(channel);
		const { review } = await publisher.review(req, path);
		expect(review.problems).toEqual([]);
		expect(review.lines.join("\n")).toContain("A test short");
		const progress: number[] = [];
		const record = await publisher.upload(req, path, review.hash, {
			project: "p1",
			progress: (f) => progress.push(f),
		});
		expect(record).toMatchObject({
			status: "complete",
			postId: "vid123456789",
			platform: "youtube",
			channelId: channel.id,
		});
		expect(record.url).toBe("https://www.youtube.com/watch?v=vid123456789");
		expect(fake.state.ytReceived).toBe(17 * 1024 * 1024);
		expect(fake.log.filter((l) => l === "PUT /upload/session/s1")).toHaveLength(
			3,
		);
		expect(progress.at(-1)).toBe(1);
		expect(publisher.store.records()).toHaveLength(1);
	});

	test("snapshot bytes have no directory entry during preparation; failed and aborted probes never send", async () => {
		const dir = mkdtempSync(join(tmpdir(), "fishcut-publish-snapshot-"));
		dirs.push(dir);
		const path = video(dir, 128);
		const abort = new AbortController();
		const send = () => {
			throw Error("unexpected upload");
		};
		const probe = async (candidate: string) => {
			expect(statSync(candidate).nlink).toBe(0);
			expect(readFileSync(candidate)).toEqual(readFileSync(path));
			return 4;
		};
		await withUploadSnapshot(path, probe, async (file, payload) => {
			expect(file.name).toBe("short.mp4");
			expect(await payload.read(10, 3)).toEqual(new Uint8Array([10, 11, 12]));
		});
		await expect(
			withUploadSnapshot(
				path,
				async (candidate) => {
					await probe(candidate);
					throw Error("probe failed");
				},
				send,
			),
		).rejects.toThrow("probe failed");
		await expect(
			withUploadSnapshot(
				path,
				async (candidate, signal) => {
					await probe(candidate);
					expect(signal).toBe(abort.signal);
					abort.abort(new Error("stop preparing"));
					return 4;
				},
				send,
				abort.signal,
			),
		).rejects.toThrow("stop preparing");
		expect(readdirSync(dir)).toEqual(["short.mp4"]);
	});

	test("a worker killed during the duration probe leaves no snapshot in its temporary folder", async () => {
		const dir = mkdtempSync(join(tmpdir(), "fishcut-snapshot-worker-"));
		dirs.push(dir);
		const path = video(dir, 1024);
		const source = `
			import { withUploadSnapshot } from "./upload-file.ts";
			await withUploadSnapshot(Bun.argv[1], async () => {
				console.log("probing");
				await Bun.sleep(30000);
			}, () => { throw Error("unexpected send"); });
		`;
		const child = Bun.spawn([process.execPath, "-e", source, path], {
			cwd: join(import.meta.dir, ".."),
			env: { ...process.env, TMPDIR: dir },
			stdout: "pipe",
			stderr: "pipe",
		});
		try {
			const reader = child.stdout.getReader();
			const { value } = await reader.read();
			expect(new TextDecoder().decode(value).trim()).toBe("probing");
			expect(readdirSync(dir)).toEqual(["short.mp4"]);
		} finally {
			child.kill("SIGKILL");
			await child.exited;
		}
		expect(readdirSync(dir)).toEqual(["short.mp4"]);
	});

	test("replacing the source after approval is checked cannot change the uploaded bytes", async () => {
		let received: Uint8Array | undefined;
		const { publisher, dir } = setup(
			{},
			(real) =>
				(async (input, init) => {
					if (init?.method === "PUT" && init.body instanceof Uint8Array)
						received = init.body.slice();
					return real(input, init);
				}) as typeof fetch,
		);
		const channel = await connectYouTube(publisher);
		const path = video(dir, 1024);
		const approved = readFileSync(path);
		const req = request(channel);
		const { review } = await publisher.review(req, path);
		const withLock = publisher.store.withLock.bind(publisher.store);
		spyOn(publisher.store, "withLock").mockImplementation((id, task) => {
			writeFileSync(path, Buffer.alloc(approved.length, 99));
			return withLock(id, task);
		});
		const record = await publisher.upload(req, path, review.hash);
		expect(record.status).toBe("complete");
		expect(received).toEqual(new Uint8Array(approved));
		expect(readFileSync(path)).not.toEqual(approved);
	});

	test("canceling before the channel lock sends nothing and leaves the render available to retry", async () => {
		const { publisher, dir } = setup();
		const req = request(await connectYouTube(publisher));
		const path = video(dir, 1024);
		const { review } = await publisher.review(req, path);
		const abort = new AbortController();
		const logStart = fake.log.length;
		await publisher.store.withLock(req.channel.id, async () => {
			const running = publisher.upload(req, path, review.hash, {
				project: "",
				signal: abort.signal,
			});
			await until(() =>
				publisher.store.records().find((r) => r.status === "uploading"),
			);
			abort.abort();
			// The held lock outlives this assertion. Cancellation finishes before the worker's hard-stop fallback.
			await expect(running).rejects.toMatchObject({ code: "canceled" });
		});
		expect(fake.log.slice(logStart)).toEqual([]);
		expect(publisher.store.records()[0]?.status).toBe("failed");
		await expect(
			publisher.upload(req, join(dir, "missing.mp4"), review.hash, {
				project: "",
				signal: abort.signal,
			}),
		).rejects.toMatchObject({ code: "canceled" });
		expect((await publisher.upload(req, path, review.hash)).status).toBe(
			"complete",
		);
	});

	test("canceling a YouTube metadata-only session frees the render for retry", async () => {
		const abort = new AbortController();
		const { publisher, dir } = setupCancelAfter(
			"/upload/youtube/v3/videos",
			abort,
		);
		const req = request(await connectYouTube(publisher));
		const path = video(dir, 1024);
		const { review } = await publisher.review(req, path);
		await expect(
			publisher.upload(req, path, review.hash, {
				project: "",
				signal: abort.signal,
			}),
		).rejects.toMatchObject({ code: "canceled" });
		expect(fake.state.ytSessions).toBe(1);
		expect(fake.state.ytReceived).toBe(0);
		expect((await publisher.upload(req, path, review.hash)).status).toBe(
			"complete",
		);
	});

	test("a cancel while an uploaded chunk is waiting for its reply keeps the duplicate claim", async () => {
		const abort = new AbortController();
		const { publisher, dir } = setup(
			{},
			(real) =>
				(async (input, init) => {
					const result = await real(input, init);
					if (init?.method === "PUT" && init.body instanceof Uint8Array) {
						abort.abort();
						throw Error("reply lost");
					}
					return result;
				}) as typeof fetch,
		);
		const req = request(await connectYouTube(publisher));
		const path = video(dir, 1024);
		const { review } = await publisher.review(req, path);
		const result = await publisher.upload(req, path, review.hash, {
			project: "",
			signal: abort.signal,
		});
		expect(result).toMatchObject({
			status: "uncertain",
			error: { code: "canceled" },
		});
		expect(fake.state.ytReceived).toBe(1024);
		await expect(
			publisher.upload(req, path, review.hash),
		).rejects.toMatchObject({ code: "duplicate" });
	});

	test("the approval must be for this exact review", async () => {
		const { publisher, dir } = setup();
		const channel = await connectYouTube(publisher);
		const path = video(dir, 1024);
		const { review } = await publisher.review(request(channel), path);
		const changed = request(channel, {
			copy: { ...copy, title: "Another title" },
		});
		await expect(
			publisher.upload(changed, path, review.hash),
		).rejects.toMatchObject({ code: "approval_mismatch" });
		await expect(
			publisher.upload(request(channel), path, "0".repeat(64)),
		).rejects.toMatchObject({ code: "approval_mismatch" });
		expect(fake.log.some((l) => l.includes("/upload/"))).toBe(false);
		expect(publisher.store.records()).toHaveLength(0);
	});

	test("the same render is not sent twice to one channel", async () => {
		const { publisher, dir } = setup();
		const channel = await connectYouTube(publisher);
		const path = video(dir, 4096);
		const req = request(channel);
		const { review } = await publisher.review(req, path);
		await publisher.upload(req, path, review.hash);
		await expect(
			publisher.upload(req, path, review.hash),
		).rejects.toMatchObject({ code: "duplicate" });
		expect(fake.state.ytSessions).toBe(1);
	});

	test("a chunk that arrived but whose answer was lost is asked about, not sent again", async () => {
		let broken = false;
		const { publisher, dir } = setup(
			{},
			(real) =>
				(async (input: string | URL | Request, init?: RequestInit) => {
					const r = await real(input, init);
					const url =
						typeof input === "string"
							? input
							: input instanceof URL
								? input.href
								: input.url;
					if (
						!broken &&
						init?.method === "PUT" &&
						url.includes("/upload/session/")
					) {
						broken = true;
						throw new Error("socket closed");
					}
					return r;
				}) as typeof fetch,
		);
		const channel = await connectYouTube(publisher);
		const path = video(dir, 17 * 1024 * 1024);
		const req = request(channel);
		const { review } = await publisher.review(req, path);
		const record = await publisher.upload(req, path, review.hash);
		expect(record.status).toBe("complete");
		expect(fake.state.ytReceived).toBe(17 * 1024 * 1024);
		expect(fake.log.filter((l) => l === "PUT /upload/session/s1").length).toBe(
			4,
		);
	});

	test("a refused refresh token ends the upload before anything is sent, frees the claim and is not retried", async () => {
		const { publisher, dir } = setup({ ytRefresh: "invalid_grant" });
		const channel = await connectYouTube(publisher);
		const path = video(dir, 4096);
		const req = request(channel);
		const { review } = await publisher.review(req, path);
		await expect(
			publisher.upload(req, path, review.hash),
		).rejects.toMatchObject({ code: "token_rejected" });
		expect(fake.log.filter((l) => l === "POST /token")).toHaveLength(2); // the sign-in and one refresh
		expect(fake.state.ytSessions).toBe(0);
		expect(publisher.store.records().map((r) => r.status)).toEqual(["failed"]);
		expect(
			publisher.store.claim(
				channel.id,
				(await publisher.review(req, path)).file.sha256,
			),
		).toBe(true);
	});

	test("the daily quota is told apart and nothing is sent", async () => {
		const { publisher, dir } = setup({ ytStart: "quota" });
		const channel = await connectYouTube(publisher);
		const path = video(dir, 4096);
		const { review } = await publisher.review(request(channel), path);
		await expect(
			publisher.upload(request(channel), path, review.hash),
		).rejects.toMatchObject({ code: "quota" });
		expect(fake.state.ytReceived).toBe(0);
	});

	test("an answer lost on the last chunk is uncertain: recorded, claimed and never repeated", async () => {
		const { publisher, dir } = setup({ ytFinalChunk: "server_error" });
		const channel = await connectYouTube(publisher);
		const path = video(dir, 4096);
		const req = request(channel);
		const { review } = await publisher.review(req, path);
		const record = await publisher.upload(req, path, review.hash);
		expect(record.status).toBe("uncertain");
		expect(record.error?.code).toBe("upload_uncertain");
		await expect(
			publisher.upload(req, path, review.hash),
		).rejects.toMatchObject({ code: "duplicate" });
		expect(fake.state.ytSessions).toBe(1);
	});

	test("problems are said before anything is sent", async () => {
		const { publisher, dir } = setup();
		const channel = await connectYouTube(publisher);
		const path = video(dir, 4096);
		const bad = request(channel, { copy: { ...copy, title: "bad <title>" } });
		const { review } = await publisher.review(bad, path);
		expect(review.problems.join(" ")).toContain("< or >");
		await expect(
			publisher.upload(bad, path, review.hash),
		).rejects.toMatchObject({ code: "bad_params" });
	});
});

describe("TikTok", () => {
	async function connect(p: Publisher, directPost = false): Promise<Channel> {
		const c = await p.startConnect("tiktok", { directPost });
		await browse(c.authorizeUrl);
		const done = await until(() =>
			p.connection(c.id)?.status === "waiting" ? undefined : p.connection(c.id),
		);
		expect(done.status).toBe("connected");
		return p.store.channel(done.channel?.id ?? "") as Channel;
	}

	test("a refresh for another TikTok account never overwrites the stored connection", async () => {
		const { publisher, vault } = setup(
			{},
			(real) =>
				(async (input, init) => {
					const response = await real(input, init);
					if (String(init?.body).includes("grant_type=refresh_token")) {
						const payload = (await response.json()) as Record<string, unknown>;
						return Response.json({ ...payload, open_id: "different-account" });
					}
					return response;
				}) as typeof fetch,
		);
		const channel = await connect(publisher);
		const before = new Map(vault.items);
		await expect(
			publisher.manage(channel.id, "get", { action: "creator_info" }),
		).rejects.toMatchObject({ code: "identity_mismatch" });
		expect(vault.items).toEqual(before);
	});

	test.each(["tiktok", "youtube"] as const)(
		"an explicitly requested but denied %s publishing permission cannot appear connected",
		async (platform) => {
			const { publisher, vault } = setup(
				{},
				(real) =>
					(async (input, init) => {
						const response = await real(input, init);
						if (
							platform === "youtube" &&
							String(init?.body).includes("grant_type=authorization_code")
						) {
							const json = (await response.json()) as Record<string, unknown>;
							return Response.json({
								...json,
								scope: "https://www.googleapis.com/auth/youtube.upload",
							});
						}
						return response;
					}) as typeof fetch,
			);
			const c = await publisher.startConnect(
				platform,
				platform === "youtube" ? { manage: true } : { directPost: true },
			);
			await browse(c.authorizeUrl);
			const done = await until(() =>
				publisher.connection(c.id)?.status === "waiting"
					? undefined
					: publisher.connection(c.id),
			);
			expect(done).toMatchObject({
				status: "failed",
				error: { code: "scope_missing" },
			});
			expect(vault.items.size).toBe(0);
		},
	);
	test("a TikTok sign-in requires the same open ID on the grant and account", async () => {
		const { publisher, vault } = setup(
			{},
			(real) =>
				(async (input, init) => {
					const response = await real(input, init);
					if (String(init?.body).includes("grant_type=authorization_code")) {
						const json = (await response.json()) as Record<string, unknown>;
						return Response.json({ ...json, open_id: "different-account" });
					}
					return response;
				}) as typeof fetch,
		);
		const c = await publisher.startConnect("tiktok");
		await browse(c.authorizeUrl);
		const done = await until(() =>
			publisher.connection(c.id)?.status === "waiting"
				? undefined
				: publisher.connection(c.id),
		);
		expect(done).toMatchObject({
			status: "failed",
			error: { code: "identity_mismatch" },
		});
		expect(vault.items.size).toBe(0);
	});

	test("a refresh cannot overwrite credentials after the person reconnects", async () => {
		let simulateReconnect = () => {};
		const { publisher, vault } = setup(
			{},
			(real) =>
				(async (input, init) => {
					const response = await real(input, init);
					if (String(init?.body).includes("grant_type=refresh_token"))
						simulateReconnect();
					return response;
				}) as typeof fetch,
		);
		const channel = await connect(publisher);
		const saved = Array.from(vault.items.entries())[0];
		if (!saved) throw new Error("missing test connection");
		const [key, value] = saved;
		const replacement = JSON.stringify({
			...JSON.parse(value),
			refreshToken: "new-grant",
		});
		simulateReconnect = () => vault.set(key, replacement);
		await expect(
			publisher.manage(channel.id, "get", { action: "creator_info" }),
		).rejects.toMatchObject({ code: "identity_mismatch" });
		expect(vault.get(key)).toBe(replacement);
	});

	function cancelAfterRotation(abort: AbortController, armed = () => true) {
		return (real: typeof fetch) =>
			(async (input, init) => {
				const response = await real(input, init);
				const path = new URL(
					input instanceof Request ? input.url : String(input),
				).pathname;
				if (
					armed() &&
					!abort.signal.aborted &&
					(path === "/v1/tiktok/refresh" ||
						(path === "/v2/oauth/token/" &&
							String(init?.body).includes("grant_type=refresh_token")))
				) {
					// The service has consumed the old token; cancellation arrives before the response body is read.
					abort.abort();
					init?.signal?.throwIfAborted();
				}
				return response;
			}) as typeof fetch;
	}

	test.each(["own", "relay"] as const)(
		"canceling while TikTok rotates the %s token keeps the new token for retry",
		async (source) => {
			const abort = new AbortController();
			const intercept = cancelAfterRotation(abort);
			const { publisher, dir } =
				source === "own" ? setup({}, intercept) : setupRelay(intercept);
			const channel =
				source === "own"
					? await connect(publisher)
					: await connectThroughRelay(publisher, "tiktok");
			const req = request(channel);
			const path = video(dir, 1024);
			const { review } = await publisher.review(req, path);
			await expect(
				publisher.upload(req, path, review.hash, {
					project: "",
					signal: abort.signal,
				}),
			).rejects.toMatchObject({ code: "canceled" });
			expect(fake.state.ttInits).toHaveLength(0);
			expect(fake.state.ttReceived).toBe(0);
			expect((await publisher.upload(req, path, review.hash)).status).toBe(
				"complete",
			);
			expect(fake.state.ttRefreshUsed).toEqual([
				CANARY.ttRefresh1,
				CANARY.ttRefresh2,
			]);
			expect(fake.state.ttInits).toHaveLength(1);
		},
	);

	test("a canceled metrics read saves the rotated token before releasing the channel", async () => {
		const abort = new AbortController();
		let armed = false;
		const { publisher, dir } = setup(
			{},
			cancelAfterRotation(abort, () => armed),
		);
		const channel = await connect(publisher);
		const req = request(channel);
		const path = video(dir, 1024);
		const { review } = await publisher.review(req, path);
		const uploaded = await publisher.upload(req, path, review.hash);
		publisher.store.saveRecord({ ...uploaded, postId: "7000000000000000001" });
		armed = true;
		await expect(
			publisher.fetchMetrics(uploaded.id, abort.signal),
		).rejects.toMatchObject({ name: "AbortError" });
		const snapshot = await publisher.fetchMetrics(uploaded.id);
		expect(snapshot.values.views).toBe(4321);
		expect(fake.state.ttInits).toHaveLength(1);
	});

	test("canceling a TikTok metadata-only session frees the render for retry", async () => {
		const abort = new AbortController();
		const { publisher, dir } = setupCancelAfter(
			"/v2/post/publish/inbox/video/init/",
			abort,
		);
		const req = request(await connect(publisher));
		const path = video(dir, 1024);
		const { review } = await publisher.review(req, path);
		await expect(
			publisher.upload(req, path, review.hash, {
				project: "",
				signal: abort.signal,
			}),
		).rejects.toMatchObject({ code: "canceled" });
		expect(fake.state.ttInits).toHaveLength(1);
		expect(fake.state.ttReceived).toBe(0);
		expect((await publisher.upload(req, path, review.hash)).status).toBe(
			"complete",
		);
	});

	test("the sign-in asks for the follower count's scope (#1750), and a person who leaves it unticked still connects", async () => {
		// the one constant the sync reads the scope's name from, and `oauth.json` (which the auth relay reads too) must agree
		expect(TIKTOK_SCOPES).toContain(TIKTOK_STATS_SCOPE);
		expect(TIKTOK_DIRECT_SCOPES).toContain(TIKTOK_STATS_SCOPE);
		expect(oauth.tiktokScopes).toContain(TIKTOK_STATS_SCOPE);
		const { publisher } = setup();
		const c = await publisher.startConnect("tiktok");
		const asked = new URL(c.authorizeUrl).searchParams.get("scope") ?? "";
		expect(asked.split(",")).toEqual(oauth.tiktokScopes);
		// the fake answers with the scopes a connection made before that had (basic and upload only): it connects all the same
		await browse(c.authorizeUrl);
		const done = await until(() =>
			publisher.connection(c.id)?.status === "waiting"
				? undefined
				: publisher.connection(c.id),
		);
		expect(done.status).toBe("connected");
	});

	test("connect, then an inbox draft; the replaced refresh token is saved at once", async () => {
		const { publisher, dir, vault } = setup();
		const channel = await connect(publisher);
		expect(channel.account?.id).toBe("tt-open-1");
		const path = video(dir, 25_000_000);
		const req = request(channel);
		const { review } = await publisher.review(req, path);
		const record = await publisher.upload(req, path, review.hash);
		expect(record).toMatchObject({
			status: "complete",
			platform: "tiktok",
			publishId: "ttpub1",
		});
		expect(fake.state.ttReceived).toBe(25_000_000);
		const saved = JSON.parse(
			vault.items.get(`fishcut-token:${channel.id}`) ?? "{}",
		);
		expect(saved.refreshToken).toBe(CANARY.ttRefresh2);
		// the next refresh uses the new token and works
		const path2 = join(dir, "second.mp4");
		writeFileSync(path2, new Uint8Array(2000));
		const r2 = await publisher.review(req, path2);
		expect((await publisher.upload(req, path2, r2.review.hash)).status).toBe(
			"complete",
		);
		expect(fake.state.ttRefreshUsed).toHaveLength(2);
	});

	test("a refreshed account can lose video.upload and still sync public videos using the rotated grant", async () => {
		const { publisher, dir } = setup({
			ttScopes: "user.info.basic,video.upload,video.list",
		});
		const channel = await connect(publisher);
		fake.modes.ttScopes = "user.info.basic,video.list";
		const path = video(dir, 3000);
		const req = request(channel);
		const { review } = await publisher.review(req, path);
		await expect(
			publisher.upload(req, path, review.hash),
		).rejects.toMatchObject({ code: "scope_missing" });
		expect(fake.state.ttInits).toEqual([]);
		fake.catalog.ttVideos = [
			{
				id: "7000000000000000001",
				title: "A video",
				views: 42,
				likes: 2,
				shares: 1,
				comments: 3,
			},
		];
		const read = await publisher.syncChannel(channel.id, { manual: true });
		expect(read).toMatchObject({ listed: 1, observed: 1 });
		expect(fake.state.ttRefreshUsed).toEqual([
			CANARY.ttRefresh1,
			CANARY.ttRefresh2,
		]);
	});

	test.each(["lost", "server_error"] as const)(
		"an ambiguous final TikTok PUT (%s) and a rejected status check keep the duplicate claim",
		async (final) => {
			const { publisher, dir } = setup(
				{
					ttScopes: TIKTOK_DIRECT_SCOPES.join(","),
					ttStatus: "reject",
					ttFinalChunk: final === "server_error" ? final : undefined,
				},
				(real) =>
					(async (input, init) => {
						const r = await real(input, init);
						if (final === "lost" && init?.method === "PUT")
							throw new Error("Response lost after transfer");
						return r;
					}) as typeof fetch,
			);
			const channel = await connect(publisher, true);
			const req = request(channel, {
				tiktok: parseTikTokOptions({
					tiktok_mode: "direct",
					tiktok_privacy: "PUBLIC_TO_EVERYONE",
					tiktok_consent: true,
				}),
			});
			const path = video(dir, 3000);
			const { review } = await publisher.review(req, path);
			const result = await publisher.upload(req, path, review.hash);
			expect(result).toMatchObject({
				status: "uncertain",
				error: { code: "upload_uncertain" },
			});
			expect(publisher.store.records()[0]?.status).toBe("uncertain");
			expect(fake.state.ttReceived).toBe(3000);
			expect(fake.log.filter((l) => l.includes("status/fetch"))).toHaveLength(
				1,
			);
			await expect(
				publisher.upload(req, path, review.hash),
			).rejects.toMatchObject({ code: "duplicate" });
			expect(fake.state.ttInits).toHaveLength(1);
		},
	);

	test("a final TikTok server error is resolved through the status endpoint, only FAILED releases the claim", async () => {
		const { publisher, dir } = setup({
			ttStatus: "failed",
			ttFinalChunk: "server_error",
		});
		const req = request(await connect(publisher));
		const path = video(dir, 3000);
		const { review } = await publisher.review(req, path);
		await expect(
			publisher.upload(req, path, review.hash),
		).rejects.toMatchObject({ code: "upload_failed" });
		expect(fake.state.ttReceived).toBe(3000);
		fake.modes.ttStatus = undefined;
		expect((await publisher.upload(req, path, review.hash)).status).toBe(
			"complete",
		);
		expect(fake.state.ttReceived).toBe(6000);
	});

	test("TikTok checks video.publish before review, including when an inbox connection still works", async () => {
		const { publisher, dir } = setup({
			ttScopes: "user.info.basic,video.upload",
		});
		const channel = await connect(publisher);
		const path = video(dir, 3000);
		const direct = request(channel, {
			tiktok: parseTikTokOptions({
				tiktok_mode: "direct",
				tiktok_privacy: "PUBLIC_TO_EVERYONE",
				tiktok_consent: true,
			}),
		});
		await expect(publisher.review(direct, path)).rejects.toMatchObject({
			code: "scope_missing",
			message: expect.stringContaining("video.publish"),
		});
		expect(fake.log.some((path) => path.includes("/creator_info/"))).toBe(
			false,
		);
		expect(fake.state.ttInits).toEqual([]);
		expect(publisher.store.records()).toHaveLength(0);
		const inbox = request(channel);
		const { review } = await publisher.review(inbox, path);
		expect((await publisher.upload(inbox, path, review.hash)).status).toBe(
			"complete",
		);
		expect(fake.state.ttInits[0]?.path).toBe(
			"/v2/post/publish/inbox/video/init/",
		);
	});

	test("TikTok checks creator restrictions and grants again at send, without losing the rotating token or trying a draft", async () => {
		const scopes = TIKTOK_DIRECT_SCOPES.join(",");
		const { publisher, dir } = setup({ ttScopes: scopes });
		const channel = await connect(publisher, true);
		const path = video(dir, 3000);
		const params = {
			tiktok_mode: "direct",
			tiktok_privacy: "PUBLIC_TO_EVERYONE",
			tiktok_consent: true,
			allow_comment: true,
			video_cover_timestamp_ms: 0,
			brand_content_toggle: true,
		};
		const direct = request(channel, { tiktok: parseTikTokOptions(params) });
		const { review } = await publisher.review(direct, path);
		expect(review.lines).toContain("TikTok creator: x (up to 600 s)");
		expect(review.lines).toContain("TikTok cover: 0 ms");
		for (const change of [
			{ video_cover_timestamp_ms: 1 },
			{ brand_content_toggle: false },
			{ brand_organic_toggle: true },
		]) {
			const changed = request(channel, {
				tiktok: parseTikTokOptions({ ...params, ...change }),
			});
			await expect(
				publisher.upload(changed, path, review.hash),
			).rejects.toMatchObject({ code: "approval_mismatch" });
		}
		fake.modes.ttCreator = { comment_disabled: true };
		await expect(
			publisher.upload(direct, path, review.hash),
		).rejects.toMatchObject({ code: "bad_params" });
		fake.modes.ttCreator = {};
		fake.modes.ttScopes = "user.info.basic,video.upload";
		await expect(
			publisher.upload(direct, path, review.hash),
		).rejects.toMatchObject({ code: "scope_missing" });
		expect(publisher.store.records().map((r) => r.status)).toEqual([
			"failed",
			"failed",
		]);
		expect(fake.state.ttInits).toEqual([]);
		expect(fake.state.ttReceived).toBe(0);
		fake.modes.ttScopes = scopes;
		expect((await publisher.upload(direct, path, review.hash)).status).toBe(
			"complete",
		);
		expect(fake.state.ttInits).toHaveLength(1);
		expect(fake.state.ttInits[0]).toMatchObject({
			path: "/v2/post/publish/video/init/",
			body: {
				post_info: { video_cover_timestamp_ms: 0, brand_content_toggle: true },
			},
		});
	});

	test("Direct Post needs a privacy level the person picked, then posts", async () => {
		const { publisher, dir } = setup({
			ttScopes: TIKTOK_DIRECT_SCOPES.join(","),
		});
		const channel = await connect(publisher, true);
		const path = video(dir, 3000);
		const none = request(channel, {
			tiktok: {
				mode: "direct",
				settings: {
					privacyLevel: undefined as never,
					consent: true,
					allowComment: true,
					allowDuet: false,
					allowStitch: false,
				},
			},
		});
		await expect(publisher.review(none, path)).rejects.toMatchObject({
			code: "bad_params",
			message: expect.stringContaining("privacy level"),
		});
		const direct = request(channel, {
			tiktok: {
				mode: "direct",
				settings: {
					privacyLevel: "SELF_ONLY",
					consent: true,
					allowComment: true,
					allowDuet: false,
					allowStitch: false,
				},
			},
		});
		const { review } = await publisher.review(direct, path);
		const record = await publisher.upload(direct, path, review.hash);
		expect(record).toMatchObject({
			status: "complete",
			postId: "7000000000000000001",
		});
	});

	// 70b4ad8a4: only a Direct Post to everyone counts as public. The cross-service setting is independent.
	test("successful TikTok modes retain the wire privacy in each saved record", async () => {
		const { publisher, dir } = setup({
			ttScopes: TIKTOK_DIRECT_SCOPES.join(","),
		});
		const channel = await connect(publisher, true);
		let bytes = 3000;
		for (const privacy of ["public", "private", "unlisted"] as const)
			for (const mode of [
				"inbox",
				"SELF_ONLY",
				"MUTUAL_FOLLOW_FRIENDS",
				"FOLLOWER_OF_CREATOR",
				"PUBLIC_TO_EVERYONE",
			] as const) {
				const req = request(channel, {
					privacy,
					...(mode === "inbox"
						? {}
						: {
								tiktok: {
									mode: "direct",
									settings: {
										privacyLevel: mode,
										consent: true,
										allowComment: false,
										allowDuet: false,
										allowStitch: false,
									},
								},
							}),
				});
				const path = video(dir, ++bytes);
				const { review } = await publisher.review(req, path);
				const record = await publisher.upload(req, path, review.hash);
				const sent = fake.state.ttInits.at(-1);
				if (!sent) throw Error("fake service received no upload request");
				const info = (sent.body as { post_info?: { privacy_level?: string } })
					.post_info;
				expect(sent?.path).toBe(
					mode === "inbox"
						? "/v2/post/publish/inbox/video/init/"
						: "/v2/post/publish/video/init/",
				);
				expect(info?.privacy_level).toBe(mode === "inbox" ? undefined : mode);
				const expectedPrivacy =
					info?.privacy_level === "PUBLIC_TO_EVERYONE" ? "public" : "private";
				expect(record).toMatchObject({
					status: "complete",
					privacy: expectedPrivacy,
				});
				expect(
					publisher.store.records().find((r) => r.id === record.id),
				).toMatchObject({
					channelId: channel.id,
					status: "complete",
					privacy: expectedPrivacy,
				});
			}
	});

	test("the review lines are what TikTok got: an inbox draft takes no AI label or privacy, a Direct Post takes both (#1695)", async () => {
		const { publisher, dir } = setup({
			ttScopes: TIKTOK_DIRECT_SCOPES.join(","),
		});
		const channel = await connect(publisher, true);
		const inbox = request(channel, { isAiGenerated: true });
		const inboxPath = video(dir, 3000);
		const inboxReview = (await publisher.review(inbox, inboxPath)).review;
		expect(inboxReview.lines).toContain(
			"ai generated: not sent (asked yes, but an inbox draft has no such field; set it in the TikTok app)",
		);
		const draftRecord = await publisher.upload(
			inbox,
			inboxPath,
			inboxReview.hash,
		);
		// nothing is public until the person posts the draft from the TikTok app
		expect(draftRecord.privacy).toBe("private");
		const draft = fake.state.ttInits.at(-1);
		expect(draft?.path).toBe("/v2/post/publish/inbox/video/init/");
		// the inbox call carries no post settings at all: nothing to be public or AI-labelled
		expect(JSON.stringify(draft?.body)).not.toContain("is_aigc");
		expect(JSON.stringify(draft?.body)).not.toContain("privacy_level");

		for (const ai of [false, true]) {
			const path = video(dir, 4000 + (ai ? 1 : 0));
			const req = request(channel, {
				...(ai ? { isAiGenerated: true } : {}),
				tiktok: {
					mode: "direct",
					settings: {
						privacyLevel: "PUBLIC_TO_EVERYONE",
						consent: true,
						allowComment: true,
						allowDuet: false,
						allowStitch: true,
					},
				},
			});
			const { review } = await publisher.review(req, path);
			expect(review.lines).toContain("privacy: PUBLIC_TO_EVERYONE");
			expect(review.lines).toContain(`ai generated: ${ai ? "yes" : "no"}`);
			expect(review.lines).toContain(
				"TikTok: Direct Post, allow comment yes, allow duet no, allow stitch yes",
			);
			const record = await publisher.upload(req, path, review.hash);
			// the request's own `privacy` is the default (private): the record says what TikTok got
			expect(record.privacy).toBe("public");
			const sent = fake.state.ttInits.at(-1);
			expect(sent?.path).toBe("/v2/post/publish/video/init/");
			const body = sent?.body as { post_info: Record<string, unknown> };
			const info = body.post_info;
			expect(info).toMatchObject({
				privacy_level: "PUBLIC_TO_EVERYONE",
				disable_comment: false,
				disable_duet: true,
				disable_stitch: false,
			});
			expect(info.is_aigc).toBe(ai ? true : undefined);
		}
	});

	test("a refused init sends nothing and its echo of the token stays out of the error", async () => {
		const { publisher, dir } = setup({ ttInit: "bad_request" });
		const channel = await connect(publisher);
		const path = video(dir, 3000);
		const { review } = await publisher.review(request(channel), path);
		const error = (await publisher
			.upload(request(channel), path, review.hash)
			.catch((e) => e)) as PublishError;
		expect(error.code).toBe("upload_not_started");
		expect(error.message).not.toContain(CANARY.ttAccess);
		expect(fake.state.ttReceived).toBe(0);
	});
});

describe("Instagram", () => {
	const pasted = (state: string, token = CANARY.igUser) =>
		`https://www.facebook.com/connect/login_success.html#access_token=${token}&state=${state}`;
	const stateOf = (url: string) => new URL(url).searchParams.get("state") ?? "";

	async function connect(p: Publisher): Promise<Channel> {
		const c = await p.startConnect("instagram");
		const done = await p.completeInstagram(
			c.id,
			pasted(stateOf(c.authorizeUrl)),
		);
		expect(done.status).toBe("connected");
		return p.store.channel(done.channel?.id ?? "") as Channel;
	}

	test("the pasted sign-in must be for this sign-in; then the Page token is kept in the vault only", async () => {
		const { publisher, vault, dir } = setup();
		const c = await publisher.startConnect("instagram");
		await expect(
			publisher.completeInstagram(c.id, pasted("forged")),
		).rejects.toMatchObject({ code: "login_failed" });
		expect(publisher.connection(c.id)?.status).toBe("failed");
		const c2 = await publisher.startConnect("instagram");
		const done = await publisher.completeInstagram(
			c2.id,
			pasted(stateOf(c2.authorizeUrl)),
		);
		expect(done.status).toBe("connected");
		expect(done.channel?.account).toEqual({
			id: "17841400000000001",
			title: "fakeuser",
		});
		expect(vault.items.size).toBe(1);
		for (const text of filesOf(join(dir, "publishing")))
			expect(text).not.toContain(CANARY.igPage);
	});

	test("a reel: container, file, processing, one publish; the link comes back", async () => {
		const { publisher, dir } = setup();
		const channel = await connect(publisher);
		const path = video(dir, 6000);
		const req = request(channel);
		const { review } = await publisher.review(req, path);
		const record = await publisher.upload(req, path, review.hash);
		expect(record).toMatchObject({
			status: "complete",
			postId: "1800001",
			url: "https://www.instagram.com/reel/FAKE/",
		});
		expect(fake.state.igReceived).toBe(6000);
		expect(fake.state.igPublishCalls).toBe(1);
	});

	test("the review lines are what the container got: the caption's line breaks, public, the AI label (#1695)", async () => {
		const words = {
			...copy,
			description: "Links:\n- A: https://a.example\n- B: https://b.example",
		};
		for (const ai of [false, true]) {
			// a fake service of its own each round: its processing check counts calls over the whole run
			const { publisher, dir } = setup();
			const channel = await connect(publisher);
			const path = video(dir, 3000);
			const req = request(channel, {
				copy: words,
				privacy: "private",
				...(ai ? { isAiGenerated: true } : {}),
			});
			const { review } = await publisher.review(req, path);
			const at = review.lines.indexOf("caption:");
			const shown = review.lines.slice(at + 1, at + 6).map((l) => l.slice(2));
			expect(review.lines).toContain(
				"privacy: public (Instagram has no private or scheduled reels)",
			);
			expect(review.lines).toContain(`ai generated: ${ai ? "yes" : "no"}`);
			const record = await publisher.upload(req, path, review.hash);
			// the publish record keeps what the service got too: the reel is public, so it is counted as one (#1695)
			expect(record.privacy).toBe("public");
			expect(publisher.store.records().map((r) => r.privacy)).toEqual([
				"public",
			]);
			const sent = fake.state.igContainers.at(-1) ?? {};
			// the lines hold the caption line by line, the service got the same text with its line breaks
			expect(shown.join("\n")).toBe(sent.caption ?? "");
			expect(sent.caption).toBe(
				"A test short\n\nLinks:\n- A: https://a.example\n- B: https://b.example",
			);
			// yes is the field on the wire, no is no field
			expect(sent.is_ai_generated).toBe(ai ? "true" : undefined);
			expect(fake.state.igContainers).toHaveLength(1);
			fake.stop();
		}
	});

	test("a restricted account (Meta code 25, subcode 2207050) is told as such, sends nothing, and can be tried again", async () => {
		const { publisher, dir } = setup({ igContainerCreate: "restricted" });
		const channel = await connect(publisher);
		const path = video(dir, 3000);
		const req = request(channel);
		const { review } = await publisher.review(req, path);
		const error = (await publisher
			.upload(req, path, review.hash)
			.catch((e) => e)) as PublishError;
		expect(error.code).toBe("account_restricted");
		expect(error.uncertain).toBe(false);
		expect(error.message).toContain("restricted by Meta");
		expect(error.message).toContain("Instagram app");
		expect(fake.state.igReceived).toBe(0);
		expect(fake.state.igPublishCalls).toBe(0);
		// failed, not uncertain: the claim is released, so the same render goes out once the account is fine again
		const [failed] = publisher.store.records();
		expect(failed).toMatchObject({
			status: "failed",
			error: { code: "account_restricted" },
		});
		fake.modes.igContainerCreate = "ok";
		const again = await publisher.upload(req, path, review.hash);
		expect(again.status).toBe("complete");
	});

	test("the service's words and the token in a restricted answer never reach the error or the files", async () => {
		const { publisher, dir } = setup({ igContainerCreate: "restricted_echo" });
		const channel = await connect(publisher);
		const path = video(dir, 3000);
		const req = request(channel);
		const { review } = await publisher.review(req, path);
		const error = (await publisher
			.upload(req, path, review.hash)
			.catch((e) => e)) as PublishError;
		expect(error.code).toBe("account_restricted");
		expect(error.message).not.toContain(CANARY.igPage);
		expect(error.message).not.toContain("echo");
		for (const text of filesOf(join(dir, "publishing")))
			expect(text).not.toContain(CANARY.igPage);
	});

	test("any other refusal to start keeps Meta's numbers in the error and stays a refusal that sent nothing", async () => {
		const { publisher, dir } = setup({ igContainerCreate: "other" });
		const channel = await connect(publisher);
		const path = video(dir, 3000);
		const req = request(channel);
		const { review } = await publisher.review(req, path);
		const error = (await publisher
			.upload(req, path, review.hash)
			.catch((e) => e)) as PublishError;
		expect(error.code).toBe("upload_not_started");
		expect(error.message).toContain("Meta code 100, subcode 2207023");
		expect(error.message).toContain("nothing was sent");
		expect(fake.state.igReceived).toBe(0);
	});

	test("a not-ready answer is the only one that is repeated", async () => {
		const { publisher, dir } = setup({ igPublish: "not_ready_once" });
		const channel = await connect(publisher);
		const path = video(dir, 3000);
		const { review } = await publisher.review(request(channel), path);
		const record = await publisher.upload(request(channel), path, review.hash);
		expect(record.status).toBe("complete");
		expect(fake.state.igPublishCalls).toBe(2);
	});

	test("a publish that failed but went through is found through the container, not repeated", async () => {
		const { publisher, dir } = setup({ igPublish: "fail_published" });
		const channel = await connect(publisher);
		const path = video(dir, 3000);
		const { review } = await publisher.review(request(channel), path);
		const record = await publisher.upload(request(channel), path, review.hash);
		expect(record.status).toBe("complete");
		expect(fake.state.igPublishCalls).toBe(1);
	});

	test("a publish that failed with no sign of publishing is uncertain and kept claimed", async () => {
		const { publisher, dir } = setup({ igPublish: "fail_unpublished" });
		const channel = await connect(publisher);
		const path = video(dir, 3000);
		const req = request(channel);
		const { review } = await publisher.review(req, path);
		const record = await publisher.upload(req, path, review.hash);
		expect(record.status).toBe("uncertain");
		await expect(
			publisher.upload(req, path, review.hash),
		).rejects.toMatchObject({ code: "duplicate" });
		expect(fake.state.igPublishCalls).toBe(1);
	});

	test("a limit refusal means nothing was published: failed, claim freed", async () => {
		const { publisher, dir } = setup({ igPublish: "limit" });
		const channel = await connect(publisher);
		const path = video(dir, 3000);
		const req = request(channel);
		const { review } = await publisher.review(req, path);
		await expect(
			publisher.upload(req, path, review.hash),
		).rejects.toMatchObject({ code: "upload_failed" });
		expect(publisher.store.records().map((r) => r.status)).toEqual(["failed"]);
	});
});

describe("channel description (glossary 채널 설명, #1548)", () => {
	const filesText = (dir: string) =>
		filesOf(join(dir, "publishing")).join("\n");

	test("a YouTube connection keeps the channel's own description, and a refresh reads the service again", async () => {
		const { publisher, vault, dir } = setup();
		const channel = await connectYouTube(publisher);
		expect(channel.profile).toMatchObject({
			description: "Global channel for English-speaking developers",
		});
		expect(channel.profile?.unavailable).toBeUndefined();
		// what the person adds to every video is another field and stays as it is
		expect(channel.defaults?.description).toBeUndefined();
		fake.state.ytDescription = "한국어 해커하우스 채널";
		const again = await publisher.refreshProfile(channel.id);
		expect(again.profile?.description).toBe("한국어 해커하우스 채널");
		expect(publisher.store.channel(channel.id)?.profile?.description).toBe(
			"한국어 해커하우스 채널",
		);
		// no token anywhere in the state files; the vault holds it
		const text = filesText(dir);
		for (const secret of [CANARY.ytRefresh, CANARY.ytAccess])
			expect(text).not.toContain(secret);
		expect(vault.items.size).toBe(1);
	});

	test("a channel with no description says none, not a blank", async () => {
		const { publisher } = setup();
		fake.state.ytDescription = "  \n ";
		const channel = await connectYouTube(publisher);
		expect(channel.profile?.description).toBeNull();
		expect(channel.profile?.unavailable).toBeUndefined();
	});

	test("an Instagram connection keeps the biography; a refresh reads it again", async () => {
		const { publisher, dir } = setup();
		const c = await publisher.startConnect("instagram");
		const done = await publisher.completeInstagram(
			c.id,
			`https://www.facebook.com/connect/login_success.html#access_token=${CANARY.igUser}&state=${new URL(c.authorizeUrl).searchParams.get("state")}`,
		);
		const channel = done.channel as Channel;
		expect(channel.profile?.description).toBe(
			"English reels from the fake hacker house",
		);
		fake.state.igBiography = "new bio";
		expect(
			(await publisher.refreshProfile(channel.id)).profile?.description,
		).toBe("new bio");
		expect(filesText(dir)).not.toContain(CANARY.igPage);
	});

	const connectTikTok = async (publisher: Publisher): Promise<Channel> => {
		const c = await publisher.startConnect("tiktok");
		await browse(c.authorizeUrl);
		const done = await until(() =>
			publisher.connection(c.id)?.status === "waiting"
				? undefined
				: publisher.connection(c.id),
		);
		expect(done.status).toBe("connected");
		return done.channel as Channel;
	};

	// covers(command): publish-tiktok-profile
	test("TikTok's bio needs a scope the connection lacks (an old connection): the profile says reconnecting grants it and no bio field is asked for", async () => {
		const { publisher } = setup();
		const channel = await connectTikTok(publisher);
		expect(channel.profile?.description).toBeNull();
		expect(channel.profile?.unavailable).toContain("user.info.profile");
		expect(channel.profile?.unavailable).toContain("connect the channel again");
		expect(channel.profile?.verified).toBeUndefined();
		expect(channel.profile?.link).toBeUndefined();
		const refreshed = await publisher.refreshProfile(channel.id);
		expect(refreshed.profile?.unavailable).toContain("user.info.profile");
		expect(fake.state.ttUserFields.join(",")).not.toContain("bio");
	});

	// #1871 (5f966ee2a): some channels return only a subset of the optional profile fields.
	// covers(command): publish-tiktok-profile
	test("refreshing a TikTok profile uses exactly the fields in the latest observation", async () => {
		const { publisher } = setup({
			ttScopes: "user.info.basic,user.info.profile,video.upload",
		});
		const channel = await connectTikTok(publisher);
		const link = "https://www.tiktok.com/@fixture";
		for (const bio of ["첫 소개", "", "두 번째 소개"]) {
			for (const verified of [true, undefined, false]) {
				for (const webLink of [link, undefined]) {
					fake.state.ttProfile = {
						bio,
						...(verified !== undefined ? { verified } : {}),
						...(webLink ? { webLink } : {}),
					};
					const view = await publisher.refreshProfile(channel.id);
					expect(view.profile?.description).toBe(bio || null);
					expect(view.profile?.verified).toBe(verified);
					expect(view.profile?.link).toBe(webLink);
					expect(publisher.store.channel(channel.id)?.profile).toEqual(
						view.profile,
					);
				}
			}
		}
	});

	// covers(command): publish-tiktok-profile
	test("a TikTok connection with user.info.profile keeps the bio as the channel description, the verified mark and the https profile link (#1871); a refresh reads them again", async () => {
		expect(oauth.tiktokScopes).toContain("user.info.profile");
		const { publisher, dir } = setup({
			ttScopes: "user.info.basic,user.info.profile,video.upload",
		});
		const channel = await connectTikTok(publisher);
		expect(channel.profile).toMatchObject({
			description: "한국어 숏폼 해커하우스 TikTok",
			verified: true,
			link: "https://www.tiktok.com/@fakehacker",
		});
		expect(channel.profile?.unavailable).toBeUndefined();
		// the custom-scheme deep link is not kept; what the person adds to every video is another field
		expect(JSON.stringify(channel)).not.toContain("snssdk");
		expect(channel.defaults?.description).toBeUndefined();
		const asked = fake.state.ttUserFields.find((f) => f.includes("bio"));
		expect(asked?.split(",")).toEqual(
			expect.arrayContaining([
				"bio_description",
				"is_verified",
				"profile_deep_link",
				"profile_web_link",
			]),
		);
		fake.state.ttProfile = { bio: "new bio", verified: false };
		const again = await publisher.refreshProfile(channel.id);
		expect(again.profile?.description).toBe("new bio");
		expect(again.profile?.verified).toBe(false);
		expect(again.profile?.link).toBeUndefined();
		expect(publisher.store.channel(channel.id)?.profile?.description).toBe(
			"new bio",
		);
		// the refresh replaced the refresh token and the new one is in the vault, so the channel stays connected
		expect(publisher.channels()[0]?.connected).toBe(true);
		const text = filesText(dir);
		for (const secret of [
			CANARY.ttRefresh1,
			CANARY.ttRefresh2,
			CANARY.ttAccess,
		])
			expect(text).not.toContain(secret);
	});

	test("TikTok's answer is read strictly: an empty bio is none, a non-boolean mark and a non-https link are left out", async () => {
		const { publisher } = setup({
			ttScopes: "user.info.basic,user.info.profile,video.upload",
		});
		fake.state.ttProfile = {
			bio: "   ",
			webLink: "javascript:alert(1)",
		};
		const channel = await connectTikTok(publisher);
		expect(channel.profile?.description).toBeNull();
		expect(channel.profile?.unavailable).toBeUndefined();
		expect(channel.profile?.verified).toBeUndefined();
		expect(channel.profile?.link).toBeUndefined();
	});

	test("a connection that holds the scope but whose request TikTok refuses still connects and refreshes, with its own reason", async () => {
		const { publisher } = setup({
			ttScopes: "user.info.basic,user.info.profile,video.upload",
			ttProfile: "refuse_fields",
		});
		const channel = await connectTikTok(publisher);
		expect(channel.profile?.description).toBeNull();
		expect(channel.profile?.unavailable).toContain("refused");
		const again = await publisher.refreshProfile(channel.id);
		expect(again.profile?.unavailable).toContain("refused");
		expect(again.connected).toBe(true);
	});

	test("a TikTok profile refresh refuses a token that answers for another account", async () => {
		const { publisher, vault } = setup({
			ttScopes: "user.info.basic,user.info.profile,video.upload",
		});
		const channel = await connectTikTok(publisher);
		const other = { ...channel, account: { id: "someone-else", title: "x" } };
		publisher.store.saveChannel(other);
		await expect(publisher.refreshProfile(channel.id)).rejects.toMatchObject({
			code: "identity_mismatch",
		});
		expect(vault.items.size).toBe(1);
	});

	test("a refresh in progress cannot bring back a removed channel", async () => {
		const { publisher } = setup();
		const channel = await connectYouTube(publisher);
		const pending = publisher.refreshProfile(channel.id);
		publisher.store.removeChannel(channel.id);
		await expect(pending).rejects.toMatchObject({ code: "not_connected" });
		expect(publisher.store.channel(channel.id)).toBeUndefined();
	});

	test("a failed disconnect cannot leave a pending profile refresh authorized", async () => {
		const { publisher, vault } = setup();
		const c = await publisher.startConnect("instagram");
		const state = new URL(c.authorizeUrl).searchParams.get("state");
		const done = await publisher.completeInstagram(
			c.id,
			`https://www.facebook.com/connect/login_success.html#access_token=${CANARY.igUser}&state=${state}`,
		);
		const channel = done.channel as Channel;
		const preserve = spyOn(
			publisher.store,
			"preserveChannelData",
		).mockImplementation(() => {
			throw new Error("test preservation write failed");
		});
		try {
			fake.state.igBiography = "A description read during disconnect";
			const pending = publisher.refreshProfile(channel.id);
			await expect(publisher.disconnect(channel.id)).rejects.toThrow(
				"test preservation write failed",
			);
			expect(vault.items.size).toBe(0);
			await expect(pending).rejects.toMatchObject({ code: "not_connected" });
			expect(publisher.store.channel(channel.id)?.profile).toEqual(
				channel.profile,
			);
		} finally {
			preserve.mockRestore();
		}
	});

	test("a changed credential for the same account invalidates a pending refresh even when the timestamp is unchanged", async () => {
		const { publisher, vault } = setup();
		const channel = await connectYouTube(publisher);
		fake.state.ytDescription = "A description from the old connection";
		const pending = publisher.refreshProfile(channel.id);
		saveCredentials(vault, channel.id, {
			platform: "youtube",
			refreshToken: "test-reconnected-refresh",
			channelId: channel.account?.id ?? "",
		});
		expect(publisher.store.channel(channel.id)?.connectedAt).toBe(
			channel.connectedAt,
		);
		await expect(pending).rejects.toMatchObject({ code: "not_connected" });
		expect(publisher.store.channel(channel.id)?.profile).toEqual(
			channel.profile,
		);
	});

	test("a token for another account cannot overwrite the saved profile", async () => {
		const { publisher, vault } = setup();
		const channel = await connectYouTube(publisher);
		saveCredentials(vault, channel.id, {
			platform: "youtube",
			refreshToken: CANARY.ytRefresh,
			channelId: "UCdifferent",
		});
		await expect(publisher.refreshProfile(channel.id)).rejects.toMatchObject({
			code: "identity_mismatch",
		});
		expect(publisher.store.channel(channel.id)?.profile).toEqual(
			channel.profile,
		);
	});

	test("a missing channel or connection is refused", async () => {
		const { publisher, vault } = setup();
		const channel = await connectYouTube(publisher);
		await expect(publisher.refreshProfile("nope")).rejects.toMatchObject({
			code: "no_channel",
		});
		for (const key of [...vault.items.keys()]) vault.items.delete(key);
		await expect(publisher.refreshProfile(channel.id)).rejects.toMatchObject({
			code: "not_connected",
		});
	});
});

describe("disconnect, apps and guards", () => {
	// 0d74c3b5a: the manual step is specific to the Instagram channel being disconnected.
	test.each([0, 1, 2])(
		"disconnect returns the selected channel and its own platform's guidance (order %i)",
		async (offset) => {
			const { publisher } = setupRelay();
			const channels = [
				await connectThroughRelay(publisher, "instagram"),
				await connectYouTube(publisher),
				await connectThroughRelay(publisher, "tiktok"),
			];
			const order = [...channels.slice(offset), ...channels.slice(0, offset)];
			for (const [index, channel] of order.entries()) {
				const result = await publisher.disconnect(
					index % 2 ? channel.name : channel.id,
				);
				expect(result.channel).toBe(channel.id);
				if (channel.platform === "instagram") {
					expect(result.note).toContain(
						"remove the app in Facebook's settings",
					);
					expect(result.note).not.toContain("Page token only");
				} else expect(result.note).toBeUndefined();
				expect(
					publisher
						.channels()
						.map((c) => c.id)
						.sort(),
				).toEqual(
					order
						.slice(index + 1)
						.map((c) => c.id)
						.sort(),
				);
			}
		},
	);

	test("disconnecting revokes at the service, deletes the token and removes the channel", async () => {
		const { publisher, vault } = setup();
		const channel = await connectYouTube(publisher);
		const result = await publisher.disconnect(channel.name);
		expect(result.revoked).toBe(true);
		expect(fake.state.revoked).toEqual(["youtube"]);
		expect(vault.items.size).toBe(0);
		expect(publisher.channels()).toEqual([]);
	});

	test("without an app set up, connecting says which names are missing (names only)", async () => {
		const { publisher } = setup();
		const bare = new Publisher({
			dir: publisher.store.dir,
			vault: new MemoryVault(),
			env: {
				FISHCUT_KEYCHAIN_SERVICE: "fishcut-test-nothing-uses-this",
				FISHCUT_AUTH_RELAY_URL: "off",
			},
		});
		const error = (await bare
			.startConnect("tiktok")
			.catch((e) => e)) as PublishError;
		expect(error.code).toBe("app_missing");
		expect(error.message).toContain("FISHCUT_TIKTOK_CLIENT_KEY");
		expect(error.message).toContain("FISHCUT_TIKTOK_CLIENT_SECRET");
		saveAppSettings(publisher.store.dir, "tiktok", { clientKey: "k" });
		expect(
			JSON.parse(readFileSync(join(publisher.store.dir, "apps.json"), "utf8"))
				.tiktok,
		).toEqual({ clientKey: "k" });
	});

	test("FISHCUT_API_FAKE_ONLY refuses a real address before any request", async () => {
		let called = false;
		const dir = mkdtempSync(join(tmpdir(), "fishcut-publish-"));
		dirs.push(dir);
		const env = {
			FISHCUT_API_FAKE_ONLY: "1",
			FISHCUT_KEYCHAIN_SERVICE: "fishcut-test-nothing-uses-this",
			FISHCUT_YOUTUBE_CLIENT_ID: "1234-abcd.apps.googleusercontent.com",
		} as NodeJS.ProcessEnv;
		const vault = new MemoryVault();
		const publisher = new Publisher({
			dir,
			vault,
			env,
			fetch: (() => {
				called = true;
				return Promise.resolve(new Response("{}"));
			}) as never,
		});
		vault.set(
			"fishcut-token:ch_x",
			JSON.stringify({
				platform: "youtube",
				channelId: "UC1",
				refreshToken: CANARY.ytRefresh,
			}),
		);
		publisher.store.saveChannel({
			id: "ch_x",
			platform: "youtube",
			name: "x",
			account: { id: "UC1", title: "x" },
			createdAt: "2026-01-01T00:00:00.000Z",
		});
		const path = video(dir, 1000);
		const req = request(publisher.store.channel("ch_x") as Channel);
		const { review } = await publisher.review(req, path);
		const error = (await publisher
			.upload(req, path, review.hash)
			.catch((e) => e)) as PublishError;
		expect(error.code).toBe("real_call_blocked");
		expect(called).toBe(false);
	});
});

const BUILT_IN_ID = "5678-builtin.apps.googleusercontent.com";
const OWN_ID = "1234-abcd.apps.googleusercontent.com";

/** A program folder whose built-in-apps.json holds a YouTube client (what stage.ts writes into fishcut.app). */
function programRoot(): string {
	const root = mkdtempSync(join(tmpdir(), "fishcut-program-"));
	roots.push(root);
	writeFileSync(
		join(root, BUILT_IN_APPS_FILE),
		JSON.stringify({
			youtube: { clientId: BUILT_IN_ID, clientSecret: CANARY.ytBuiltInSecret },
		}),
	);
	return root;
}

/** setup() without the own app's settings in the environment, and with a program folder of its own. */
function setupBuiltIn(root = programRoot()) {
	const base = setup();
	const env = { ...base.env } as NodeJS.ProcessEnv;
	delete env.FISHCUT_YOUTUBE_CLIENT_ID;
	delete env.FISHCUT_YOUTUBE_CLIENT_SECRET;
	const publisher = new Publisher({
		dir: base.publisher.store.dir,
		vault: base.vault,
		env,
		programRoot: root,
	});
	return { ...base, env, publisher, root };
}

describe("built-in app client (#1120)", () => {
	test("without an own app, a connection takes the build's client and the token remembers it", async () => {
		const { publisher, vault } = setupBuiltIn();
		expect(
			publisher.apps().find((a) => a.platform === "youtube"),
		).toMatchObject({
			configured: true,
			source: "built-in",
			builtIn: true,
			own: false,
		});
		const channel = await connectYouTube(publisher);
		expect(fake.state.ytTokenClients).toEqual([BUILT_IN_ID]);
		const saved = JSON.parse([...vault.items.values()][0] as string) as Record<
			string,
			unknown
		>;
		expect(saved.app).toBe("built-in");
		expect(channel.account?.id).toBe("UCfakechannel0001");
	});

	test("an own app set later wins for new connections, but a built-in connection keeps the built-in client", async () => {
		const { publisher, dir, env, vault, root } = setupBuiltIn();
		const channel = await connectYouTube(publisher);
		saveAppSettings(publisher.store.dir, "youtube", { clientId: OWN_ID });
		expect(
			publisher.apps().find((a) => a.platform === "youtube"),
		).toMatchObject({ source: "own", builtIn: true, own: true });
		// the order is own first: with both set up, a new sign-in and readApp take the own client
		const fresh = await publisher.startConnect("youtube");
		expect(new URL(fresh.authorizeUrl).searchParams.get("client_id")).toBe(
			OWN_ID,
		);
		publisher.cancelConnect(fresh.id);
		expect(
			readApp("youtube", publisher.store.dir, {
				env,
				root,
			})?.settings.clientId,
		).toBe(OWN_ID);
		const path = video(dir, 2048);
		const req = request(channel);
		const { review } = await publisher.review(req, path);
		const record = await publisher.upload(req, path, review.hash, {
			project: "p1",
		});
		expect(record.status).toBe("complete");
		// the upload refreshed with the client that issued the token
		expect(fake.state.ytTokenClients.at(-1)).toBe(BUILT_IN_ID);
		// a build without the built-in client cannot use that token and does not try the own client with it: disconnecting
		// still deletes the token here and says the service could not confirm
		const sourceBuild = mkdtempSync(join(tmpdir(), "fishcut-program-"));
		roots.push(sourceBuild);
		const other = new Publisher({
			dir: publisher.store.dir,
			vault,
			env,
			programRoot: sourceBuild,
		});
		const asked = fake.state.ytTokenClients.length;
		const result = await other.disconnect(channel.id);
		expect(result.revoked).toBe(false);
		expect(result.note).toContain("could not confirm");
		expect(fake.state.revoked).toEqual([]);
		expect(fake.state.ytTokenClients.length).toBe(asked);
		expect(vault.items.size).toBe(0);
		// clearing the own app goes back to the built-in client for new connections
		clearAppSettings(publisher.store.dir, "youtube");
		expect(publisher.apps().find((a) => a.platform === "youtube")?.source).toBe(
			"built-in",
		);
	});

	test("a token saved before #1120 (no app) refreshes with the own app", async () => {
		const { publisher, vault, dir } = setup();
		const channel = await connectYouTube(publisher);
		const key = [...vault.items.keys()][0] as string;
		const creds = JSON.parse(vault.items.get(key) as string);
		delete creds.app;
		vault.set(key, JSON.stringify(creds));
		const path = video(dir, 1024);
		const { review } = await publisher.review(request(channel), path);
		await publisher.upload(request(channel), path, review.hash);
		expect(fake.state.ytTokenClients.at(-1)).toBe(OWN_ID);
	});

	test("a source build without a built-in client points at the own-app setting (names only)", async () => {
		const empty = mkdtempSync(join(tmpdir(), "fishcut-program-"));
		roots.push(empty);
		const { publisher } = setupBuiltIn(empty);
		expect(
			publisher.apps().find((a) => a.platform === "youtube"),
		).toMatchObject({ configured: false, source: null, builtIn: false });
		const error = (await publisher
			.startConnect("youtube")
			.catch((e) => e)) as PublishError;
		expect(error.code).toBe("app_missing");
		expect(error.message).toContain("no built-in YouTube app client");
		expect(error.message).toContain("publish app import-google");
	});

	test("the build's environment is checked; a problem names the variable, never the value", () => {
		const good = builtInAppsFromEnv({
			FISHCUT_BUILT_IN_YOUTUBE_CLIENT_ID: BUILT_IN_ID,
			FISHCUT_BUILT_IN_YOUTUBE_CLIENT_SECRET: CANARY.ytBuiltInSecret,
		});
		expect(good.apps.youtube).toEqual({
			clientId: BUILT_IN_ID,
			clientSecret: CANARY.ytBuiltInSecret,
		});
		expect(good.missing).toEqual({});
		expect(builtInAppsFromEnv({}).missing.youtube).toBe(
			"FISHCUT_BUILT_IN_YOUTUBE_CLIENT_ID is missing",
		);
		// Google's token endpoint needs the Desktop client's secret: an id alone is not a ready client
		const noSecret = builtInAppsFromEnv({
			FISHCUT_BUILT_IN_YOUTUBE_CLIENT_ID: BUILT_IN_ID,
		});
		expect(noSecret.apps).toEqual({});
		expect(noSecret.missing.youtube).toBe(
			"FISHCUT_BUILT_IN_YOUTUBE_CLIENT_SECRET is missing",
		);
		const bad = builtInAppsFromEnv({
			FISHCUT_BUILT_IN_YOUTUBE_CLIENT_ID: "not-a-google-id",
			FISHCUT_BUILT_IN_YOUTUBE_CLIENT_SECRET: CANARY.ytBuiltInSecret,
		});
		expect(bad.apps).toEqual({});
		expect(bad.missing.youtube).toContain("FISHCUT_BUILT_IN_YOUTUBE_CLIENT_ID");
		expect(JSON.stringify(bad.missing)).not.toContain("not-a-google-id");
		// a malformed or foreign file gives nothing rather than a half client
		const root = mkdtempSync(join(tmpdir(), "fishcut-program-"));
		roots.push(root);
		writeFileSync(
			join(root, BUILT_IN_APPS_FILE),
			JSON.stringify({ youtube: { clientId: "x y" }, tiktok: { a: "b" } }),
		);
		expect(readBuiltInApps(root, {})).toEqual({});
		writeFileSync(
			join(root, BUILT_IN_APPS_FILE),
			JSON.stringify({ youtube: { clientId: BUILT_IN_ID } }),
		);
		expect(readBuiltInApps(root, {})).toEqual({});
		expect(appState("youtube", root, {}, root)).toMatchObject({
			builtIn: false,
			configured: false,
		});
		expect(
			readBuiltInApps(root, {
				FISHCUT_BUILT_IN_APPS_FILE: join(programRoot(), BUILT_IN_APPS_FILE),
			}).youtube?.clientId,
		).toBe(BUILT_IN_ID);
	});
});

/** setup() without your own Instagram and TikTok apps: they take the built-in app client through a relay on this machine. */
function setupRelay(wrap?: (f: typeof fetch) => typeof fetch) {
	const base = setup();
	const relay = startFakeRelay(fake.url);
	relays.push(relay);
	const env = {
		...base.env,
		FISHCUT_AUTH_RELAY_URL: relay.url,
	} as NodeJS.ProcessEnv;
	for (const k of [
		"FISHCUT_INSTAGRAM_APP_ID",
		"FISHCUT_INSTAGRAM_CONFIG_ID",
		"FISHCUT_INSTAGRAM_APP_SECRET",
		"FISHCUT_TIKTOK_CLIENT_KEY",
		"FISHCUT_TIKTOK_CLIENT_SECRET",
	])
		delete env[k];
	const publisher = new Publisher({
		dir: base.publisher.store.dir,
		vault: base.vault,
		env,
		...(wrap ? { fetch: wrap(fetch) } : {}),
		poll: { interval: 0, attempts: 5 },
		wait: async () => {},
		notReadyWait: 0,
	});
	return { ...base, env, publisher, relay };
}
const relays: FakeRelay[] = [];
afterEach(() => {
	for (const r of relays.splice(0)) r.stop();
});

/** The person's browser through the relay: fetch follows relay -> service -> (Instagram: relay callback ->) 127.0.0.1. */
/** Every address the last relay sign-in's browser went through (what a browser history would keep). */
let browserHistory: string[] = [];
async function connectThroughRelay(
	p: Publisher,
	platform: "instagram" | "tiktok",
): Promise<Channel> {
	const c = await p.startConnect(platform, { name: `Relay ${platform}` });
	expect(c.paste).toBeUndefined();
	browserHistory = [c.authorizeUrl];
	let answer = await fetch(c.authorizeUrl, { redirect: "manual" });
	while (answer.status >= 300 && answer.status < 400) {
		const next = new URL(
			answer.headers.get("location") ?? "",
			browserHistory.at(-1),
		).href;
		browserHistory.push(next);
		answer = await fetch(next, { redirect: "manual" });
	}
	expect(await answer.text()).toBe("Connected. Return to Fishcut.");
	const done = await until(() =>
		p.connection(c.id)?.status === "waiting" ? undefined : p.connection(c.id),
	);
	expect(done.status, JSON.stringify(done.error)).toBe("connected");
	return p.store.channel(done.channel?.id ?? "") as Channel;
}

describe("auth relay (#1121)", () => {
	test("TikTok with the built-in app: TikTok's own PKCE, the secret stays at the relay, the refresh token only sealed, refresh and revoke go through it", async () => {
		const { publisher, vault, dir, env, relay } = setupRelay();
		expect(publisher.apps().find((a) => a.platform === "tiktok")).toMatchObject(
			{ source: "built-in", builtIn: true, own: false },
		);
		const c = await publisher.startConnect("tiktok");
		const address = new URL(c.authorizeUrl);
		expect(address.pathname).toBe("/v1/tiktok/authorize");
		// TikTok's desktop PKCE challenge (hex), checked by TikTok itself
		expect(address.searchParams.get("code_challenge")).toMatch(
			/^[0-9a-f]{64}$/,
		);
		publisher.cancelConnect(c.id);
		const channel = await connectThroughRelay(publisher, "tiktok");
		expect(fake.state.ttTokenSecrets).toEqual([CANARY.relayTtSecret]);
		const saved = JSON.parse([...vault.items.values()][0] as string);
		expect(saved.app).toBe("built-in");
		// the device key stays in the keychain with the sealed refresh token; TikTok's raw one never reached the app
		// ...and the relay address it was made with: its refreshes and revokes go only there
		expect(saved.relay).toEqual({
			deviceKey: expect.stringMatching(/^[\w-]{43}$/),
			url: relay.url,
		});
		expect(saved.refreshToken).not.toContain("CANARY");
		const sealed = saved.refreshToken;
		const path = video(dir, 3000);
		const req = request(channel);
		const { review } = await publisher.review(req, path);
		const record = await publisher.upload(req, path, review.hash);
		expect(record.status).toBe("complete");
		// the refresh token TikTok replaced came back sealed again and was saved, the device key with it
		const after = JSON.parse([...vault.items.values()][0] as string);
		expect(after.refreshToken).not.toBe(sealed);
		expect(after.refreshToken).not.toContain("CANARY");
		expect(fake.state.ttRefreshUsed).toEqual([CANARY.ttRefresh1]);
		expect(after.relay).toEqual(saved.relay);
		// the device key goes nowhere but the keychain: not into the record, the channel list or the store
		const outside = JSON.stringify([
			record,
			publisher.channels(),
			readdirSync(dir, { recursive: true }).map(String),
		]);
		expect(outside).not.toContain(saved.relay.deviceKey);
		for (const f of readdirSync(dir, { recursive: true }).map(String))
			if (statSync(join(dir, f)).isFile())
				expect(readFileSync(join(dir, f), "utf8")).not.toContain(
					saved.relay.deviceKey,
				);
		// this machine's relay setting now names another address: the connection still refreshes at its own relay
		const moved = new Publisher({
			dir: publisher.store.dir,
			vault,
			env: { ...env, FISHCUT_AUTH_RELAY_URL: "http://127.0.0.1:9" },
			poll: { interval: 0, attempts: 5 },
			wait: async () => {},
		});
		const other = video(dir, 3100);
		const again = await moved.review(req, other);
		expect((await moved.upload(req, other, again.review.hash)).status).toBe(
			"complete",
		);
		const off = await publisher.disconnect(channel.id);
		expect(off.revoked).toBe(true);
		expect(fake.state.revoked).toEqual(["tiktok"]);
	});

	test("a paused relay and a blocked account or device say what to do instead (your own app client)", async () => {
		for (const [code, status, want] of [
			["paused", 503, "relay_unreachable"],
			["blocked", 403, "login_failed"],
		] as const) {
			const relay = new AuthRelay("http://127.0.0.1:8787", {
				fetch: (async () =>
					Response.json(
						{ error: { code, message: "x" } },
						{ status },
					)) as unknown as typeof fetch,
			});
			const e = await relay
				.post("tiktok", "refresh", { open_id: "o" })
				.catch((x: unknown) => x);
			expect((e as PublishError).code).toBe(want);
			expect((e as PublishError).message).toContain("publish app set");
		}
	});

	test("the relay address must be https (http only on this machine), for new connections and stored ones", () => {
		// the one address, shared with the Worker (apps/auth-relay/test/wrangler-config.test.ts checks its route)
		expect(relayUrl({})).toBe(oauth.authRelayUrl);
		expect(relayUrl({})).toMatch(/^https:\/\//);
		expect(relayUrl({ FISHCUT_AUTH_RELAY_URL: "off" })).toBeUndefined();
		expect(
			relayUrl({ FISHCUT_AUTH_RELAY_URL: "http://relay.example.com" }),
		).toBeUndefined();
		expect(
			relayUrl({ FISHCUT_AUTH_RELAY_URL: "https://user:pw@relay.example" }),
		).toBeUndefined();
		expect(relayUrl({ FISHCUT_AUTH_RELAY_URL: "http://127.0.0.1:8787/" })).toBe(
			"http://127.0.0.1:8787",
		);
		expect(() => new AuthRelay("http://relay.example.com")).toThrow("https");
	});

	test("a TikTok connection without its device key, or with another device's key, asks for a new connection", async () => {
		const { publisher, vault, dir } = setupRelay();
		const channel = await connectThroughRelay(publisher, "tiktok");
		const key = [...vault.items.keys()][0] as string;
		const saved = JSON.parse(vault.items.get(key) as string);
		const path = video(dir, 3000);
		const req = request(channel);
		const { review } = await publisher.review(req, path);
		// another device's key: the relay cannot open the sealed refresh token
		vault.items.set(
			key,
			JSON.stringify({
				...saved,
				relay: { ...saved.relay, deviceKey: "x".repeat(43) },
			}),
		);
		const forged = await publisher
			.upload(req, path, review.hash)
			.catch((e) => e);
		expect(forged.code).toBe("token_rejected");
		// no device key at all: refused here, before anything is sent
		const { relay: _, ...unbound } = saved;
		vault.items.set(key, JSON.stringify(unbound));
		const missing = await publisher
			.upload(req, path, review.hash)
			.catch((e) => e);
		expect(missing.code).toBe("token_rejected");
		// TikTok was not asked for a new token either time
		expect(JSON.parse(vault.items.get(key) as string).refreshToken).toBe(
			saved.refreshToken,
		);
	});

	test("Instagram with the built-in app: no paste; the relay checks the token and the Pages are read here", async () => {
		const { publisher, vault, dir } = setupRelay();
		const channel = await connectThroughRelay(publisher, "instagram");
		expect(channel.account?.id).toBe("17841400000000001");
		// the browser came back to this machine with the token answer encrypted, never with Meta's code or a token
		const back = new URL(browserHistory.at(-1) as string);
		expect(back.pathname).toBe("/relay/callback");
		expect(back.searchParams.get("code")).toBeNull();
		expect(back.searchParams.get("tokens")).toMatch(/^[\w-]{100,}$/);
		expect(back.href).not.toContain("CANARY");
		expect(fake.state.igTokenSecrets).toEqual([CANARY.relayIgSecret]);
		const saved = JSON.parse([...vault.items.values()][0] as string);
		expect(saved).toMatchObject({ platform: "instagram", app: "built-in" });
		const path = video(dir, 2000);
		const req = request(channel);
		const { review } = await publisher.review(req, path);
		expect((await publisher.upload(req, path, review.hash)).status).toBe(
			"complete",
		);
	});

	test("a relay that does not answer stops the upload before anything is sent; your own app still works", async () => {
		const { publisher, dir, relay, env, vault } = setupRelay();
		const channel = await connectThroughRelay(publisher, "tiktok");
		relay.stop();
		const path = video(dir, 1000);
		const req = request(channel);
		const { review } = await publisher.review(req, path);
		const error = (await publisher
			.upload(req, path, review.hash)
			.catch((e) => e)) as PublishError;
		expect(error.code).toBe("relay_unreachable");
		expect(error.message).toContain("your own app client");
		expect(fake.state.ttReceived).toBe(0);
		// your own app (the advanced setting) needs no relay for new connections
		const own = new Publisher({
			dir: publisher.store.dir,
			vault,
			env: {
				...env,
				FISHCUT_TIKTOK_CLIENT_KEY: "tt-key-1",
				FISHCUT_TIKTOK_CLIENT_SECRET: CANARY.ttSecret,
			},
		});
		expect(own.apps().find((a) => a.platform === "tiktok")?.source).toBe("own");
		const c = await own.startConnect("tiktok");
		expect(new URL(c.authorizeUrl).origin).toBe(fake.url);
		own.cancelConnect(c.id);
	});

	test("a refused consent fails the connection; FISHCUT_AUTH_RELAY_URL=off leaves only your own app", async () => {
		const { publisher, relay, dir } = setupRelay();
		// Instagram comes back through the relay's callback, TikTok straight from TikTok
		for (const [platform, path] of [
			["instagram", "/relay/callback"],
			["tiktok", "/callback/"],
		] as const) {
			const c = await publisher.startConnect(platform);
			const port = new URL(c.authorizeUrl).searchParams.get("port");
			const state = new URL(c.authorizeUrl).searchParams.get("state");
			await fetch(
				`http://127.0.0.1:${port}${path}?state=${state}&error=access_denied`,
			);
			const done = await until(() =>
				publisher.connection(c.id)?.status === "waiting"
					? undefined
					: publisher.connection(c.id),
			);
			expect(done.status).toBe("failed");
			expect(done.error?.message).toContain("canceled or refused");
		}
		expect(relay.url).toBeTruthy();
		const off = new Publisher({
			dir: join(dir, "off"),
			vault: new MemoryVault(),
			env: {
				FISHCUT_KEYCHAIN_SERVICE: "fishcut-test-nothing-uses-this",
				FISHCUT_AUTH_RELAY_URL: "off",
			},
		});
		expect(off.apps().find((a) => a.platform === "instagram")).toMatchObject({
			configured: false,
			builtIn: false,
		});
	});
});

describe("channel settings and pinned comments across a reconnect (#1867)", () => {
	const settings = {
		description: "Common words of this channel.",
		pinned_variant: "en",
		pinned_overrides: { demo: "This channel's own words." },
	};

	test("connecting the same account again keeps the settings: description, variant and own texts", async () => {
		const { publisher } = setup();
		const channel = await connectYouTube(publisher);
		publisher.setPinnedTemplate("demo", { en: "One", ko: "하나" });
		publisher.setChannelDefaults(channel.id, settings);
		// the day of the exposure check (#2203) is kept the same way
		const checked = "2026-12-16T00:00:00.000Z";
		publisher.store.saveExposureCheck(channel.id, checked);
		const again = await connectYouTube(publisher);
		expect(again.exposureCheckedAt).toBe(checked);
		expect(again.id).toBe(channel.id);
		expect(publisher.store.channel(channel.id)?.defaults).toEqual({
			description: "Common words of this channel.",
			pinnedVariant: "en",
			pinnedOverrides: { demo: "This channel's own words." },
		});
		// the templates are the state's, not the channel's
		expect(publisher.pinnedTemplates()).toHaveLength(1);
	});

	test("a disconnect removes the channel row with its settings (the preserved file holds data, not settings): a video that names a template then has a problem, not a silent comment", async () => {
		const { publisher, dir } = setup();
		const channel = await connectYouTube(publisher);
		publisher.setPinnedTemplate("demo", { en: "One" });
		publisher.setChannelDefaults(channel.id, settings);
		await publisher.disconnect(channel.name);
		const back = await connectYouTube(publisher);
		expect(back.defaults).toBeUndefined();
		expect(back.exposureCheckedAt).toBeUndefined();
		const path = video(dir, 2048);
		const { review } = await publisher.review(
			request(back, {
				copy: { ...copy, pinnedTemplate: "demo" },
				pinnedTemplates: publisher.pinnedTemplates(),
			}),
			path,
		);
		expect(review.problems.join()).toContain("has no pinned comment variant");
		expect(review.pinned.text).toBeNull();
		// the person sets it again and the review has the words
		publisher.setChannelDefaults(back.id, { pinned_variant: "en" });
		const fixed = await publisher.review(
			request(publisher.store.channel(back.id) as Channel, {
				copy: { ...copy, pinnedTemplate: "demo" },
				pinnedTemplates: publisher.pinnedTemplates(),
			}),
			path,
		);
		expect(fixed.review.problems).toEqual([]);
		expect(fixed.review.pinned.text).toBe("One");
	});

	test("an upload with a template that cannot be resolved sends nothing; resolved, the same approval is accepted and the comment is not sent", async () => {
		// every text body the publisher sends to a service is kept: the pinned comment must not be in any of them
		const sent: string[] = [];
		const { publisher, dir } = setup(
			{},
			(real) =>
				(async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
					if (typeof init?.body === "string") sent.push(init.body);
					return real(input, init);
				}) as typeof fetch,
		);
		const channel = await connectYouTube(publisher);
		const path = video(dir, 4096);
		publisher.setPinnedTemplate("demo", { en: "Post me by hand." });
		const named = (c: Channel) =>
			request(c, {
				copy: { ...copy, pinnedTemplate: "demo" },
				pinnedTemplates: publisher.pinnedTemplates(),
			});
		const plain = await publisher.review(request(channel), path);
		// no variant yet: the review has a problem and the upload refuses before any request
		const blocked = await publisher.review(named(channel), path);
		expect(blocked.review.problems.length).toBeGreaterThan(0);
		await expect(
			publisher.upload(named(channel), path, blocked.review.hash, {
				project: "p",
			}),
		).rejects.toMatchObject({ code: "bad_params" });
		expect(fake.state.ytSessions).toBe(0);
		// resolved: the hash is the one of a video with no pinned comment
		const withVariant = publisher.setChannelDefaults(channel.id, {
			pinned_variant: "en",
		});
		const ok = await publisher.review(named(withVariant), path);
		expect(ok.review.problems).toEqual([]);
		expect(ok.review.hash).toBe(plain.review.hash);
		const record = await publisher.upload(
			named(withVariant),
			path,
			ok.review.hash,
			{ project: "p" },
		);
		expect(record.status).toBe("complete");
		expect(fake.state.ytSessions).toBe(1);
		// the recording sees the video's metadata (the title), so its silence about the comment means something
		expect(sent.join("\n")).toContain("A test short");
		expect(sent.join("\n")).not.toContain("Post me by hand.");
	});

	test("the category is part of the approval: changed after the review, the old approval is refused before any request; a new review is accepted and sends the new category", async () => {
		const sent: string[] = [];
		const { publisher, dir } = setup(
			{},
			(real) =>
				(async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
					if (typeof init?.body === "string") sent.push(init.body);
					return real(input, init);
				}) as typeof fetch,
		);
		const channel = await connectYouTube(publisher);
		const path = video(dir, 4096);
		const before = await publisher.review(request(channel), path);
		expect(before.review.lines).toContain("category: 22");
		// the daemon's port may change the settings between the review and the upload
		const changed = publisher.setChannelDefaults(channel.id, {
			category_id: "10",
		});
		await expect(
			publisher.upload(request(changed), path, before.review.hash, {
				project: "p",
			}),
		).rejects.toMatchObject({ code: "approval_mismatch" });
		expect(fake.state.ytSessions).toBe(0);
		const after = await publisher.review(request(changed), path);
		expect(after.review.hash).not.toBe(before.review.hash);
		expect(after.review.lines).toContain("category: 10");
		const record = await publisher.upload(
			request(changed),
			path,
			after.review.hash,
			{ project: "p" },
		);
		expect(record.status).toBe("complete");
		expect(sent.join("\n")).toContain('"categoryId":"10"');
		expect(sent.join("\n")).not.toContain('"categoryId":"22"');
	});

	test("the default category is no new input: none, 22 written out and a cleared one give the hash a review had before categories were part of it", async () => {
		const { publisher, dir } = setup();
		const channel = await connectYouTube(publisher);
		const path = video(dir, 2048);
		const none = (await publisher.review(request(channel), path)).review.hash;
		const same = async (change: Record<string, unknown>) =>
			(
				await publisher.review(
					request(publisher.setChannelDefaults(channel.id, change)),
					path,
				)
			).review.hash;
		expect(await same({ category_id: "22" })).toBe(none);
		const other = await same({ category_id: "28" });
		expect(other).not.toBe(none);
		expect(await same({ category_id: null })).toBe(none);
		// a variant and own texts are not sent, so they are not in the approval
		expect(await same({ pinned_variant: "en" })).toBe(none);
	});

	test("every setting the upload sends is in the approval: description, tags, privacy and category change it; the pinned comment's settings do not", async () => {
		const { publisher, dir } = setup();
		const channel = await connectYouTube(publisher);
		const path = video(dir, 2048);
		publisher.setPinnedTemplate("demo", { en: "One" });
		const hashOf = async (c: Channel, privacy?: "public" | "unlisted") =>
			(await publisher.review(request(c, privacy ? { privacy } : {}), path))
				.review.hash;
		const base = await hashOf(channel);
		const hashes = new Set([base]);
		for (const change of [
			{ description: "Footer words." },
			{ tags: ["demo"] },
			{ category_id: "10" },
		]) {
			const c = publisher.setChannelDefaults(channel.id, change);
			hashes.add(await hashOf(c));
			publisher.setChannelDefaults(channel.id, {
				description: null,
				tags: null,
				category_id: null,
			});
		}
		// privacy is chosen when the request is made (a channel's default or the person's), and the request holds it
		hashes.add(await hashOf(channel, "unlisted"));
		expect(hashes.size).toBe(5);
		const c = publisher.setChannelDefaults(channel.id, {
			pinned_variant: "en",
			pinned_overrides: { demo: "Own words." },
		});
		expect(await hashOf(c)).toBe(base);
	});
});

describe("no token reaches a file, an error, a result or the output", () => {
	test("everything the earlier tests wrote and printed is free of every token and secret", () => {
		const all = Object.values(CANARY);
		const written = dirs.flatMap((d) => filesOf(d));
		for (const text of [...written, ...output, ...fake.log])
			for (const value of all) expect(text).not.toContain(value);
		expect(output.join("\n")).not.toMatch(/CANARY/);
	});
});

function filesOf(dir: string): string[] {
	const out: string[] = [];
	for (const name of readdirSync(dir)) {
		const p = join(dir, name);
		if (statSync(p).isDirectory()) out.push(...filesOf(p));
		else out.push(readFileSync(p, "utf8"));
	}
	return out;
}

// keep the type import used
export type { PublishRecord };
