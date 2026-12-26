// What each service client says when it is refused, gets no answer, or gets one it cannot read (#2223). The answers come from
// a stub on an address of this machine: no service is called. Every case also checks that no credential and none of the
// service's own sentences leave.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Drive } from "../drive.ts";
import { failureOf } from "../failure.ts";
import { AuthRelay } from "../relay.ts";
import { PublishingStore } from "../store.ts";
import { TikTok } from "../tiktok.ts";
import { type Payload, PublishError } from "../types.ts";
import { YouTube } from "../youtube.ts";

const BASE = "http://127.0.0.1:9";
const TOKEN = "test-access-CANARY-9001";
const UPLOAD = `${BASE}/put?upload_token=test-upload-CANARY-9002`;
const SENTENCE = `the service's own sentence with ${TOKEN}`;
const env = {
	FISHCUT_API_FAKE_ONLY: "1",
	FISHCUT_API_BASE_YOUTUBE: BASE,
	FISHCUT_API_BASE_TIKTOK: BASE,
	FISHCUT_API_BASE_DRIVE: BASE,
} as NodeJS.ProcessEnv;
const data: Payload = {
	size: 12,
	read: async (start: number, length: number) =>
		new Uint8Array(12).slice(start, start + length),
} as unknown as Payload;

type Reply =
	| { status?: number; body?: unknown; headers?: Record<string, string> }
	| "silent";
/** A `fetch` that gives each request the next reply (the last one again after that). */
const stub = (...replies: Reply[]) => {
	let n = 0;
	return (async () => {
		const r = replies[Math.min(n++, replies.length - 1)] as Reply;
		if (r === "silent")
			throw Object.assign(new TypeError(`no connection to ${UPLOAD}`), {
				code: "ECONNRESET",
			});
		return new Response(
			typeof r.body === "string" ? r.body : JSON.stringify(r.body ?? {}),
			{ status: r.status ?? 200, headers: r.headers },
		);
	}) as unknown as typeof fetch;
};
const errorOf = async (work: Promise<unknown>): Promise<PublishError> => {
	const e = await work.then(
		() => undefined,
		(error) => error,
	);
	expect(e).toBeInstanceOf(PublishError);
	const said = `${e.message} ${JSON.stringify(e.failure)}`;
	expect(said).not.toContain("CANARY");
	expect(said).not.toContain("own sentence");
	return e;
};
const google = (reason: string) => ({
	error: { message: SENTENCE, errors: [{ reason, message: SENTENCE }] },
});

describe("YouTube upload", () => {
	const upload = (...replies: Reply[]) =>
		errorOf(
			new YouTube({ clientId: "id" }, { env, fetch: stub(...replies) }).upload(
				TOKEN,
				{
					title: "t",
					description: "d",
					tags: [],
					categoryId: "22",
					privacyStatus: "private",
					madeForKids: false,
					containsSyntheticMedia: false,
				},
				data,
				() => {},
			),
		);
	const started: Reply = { headers: { location: UPLOAD } };

	for (const [status, reason, code, words, why, retry] of [
		[
			400,
			"uploadLimitExceeded",
			"upload_not_started",
			"number of videos",
			"refused",
			"later",
		],
		[
			400,
			"invalidTitle",
			"upload_not_started",
			"title",
			"refused",
			"after_fix",
		],
		[403, "quotaExceeded", "quota", "daily quota", "refused", "later"],
		[
			403,
			"rateLimitExceeded",
			"quota",
			"too many requests",
			"refused",
			"later",
		],
		[
			403,
			"insufficientPermissions",
			"scope_missing",
			"permission",
			"refused",
			"after_fix",
		],
		[
			400,
			"somethingNew",
			"upload_not_started",
			"no documented meaning",
			"unmapped",
			"cause_unknown",
		],
	] as const)
		test(`start refused with ${reason}`, async () => {
			const e = await upload({ status, body: google(reason) });
			expect(e.code).toBe(code);
			expect(e.message).toContain(words);
			expect(e.message).toContain(reason);
			expect(e.failure).toMatchObject({
				step: "start",
				why,
				retry,
				published: "no",
				service: { name: "YouTube", httpStatus: status, reason },
			});
		});

	test("start without an answer, and a refusal while the file goes: only the second may have left a video", async () => {
		const silent = await upload("silent");
		expect(silent.code).toBe("upload_not_started");
		expect(silent.failure).toMatchObject({ why: "no_answer", published: "no" });
		expect(silent.message).toContain("ECONNRESET");
		const late = await upload(started, {
			status: 400,
			body: google("uploadLimitExceeded"),
		});
		expect(late).toMatchObject({ code: "upload_uncertain", uncertain: true });
		expect(late.message).toContain("uploadLimitExceeded");
		expect(late.failure).toMatchObject({
			step: "transfer",
			why: "refused",
			published: "unknown",
		});
		const broken = await upload(started, "silent");
		expect(broken.failure).toMatchObject({
			why: "no_answer",
			service: { network: "ECONNRESET" },
		});
		expect((await upload(started, { status: 503 })).failure).toMatchObject({
			why: "service_failed",
			service: { httpStatus: 503 },
		});
		expect((await upload(started, { body: "<html>" })).failure?.why).toBe(
			"unreadable",
		);
	});
});

