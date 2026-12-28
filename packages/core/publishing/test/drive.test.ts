// The Google Drive connection and Instagram's `video_url` path (#1591), against the fake platform server: the connection
// (PKCE, scope check, token only in the vault), the review (length, path, limit), the upload through Drive (permission
// before the container, exact address, the same render not put twice, a failure after the Drive copy leaves no claim),
// and the rejection words in errors (never a token). No real Google or Meta call: FISHCUT_API_FAKE_ONLY=1.
import { afterEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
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
import { FFMPEG, ffmpegMissing } from "../../ffmpeg/index.ts";
import { rejectionWords } from "../http.ts";
import {
	type Channel,
	DRIVE_ACCOUNT,
	DRIVE_FOLDER_NAME,
	INSTAGRAM_DIRECT_MAX_SECONDS,
	MemoryVault,
	type PublishError,
	Publisher,
	type PublishRequest,
	probeDuration,
	problems,
	review,
} from "../index.ts";
import { withUploadSnapshot } from "../upload-file.ts";
import {
	CANARY,
	type FakeServer,
	startFakePlatforms,
} from "./fake-platform-server.ts";

let fake: FakeServer;
const dirs: string[] = [];
afterEach(() => {
	fake?.stop();
	for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function setup(
	modes: Parameters<typeof startFakePlatforms>[0] = {},
	seconds: number | undefined = 80.8,
	fetcher?: typeof fetch,
) {
	fake = startFakePlatforms(modes);
	const dir = mkdtempSync(join(tmpdir(), "fishcut-drive-"));
	dirs.push(dir);
	const env = {
		FISHCUT_API_FAKE_ONLY: "1",
		FISHCUT_API_BASE_YOUTUBE: fake.url,
		FISHCUT_API_BASE_INSTAGRAM: fake.url,
		FISHCUT_API_BASE_TIKTOK: fake.url,
		FISHCUT_API_BASE_DRIVE: fake.url,
		FISHCUT_KEYCHAIN_SERVICE: "fishcut-test-nothing-uses-this",
		FISHCUT_YOUTUBE_CLIENT_ID: "1234-abcd.apps.googleusercontent.com",
		FISHCUT_YOUTUBE_CLIENT_SECRET: CANARY.ytSecret,
		FISHCUT_INSTAGRAM_APP_ID: "123456789",
		FISHCUT_INSTAGRAM_CONFIG_ID: "987654321",
		FISHCUT_INSTAGRAM_APP_SECRET: CANARY.igSecret,
	} as NodeJS.ProcessEnv;
	const vault = new MemoryVault();
	const publisher = new Publisher({
		dir: join(dir, "publishing"),
		vault,
		env,
		fetch: fetcher,
		poll: { interval: 0, attempts: 5 },
		wait: async () => {},
		notReadyWait: 0,
		probeDuration: async () => seconds,
	});
	return { dir, vault, publisher };
}

async function until<T>(f: () => T | undefined): Promise<T> {
	for (let i = 0; i < 200; i++) {
		const v = f();
		if (v) return v;
		await Bun.sleep(10);
	}
	throw new Error("timed out");
}

async function connectDrive(p: Publisher) {
	const c = await p.startConnectDrive();
	const hop = await fetch(c.authorizeUrl, { redirect: "manual" });
	await fetch(hop.headers.get("location") ?? "");
	return until(() =>
		p.connection(c.id)?.status === "waiting" ? undefined : p.connection(c.id),
	);
}

async function connectInstagram(p: Publisher): Promise<Channel> {
	const c = await p.startConnect("instagram");
	const state = new URL(c.authorizeUrl).searchParams.get("state") ?? "";
	const done = await p.completeInstagram(
		c.id,
		`https://www.facebook.com/connect/login_success.html#access_token=${CANARY.igUser}&state=${state}`,
	);
	return p.store.channel(done.channel?.id ?? "") as Channel;
}

function video(dir: string, bytes = 5000): string {
	const path = join(dir, "render.mp4");
	writeFileSync(
		path,
		new Uint8Array(bytes).map((_, i) => i % 251),
	);
	return path;
}

const request = (channel: Channel): PublishRequest => ({
	channel,
	copy: { title: "A reel", description: "Words.", tags: [], pinnedComment: "" },
	privacy: "public",
	madeForKids: false,
	containsSyntheticMedia: false,
});

const errorOf = async (run: () => Promise<unknown>): Promise<PublishError> => {
	try {
		await run();
	} catch (e) {
		return e as PublishError;
	}
	throw new Error("expected a PublishError");
};

function filesOf(dir: string): string[] {
	const out: string[] = [];
	for (const name of readdirSync(dir)) {
		const p = join(dir, name);
		if (statSync(p).isDirectory()) out.push(...filesOf(p));
		else out.push(readFileSync(p, "utf8"));
	}
	return out;
}

describe("Drive connection", () => {
	test("PKCE sign-in; the token is only in the vault, the account in the state file", async () => {
		const { publisher, vault, dir } = setup();
		expect(publisher.driveView()).toMatchObject({
			connected: false,
			folder: DRIVE_FOLDER_NAME,
			configured: true,
		});
		const done = await connectDrive(publisher);
		expect(done.status).toBe("connected");
		expect(done.drive?.account).toEqual({
			email: "me@example.com",
			name: "Drive Person",
		});
		expect(vault.items.size).toBe(1);
		expect(vault.has(DRIVE_ACCOUNT)).toBe(true);
		expect(publisher.driveView()).toMatchObject({
			connected: true,
			account: { email: "me@example.com" },
		});
		for (const text of filesOf(join(dir, "publishing"))) {
			expect(text).not.toContain(CANARY.driveRefresh);
			expect(text).not.toContain(CANARY.driveAccess);
		}
		expect(JSON.stringify(done)).not.toContain(CANARY.driveRefresh);
	});

	test("a sign-in without the Drive scope is refused and nothing is saved", async () => {
		const { publisher, vault } = setup({ driveScope: "missing" });
		const done = await connectDrive(publisher);
		expect(done.status).toBe("failed");
		expect(done.error?.code).toBe("scope_missing");
		expect(vault.items.size).toBe(0);
		expect(publisher.driveView().connected).toBe(false);
	});

	test("disconnecting deletes the token and does not call Google's revoke", async () => {
		const { publisher, vault } = setup();
		await connectDrive(publisher);
		const r = publisher.disconnectDrive();
		expect(r.disconnected).toBe(true);
		expect(vault.items.size).toBe(0);
		expect(publisher.driveView().connected).toBe(false);
		expect(publisher.store.state().drive).toBeUndefined();
		expect(fake.state.revoked).toEqual([]);
	});
});

describe("review of an Instagram reel", () => {
	const channel: Channel = {
		id: "ch_x",
		platform: "instagram",
		name: "IG",
		createdAt: "2026-11-20T00:00:00Z",
	};
	const file = (durationSeconds?: number) => ({
		name: "r.mp4",
		bytes: 10,
		sha256: "a".repeat(64),
		...(durationSeconds !== undefined ? { durationSeconds } : {}),
	});

	test("the direct limit is one constant, 50 s passes and a hair over does not", () => {
		expect(INSTAGRAM_DIRECT_MAX_SECONDS).toBe(50);
		const req = request(channel);
		expect(problems(req, file(50))).toEqual([]);
		expect(problems(req, file(45))).toEqual([]);
		const over = problems(req, file(50.01));
		expect(over).toHaveLength(1);
		expect(over[0]).toContain("50 s");
		expect(over[0]).toContain("Google Drive");
		expect(over[0]).toContain("#1591");
	});

	test("with Drive connected, or with an unknown length, a long reel is not a problem", () => {
		const req = request(channel);
		expect(problems(req, file(80.8), { drive: true })).toEqual([]);
		expect(problems(req, file(undefined))).toEqual([]);
		const other = { ...channel, platform: "youtube" as const };
		expect(problems(request(other), file(300))).toEqual([]);
	});

	test("the review shows length and path, and the path is part of the approval", () => {
		const req = request(channel);
		const direct = review(req, file(30));
		const drive = review(req, file(30), { drive: true });
		expect(direct.delivery).toBe("direct");
		expect(drive.delivery).toBe("drive");
		expect(direct.hash).not.toBe(drive.hash);
		expect(direct.lines.join("\n")).toContain("length: 30 s");
		expect(direct.lines.join("\n")).toContain("direct to Instagram");
		expect(drive.lines.join("\n")).toContain("through Google Drive");
		expect(review(req, file(undefined)).lines.join("\n")).toContain(
			"length: unknown",
		);
		const yt = review(request({ ...channel, platform: "youtube" }), file(30));
		expect(yt.delivery).toBeNull();
		expect(yt.lines.join("\n")).not.toContain("upload:");
	});

	test.skipIf(ffmpegMissing() !== undefined)(
		"the length comes from the pinned ffprobe",
		async () => {
			const dir = mkdtempSync(join(tmpdir(), "fishcut-drive-probe-"));
			dirs.push(dir);
			const out = join(dir, "t.mp4");
			const made = Bun.spawnSync([
				FFMPEG,
				"-v",
				"error",
				"-f",
				"lavfi",
				"-i",
				"color=c=black:s=64x64:d=2:r=25",
				"-pix_fmt",
				"yuv420p",
				out,
			]);
			expect(made.exitCode).toBe(0);
			const n = await probeDuration(out);
			expect(n).toBeGreaterThan(1.9);
			expect(n).toBeLessThan(2.2);
			await withUploadSnapshot(out, undefined, async (file, bytes) => {
				expect(file.durationSeconds).toBe(n);
				expect(Buffer.from(await bytes.read(0, file.bytes))).toEqual(
					readFileSync(out),
				);
			});
			expect(await probeDuration(join(dir, "missing.mp4"))).toBeUndefined();
		},
	);
});

describe("Instagram through Google Drive", () => {
	test.each(["direct", "drive"] as const)(
		"cancel at Instagram container creation uses the %s transfer boundary",
		async (delivery) => {
			const abort = new AbortController();
			const { publisher, dir } = setup({}, 10, (async (input, init) => {
				const result = await fetch(input, init);
				const url = new URL(
					input instanceof Request ? input.url : String(input),
				);
				if (url.pathname.endsWith("/media") && init?.method === "POST")
					abort.abort();
				return result;
			}) as typeof fetch);
			if (delivery === "drive") await connectDrive(publisher);
			const req = request(await connectInstagram(publisher));
			const path = video(dir);
			const { review } = await publisher.review(req, path);
			const upload = () => publisher.upload(req, path, review.hash);
			const canceled = publisher.upload(req, path, review.hash, {
				project: "",
				signal: abort.signal,
			});
			if (delivery === "drive") {
				expect((await canceled).status).toBe("uncertain");
				await expect(upload()).rejects.toMatchObject({ code: "duplicate" });
			} else {
				await expect(canceled).rejects.toMatchObject({ code: "canceled" });
				expect((await upload()).status).toBe("complete");
			}
		},
	);

	test("an 80 s reel: file in the folder, shared, container by address, one publish, no direct upload", async () => {
		const { publisher, dir } = setup();
		await connectDrive(publisher);
		const channel = await connectInstagram(publisher);
		const path = video(dir);
		const req = request(channel);
		const { review: r } = await publisher.review(req, path);
		expect(r.delivery).toBe("drive");
		expect(r.problems).toEqual([]);
		const record = await publisher.upload(req, path, r.hash);
		expect(record).toMatchObject({
			status: "complete",
			postId: "1800001",
			driveFileId: "driveFile0001",
		});
		expect(fake.state.igPublishCalls).toBe(1);
		expect(fake.state.igReceived).toBe(0);
		expect(fake.log.some((l) => l.includes("/rupload/"))).toBe(false);
		const stored = fake.state.driveFiles.get("driveFile0001");
		expect(stored).toMatchObject({
			name: "render.mp4",
			bytes: 5000,
			parents: ["driveFolder0001"],
		});
		expect(stored?.shared).toBe(true);
		// Instagram got the address measured to work, not the virus-scan one
		expect(fake.state.igVideoUrls).toEqual([
			`${fake.url}/drive-download?id=driveFile0001&export=download&confirm=t`,
		]);
		// the permission is set before the container is made
		const perm = fake.log.findIndex((l) => l.endsWith("/permissions"));
		const container = fake.log.indexOf("POST /graph/17841400000000001/media");
		expect(perm).toBeGreaterThan(-1);
		expect(perm).toBeLessThan(container);
		// no token anywhere
		const text =
			JSON.stringify(record) + filesOf(join(dir, "publishing")).join();
		for (const t of [CANARY.driveAccess, CANARY.driveRefresh, CANARY.igPage])
			expect(text).not.toContain(t);
	});

	test("a failure after the Drive copy leaves no claim; the retry reuses the file and shares it again", async () => {
		const { publisher, dir } = setup({ igContainer: "error" });
		await connectDrive(publisher);
		const channel = await connectInstagram(publisher);
		const path = video(dir);
		const req = request(channel);
		const { review: r } = await publisher.review(req, path);
		const failed = await errorOf(() => publisher.upload(req, path, r.hash));
		expect(failed.code).toBe("upload_failed");
		expect(failed.message).toContain("Error: Media upload has failed");
		expect(fake.state.igPublishCalls).toBe(0);
		const [recordOne] = publisher.store.records();
		expect(recordOne?.status).toBe("failed");
		expect(fake.state.driveSessions).toBe(1);
		// the container's end is fine now
		fake.modes.igContainer = "ok";
		const again = await publisher.upload(req, path, r.hash);
		expect(again.status).toBe("complete");
		expect(fake.state.driveSessions).toBe(1);
		expect(fake.state.driveFiles.size).toBe(1);
		expect(fake.state.drivePermissionCalls).toBe(2);
		expect(fake.state.driveFolderCreates).toBe(1);
		expect(fake.state.igPublishCalls).toBe(1);
	});

	test.each(["missing", "different"] as const)(
		"a Drive copy with a %s service checksum keeps its bytes and is not shared",
		async (checksum) => {
			const { publisher, dir } = setup();
			await connectDrive(publisher);
			const channel = await connectInstagram(publisher);
			const path = video(dir);
			const req = request(channel);
			const { file, review: r } = await publisher.review(req, path);
			const id = "previousDriveRender";
			const prior = {
				name: "previous.mp4",
				parents: ["driveFolder0001"],
				bytes: file.bytes,
				sha256: file.sha256,
				...(checksum === "different" ? { sha256Checksum: "0".repeat(64) } : {}),
				shared: false,
			};
			fake.state.driveFiles.set(id, { ...prior });
			const published = await publisher.upload(req, path, r.hash);
			expect(published.status).toBe("complete");
			expect(published.driveFileId).not.toBe(id);
			expect(fake.state.driveSessions).toBe(1);
			expect(fake.state.driveFiles.get(id)).toEqual(prior);
			expect(
				fake.state.driveFiles.get(published.driveFileId ?? ""),
			).toMatchObject({ sha256Checksum: file.sha256, shared: true });
		},
	);

	test("a verified legacy copy on a later Drive page is reused without sharing stale candidates", async () => {
		const { publisher, dir } = setup();
		await connectDrive(publisher);
		const req = request(await connectInstagram(publisher));
		const path = video(dir);
		const { file, review: r } = await publisher.review(req, path);
		const prior = {
			name: "earlier.mp4",
			parents: ["driveFolder0001"],
			bytes: file.bytes,
			sha256: file.sha256,
			shared: false,
		};
		for (let i = 0; i < 10; i++)
			fake.state.driveFiles.set(`staleCandidate${i}`, {
				...prior,
				sha256Checksum: "0".repeat(64),
			});
		const id = "verifiedLegacyFile";
		fake.state.driveFiles.set(id, { ...prior, sha256Checksum: file.sha256 });
		const published = await publisher.upload(req, path, r.hash);
		expect(published.driveFileId).toBe(id);
		expect(fake.state.driveSessions).toBe(0);
		expect(
			[...fake.state.driveFiles]
				.filter(([, file]) => file.shared)
				.map(([key]) => key),
		).toEqual([id]);
	});

	test("a repeated Drive page token stops before upload or sharing", async () => {
		const { publisher, dir } = setup({ drivePageToken: "repeated" });
		await connectDrive(publisher);
		const req = request(await connectInstagram(publisher));
		const path = video(dir);
		const { review: r } = await publisher.review(req, path);
		await expect(publisher.upload(req, path, r.hash)).rejects.toMatchObject({
			code: "drive_failed",
		});
		expect(fake.state.driveSessions).toBe(0);
		expect(fake.state.drivePermissionCalls).toBe(0);
		expect(fake.state.igVideoUrls).toEqual([]);
	});

	test("a Drive that answers the permission call but keeps the file private ends as a refused container, not a publish", async () => {
		const { publisher, dir } = setup({ drivePermission: "ignored" });
		await connectDrive(publisher);
		const channel = await connectInstagram(publisher);
		const path = video(dir);
		const req = request(channel);
		const { review: r } = await publisher.review(req, path);
		const e = await errorOf(() => publisher.upload(req, path, r.hash));
		expect(e.code).toBe("upload_failed");
		expect(fake.state.igPublishCalls).toBe(0);
		expect(publisher.store.records()[0]?.status).toBe("failed");
	});

	test("a Drive failure is not a send: failed record, claim released, nothing at Instagram", async () => {
		const { publisher, dir } = setup({ driveUpload: "fail" });
		await connectDrive(publisher);
		const channel = await connectInstagram(publisher);
		const path = video(dir);
		const req = request(channel);
		const { review: r } = await publisher.review(req, path);
		const e = await errorOf(() => publisher.upload(req, path, r.hash));
		expect(e.code).toBe("service_error");
		expect(publisher.store.records()[0]?.status).toBe("failed");
		expect(
			fake.log.some((l) => l.includes("/graph/17841400000000001/media")),
		).toBe(false);
		fake.modes.driveUpload = "ok";
		const again = await publisher.upload(req, path, r.hash);
		expect(again.status).toBe("complete");
	});

	test("connecting or disconnecting Drive between review and upload needs a new review", async () => {
		const { publisher, dir } = setup();
		const channel = await connectInstagram(publisher);
		const path = video(dir, 3000);
		const req = request(channel);
		const { review: r } = await publisher.review(req, path);
		expect(r.delivery).toBe("direct");
		await connectDrive(publisher);
		const e = await errorOf(() => publisher.upload(req, path, r.hash));
		expect(e.code).toBe("approval_mismatch");
	});
});

describe("Instagram container refusals", () => {
	// ecc2604b6 (#1591): a short service sentence is usable alone, but a document URL prevents it from being displayed.
	test("embedding a reference URL in an otherwise readable service message suppresses that message", () => {
		for (const status of [
			"Processing unavailable",
			"Invalid video",
			"Video (error 3)",
		]) {
			expect(rejectionWords(status, "text", [])).toBe(status);
			for (const reference of [
				"https://example.test/video",
				"https://example.test/help/3",
			]) {
				for (const text of [
					`${reference} ${status}`,
					`${status}: ${reference}`,
				])
					expect(rejectionWords(text, "text", [])).toBeUndefined();
			}
		}
	});
	// 2248a5b81, 5675d041f: a refusal to create a container keeps its numerical reason and publishes nothing on either route.
	for (const route of ["direct", "drive"] as const) {
		test.each(["restricted", "restricted_echo", "other"] as const)(
			`fake ${route} container rejects %s`,
			async (mode) => {
				const { publisher, dir } = setup(
					{ igContainerCreate: mode },
					route === "drive" ? 80 : 30,
				);
				if (route === "drive") await connectDrive(publisher);
				const req = request(await connectInstagram(publisher));
				const path = video(dir);
				const { review } = await publisher.review(req, path);
				const err = await errorOf(() =>
					publisher.upload(req, path, review.hash),
				);
				const restricted = mode !== "other";
				const code = restricted ? "account_restricted" : "upload_not_started";
				expect(err.code).toBe(code);
				expect(err.message).toContain(
					restricted ? "code 25, subcode 2207050" : "code 100, subcode 2207023",
				);
				expect(err.message).not.toContain(CANARY.igPage);
				expect(publisher.store.records()).toHaveLength(1);
				expect(publisher.store.records()[0]).toMatchObject({
					status: "failed",
					error: { code },
				});
				expect(fake.state.igPublishCalls).toBe(0);
			},
		);
	}
});

describe("Instagram direct upload without Drive", () => {
	test("a reel over the limit is refused before anything is sent", async () => {
		const { publisher, dir } = setup();
		const channel = await connectInstagram(publisher);
		const path = video(dir);
		const req = request(channel);
		const { review: r } = await publisher.review(req, path);
		expect(r.problems).toHaveLength(1);
		const e = await errorOf(() => publisher.upload(req, path, r.hash));
		expect(e.code).toBe("bad_params");
		expect(e.message).toContain("Google Drive");
		expect(
			fake.log.some((l) => l.includes("/graph/17841400000000001/media")),
		).toBe(false);
	});

	test("a reel within the limit still goes the direct way", async () => {
		const { publisher, dir } = setup({}, 30);
		const channel = await connectInstagram(publisher);
		const path = video(dir, 4000);
		const req = request(channel);
		const { review: r } = await publisher.review(req, path);
		const record = await publisher.upload(req, path, r.hash);
		expect(record.status).toBe("complete");
		expect(fake.state.igReceived).toBe(4000);
		expect(record.driveFileId).toBeUndefined();
	});

	test("the rejection type from rupload is in the message; a token echoed in it is not", async () => {
		const a = setup({ igRupload: "processing_failed" }, 30);
		const channel = await connectInstagram(a.publisher);
		const path = video(a.dir);
		const req = request(channel);
		const { review: r } = await a.publisher.review(req, path);
		const e = await errorOf(() => a.publisher.upload(req, path, r.hash));
		expect(e.code).toBe("upload_failed");
		expect(e.message).toContain("(ProcessingFailedError)");
		expect(e.message).toContain("50 s");
		fake.stop();

		const b = setup({ igRupload: "processing_failed_echo" }, 30);
		const ch2 = await connectInstagram(b.publisher);
		const path2 = video(b.dir);
		const { review: r2 } = await b.publisher.review(request(ch2), path2);
		const e2 = await errorOf(() =>
			b.publisher.upload(request(ch2), path2, r2.hash),
		);
		expect(e2.message).not.toContain(CANARY.igPage);
		expect(e2.message).not.toContain("Bearer");
		expect(e2.message).not.toContain("ProcessingFailedError");
	});

	test("a container's ERROR text that holds an address is not shown", async () => {
		const { publisher, dir } = setup({ igContainer: "error_url" });
		await connectDrive(publisher);
		const channel = await connectInstagram(publisher);
		const path = video(dir);
		const req = request(channel);
		const { review: r } = await publisher.review(req, path);
		const e = await errorOf(() => publisher.upload(req, path, r.hash));
		expect(e.message).toContain("could not process the video");
		expect(e.message).not.toContain("example.com");
		expect(e.message).not.toContain("https");
	});

	test("a container's ERROR text is shown, but not when it echoes the token", async () => {
		const { publisher, dir } = setup({ igContainer: "error_echo" });
		await connectDrive(publisher);
		const channel = await connectInstagram(publisher);
		const path = video(dir);
		const req = request(channel);
		const { review: r } = await publisher.review(req, path);
		const e = await errorOf(() => publisher.upload(req, path, r.hash));
		expect(e.code).toBe("upload_failed");
		expect(e.message).toContain("could not process the video");
		expect(e.message).not.toContain(CANARY.igPage);
		expect(JSON.stringify(publisher.store.records())).not.toContain(
			CANARY.igPage,
		);
	});
});

// c96e06fff, 27134750d, 70b4ad8a4: the reviewed route follows the device connection; every completed reel records the actual delivery.
test("successive Drive connects and disconnects switch transport for the same Instagram channel and retain reusable files", async () => {
	const { publisher, dir } = setup({}, 30);
	const channel = await connectInstagram(publisher);
	const yt = await publisher.startConnect("youtube");
	const hop = await fetch(yt.authorizeUrl, { redirect: "manual" });
	await fetch(hop.headers.get("location") ?? "");
	const other = await until(() =>
		publisher.connection(yt.id)?.status === "connected"
			? publisher.connection(yt.id)?.channel
			: undefined,
	);
	const retained = new Set<string>();
	const states = (["private", "unlisted", "public"] as const).flatMap(
		(privacy) => [
			{ drive: false, reuse: false, privacy },
			{ drive: true, reuse: false, privacy },
			{ drive: true, reuse: true, privacy },
		],
	);
	for (const [index, { drive, reuse, privacy }] of states.entries()) {
		if (drive && !publisher.driveConnected())
			expect((await connectDrive(publisher)).status).toBe("connected");
		else if (!drive && publisher.driveConnected())
			expect(publisher.disconnectDrive().disconnected).toBe(true);
		expect(publisher.driveView().connected).toBe(drive);
		expect(publisher.channels().find((c) => c.id === other.id)?.connected).toBe(
			true,
		);
		// The fake reuses one container id; start the next render with that container still processing.
		fake.state.igPublished = false;
		const bytes = 3021 + index;
		const path = video(dir, bytes);
		const sha = createHash("sha256").update(readFileSync(path)).digest("hex");
		// Another workstation may already have copied this render to the shared folder.
		if (reuse) {
			const prior = `existingDriveFile${index}`;
			fake.state.driveFiles.set(prior, {
				name: "earlier-render.mp4",
				parents: ["driveFolder0001"],
				bytes,
				sha256: sha,
				sha256Checksum: sha,
				shared: true,
			});
			retained.add(prior);
		}
		const sessions = fake.state.driveSessions,
			directBytes = fake.state.igReceived,
			addresses = fake.state.igVideoUrls.length;
		const req = { ...request(channel), privacy };
		const { review } = await publisher.review(req, path);
		expect(review.delivery).toBe(drive ? "drive" : "direct");
		expect(review.problems).toEqual([]);
		const result = await publisher.upload(req, path, review.hash);
		expect(result).toMatchObject({
			channelId: channel.id,
			privacy: "public",
			status: "complete",
		});
		expect(
			publisher.store.records().find((r) => r.id === result.id)?.privacy,
		).toBe("public");
		expect(fake.state.igContainers.at(-1)?.media_type).toBe("REELS");
		expect(fake.state.igPublishCalls).toBe(index + 1);
		expect(fake.state.igReceived - directBytes).toBe(drive ? 0 : bytes);
		expect(fake.state.driveSessions - sessions).toBe(drive && !reuse ? 1 : 0);
		expect(fake.state.igVideoUrls.length - addresses).toBe(drive ? 1 : 0);
		if (drive) {
			const id = result.driveFileId;
			expect(id).toBeDefined();
			if (!id) throw Error("completed Drive delivery has no file id");
			expect(fake.state.driveFiles.get(id)).toMatchObject({
				bytes,
				sha256: sha,
				sha256Checksum: sha,
				shared: true,
			});
			expect(
				new URL(fake.state.igVideoUrls.at(-1) ?? "").searchParams.get("id"),
			).toBe(id);
			if (reuse) expect(id).toBe(`existingDriveFile${index}`);
			retained.add(id);
		} else expect(result.driveFileId).toBeUndefined();
		expect(new Set(fake.state.driveFiles.keys())).toEqual(retained);
	}
});