describe("TikTok upload", () => {
	const upload = (...replies: Reply[]) =>
		errorOf(
			new TikTok(
				{ clientKey: "k", clientSecret: "test-secret-CANARY-9003" },
				{
					env,
					fetch: stub(...replies),
					poll: { interval: 0, attempts: 2 },
					wait: async () => {},
				},
			).inbox(TOKEN, data, () => {}),
		);
	const ok = (body: object): Reply => ({
		body: { error: { code: "ok" }, data: body },
	});
	const refused = (code: string, status = 403): Reply => ({
		status,
		body: { error: { code, message: SENTENCE, log_id: "20261216LOGID01" } },
	});
	const init = ok({ publish_id: "p1", upload_url: UPLOAD });
	const sent: Reply = { status: 201 };

	test("a refusal to start says TikTok's word, its meaning and the log id", async () => {
		const e = await upload(refused("spam_risk_too_many_pending_share"));
		expect(e.code).toBe("upload_not_started");
		expect(e.message).toContain("5 drafts");
		expect(e.failure).toMatchObject({
			step: "start",
			why: "refused",
			service: {
				httpStatus: 403,
				reason: "spam_risk_too_many_pending_share",
				traceId: "20261216LOGID01",
			},
		});
		const odd = await upload(refused("a_new_word"));
		expect(odd.message).toContain("a_new_word");
		expect(odd.failure?.why).toBe("unmapped");
	});

	test("FAILED says the documented reason; an undocumented one is shown as it is", async () => {
		const e = await upload(
			init,
			sent,
			ok({ status: "FAILED", fail_reason: "frame_rate_check_failed" }),
		);
		expect(e.message).toContain("frame rate");
		expect(e.failure).toMatchObject({
			step: "processing",
			published: "no",
			check: { state: "FAILED" },
		});
		const odd = await upload(
			init,
			sent,
			ok({ status: "FAILED", fail_reason: "a_new_word" }),
		);
		expect(odd.message).toContain("a_new_word");
		expect(odd.failure?.why).toBe("unmapped");
	});

	test("a status that never ends, or cannot be read, is uncertain and says which", async () => {
		const going = await upload(init, sent, ok({ status: "PROCESSING_UPLOAD" }));
		expect(going.uncertain).toBe(true);
		expect(going.message).toContain("PROCESSING_UPLOAD");
		expect(going.failure?.check).toEqual({ state: "PROCESSING_UPLOAD" });
		const unreadable = await upload(init, sent, {
			status: 500,
			body: "<html>",
		});
		expect(unreadable.uncertain).toBe(true);
		expect(unreadable.message).toContain("status check failed");
		expect(unreadable.failure?.check?.service?.httpStatus).toBe(500);
	});

	test("a refused token request names TikTok's word and does not claim that the connection expired", async () => {
		const client = (reply: Reply) =>
			errorOf(
				new TikTok(
					{ clientKey: "k", clientSecret: "test-secret-CANARY-9003" },
					{ env, fetch: stub(reply) },
				).refresh("test-refresh-CANARY-9004"),
			);
		const odd = await client({
			status: 400,
			body: { error: "invalid_request", error_description: SENTENCE },
		});
		expect(odd.code).toBe("token_rejected");
		expect(odd.message).toContain("invalid_request");
		expect(odd.message).not.toContain("expired");
		const ended = await client({
			status: 400,
			body: { error: "invalid_grant" },
		});
		expect(ended.message).toContain("expired");
		expect((await client({ status: 502, body: "<html>" })).code).toBe(
			"service_error",
		);
	});
});

describe("Google Drive, the relay and the stored files", () => {
	const dirs: string[] = [];
	afterEach(() => {
		for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
	});

	test("Drive names what stopped it and that nothing reached the channel", async () => {
		const drive = (reply: Reply) =>
			errorOf(
				new Drive({ clientId: "id" }, { env, fetch: stub(reply) }).upload(
					TOKEN,
					{ folderId: "folder-0001", name: "a.mp4", sha256: "a".repeat(64) },
					data,
					() => {},
				),
			);
		const full = await drive({
			status: 403,
			body: google("storageQuotaExceeded"),
		});
		expect(full).toMatchObject({ code: "drive_full" });
		expect(full.message).toContain("nothing was sent to the channel");
		const domain = await drive({ status: 403, body: google("domainPolicy") });
		expect(domain).toMatchObject({ code: "refused" });
		expect(domain.message).toContain("Workspace");
		const silent = await drive("silent");
		expect(silent.message).toContain("did not answer (ECONNRESET)");
	});

	test("the relay: no answer, a failure and a body that is not its own are three things", async () => {
		const relay = (reply: Reply) =>
			errorOf(
				new AuthRelay(BASE, { env, fetch: stub(reply) }).post(
					"tiktok",
					"refresh",
					{},
				),
			);
		const silent = await relay("silent");
		const down = await relay({ status: 502, body: "<html>" });
		const odd = await relay({ status: 200, body: "<html>" });
		for (const e of [silent, down, odd]) {
			expect(e.code).toBe("relay_unreachable");
			expect(e.message).toContain("your own app client");
		}
		expect(silent.message).toContain("did not answer (ECONNRESET)");
		expect(down.message).toContain("HTTP 502");
		expect(down.message).not.toContain("did not answer");
		expect(odd.message).toContain("could not be read");
	});

	test("a damaged file and one that may not be opened are told apart, without the path or the text", () => {
		const dir = mkdtempSync(join(tmpdir(), "fishcut-store-failure-"));
		dirs.push(dir);
		const store = new PublishingStore(dir);
		writeFileSync(join(dir, "state.json"), `{"secret": "test-CANARY-9005`);
		try {
			store.state();
			throw new Error("the damaged file was read");
		} catch (error) {
			const e = error as PublishError;
			expect(e.code).toBe("storage_unavailable");
			expect(e.message).toContain("SyntaxError");
			expect(e.message).not.toContain("CANARY");
			expect(e.message).not.toContain(dir);
			expect(failureOf(e, { step: "check", published: "no" })).toMatchObject({
				step: "storage",
				why: "local",
			});
		}
	});
});
