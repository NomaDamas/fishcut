// What a failed publish says (#2223): the step, why, whether anything was published, whether to send again, and the
// service's numbers, in the error, the stored record and the labeled lines. Everything runs against the fake server; the
// numbers without a meaning are made up here (`code 99`, `subcode 2207999`), not ones Meta is known to answer.
import { afterEach, describe, expect, test } from "bun:test";
import {
	mkdirSync,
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
	type Channel,
	failureLines,
	failureOf,
	MemoryVault,
	PublishError,
	Publisher,
	type PublishRequest,
	readFailure,
} from "../index.ts";
import { metaMeaning } from "../instagram-errors.ts";
import { saveCredentials } from "../vault.ts";
import {
	CANARY,
	type FakeServer,
	startFakePlatforms,
} from "./fake-platform-server.ts";

const TRACE = "AFakeTraceIdForTests01";
let fake: FakeServer;
const dirs: string[] = [];
afterEach(() => {
	fake?.stop();
	for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function setup(
	modes: Parameters<typeof startFakePlatforms>[0] = {},
	wrap?: (real: typeof fetch) => typeof fetch,
) {
	fake = startFakePlatforms(modes);
	const dir = mkdtempSync(join(tmpdir(), "fishcut-failure-"));
	dirs.push(dir);
	const vault = new MemoryVault();
	const publisher = new Publisher({
		dir: join(dir, "publishing"),
		vault,
		env: {
			FISHCUT_API_FAKE_ONLY: "1",
			FISHCUT_API_BASE_YOUTUBE: fake.url,
			FISHCUT_API_BASE_INSTAGRAM: fake.url,
			FISHCUT_API_BASE_TIKTOK: fake.url,
			FISHCUT_YOUTUBE_CLIENT_ID: "1234-abcd.apps.googleusercontent.com",
			FISHCUT_YOUTUBE_CLIENT_SECRET: CANARY.ytSecret,
			FISHCUT_INSTAGRAM_APP_ID: "123456789",
			FISHCUT_INSTAGRAM_CONFIG_ID: "987654321",
			FISHCUT_INSTAGRAM_APP_SECRET: CANARY.igSecret,
			FISHCUT_TIKTOK_CLIENT_KEY: "tt-key-1",
			FISHCUT_TIKTOK_CLIENT_SECRET: CANARY.ttSecret,
		} as NodeJS.ProcessEnv,
		...(wrap ? { fetch: wrap(fetch) } : {}),
		poll: { interval: 0, attempts: 4 },
		wait: async () => {},
		notReadyWait: 0,
	});
	const path = join(dir, "short.mp4");
	writeFileSync(path, new Uint8Array(3000).fill(7));
	return { dir, vault, publisher, path };
}

/** A saved channel with its credential, without going through a sign-in. */
function channelOf(
	{ publisher, vault }: ReturnType<typeof setup>,
	platform: "youtube" | "instagram" | "tiktok",
): Channel {
	const id = `ch_${platform}`;
	const account = {
		youtube: "UC_FAKE_CHANNEL",
		instagram: "17841400000000001",
		tiktok: "tt-open-id-1",
	}[platform];
	const channel = {
		id,
		platform,
		name: platform,
		account: { id: account, title: platform },
		connectedAt: new Date().toISOString(),
	} as unknown as Channel;
	saveCredentials(
		vault,
		id,
		platform === "instagram"
			? {
					platform,
					channelId: account,
					pageId: "1",
					pageToken: CANARY.igPage,
					app: "own",
				}
			: platform === "youtube"
				? {
						platform,
						channelId: account,
						refreshToken: CANARY.ytRefresh,
						app: "own",
					}
				: {
						platform,
						channelId: account,
						refreshToken: CANARY.ttRefresh1,
						app: "own",
					},
	);
	publisher.store.saveChannel(channel);
	return channel;
}
const requestFor = (channel: Channel): PublishRequest => ({
	channel,
	copy: {
		title: "A test short",
		description: "Words that go out.",
		tags: [],
		pinnedComment: "",
	},
	privacy: "private",
	madeForKids: false,
	containsSyntheticMedia: false,
});

/** Sends once: the record, and the error when the send threw. */
async function send(
	s: ReturnType<typeof setup>,
	platform: "youtube" | "instagram" | "tiktok",
) {
	const request = requestFor(channelOf(s, platform));
	const { review } = await s.publisher.review(request, s.path);
	const again = () => s.publisher.upload(request, s.path, review.hash);
	const error = await again().then(
		() => undefined,
		(e) => e as PublishError,
	);
	return { error, record: s.publisher.store.records()[0], again };
}
const graphError = (
	code: number,
	subcode?: number,
	extra: object = {},
): object => ({
	error: {
		code,
		...(subcode !== undefined ? { error_subcode: subcode } : {}),
		fbtrace_id: TRACE,
		message: `echo ${CANARY.igPage}`,
		error_user_msg: `echo ${CANARY.igPage}`,
		...extra,
	},
});
const filesOf = (dir: string): string[] =>
	readdirSync(dir).flatMap((name) => {
		const p = join(dir, name);
		return statSync(p).isDirectory() ? filesOf(p) : [readFileSync(p, "utf8")];
	});
/** Drops every request to `path` without an answer, as a broken connection does. */
const silent =
	(path: string, method?: string) =>
	(real: typeof fetch): typeof fetch =>
		(async (input, init) => {
			const url = input instanceof Request ? input.url : String(input);
			if (
				new URL(url).pathname.endsWith(path) &&
				(!method || (init?.method ?? "GET") === method)
			)
				throw Object.assign(new TypeError(`unable to connect to ${url}`), {
					code: "ECONNRESET",
				});
			return real(input, init);
		}) as typeof fetch;

describe("Instagram media_publish", () => {
	for (const state of ["FINISHED", "ERROR", "EXPIRED"])
		test(`a number without a documented meaning, the container ${state}: likely unpublished, but unknown and never sent again`, async () => {
			let requests = 0;
			const s = setup(
				{
					igPublishAnswer: { status: 400, body: graphError(99, 2207999) },
					igStateAfterPublish: state,
				},
				(real) =>
					((input, init) => {
						requests++;
						return real(input, init);
					}) as typeof fetch,
			);
			const { error, record, again } = await send(s, "instagram");
			expect(error).toBeUndefined();
			expect(record).toMatchObject({
				status: "uncertain",
				error: {
					code: "upload_uncertain",
					failure: {
						step: "publish",
						why: "unmapped",
						published: "unknown",
						retry: "after_check",
						service: {
							name: "Instagram",
							httpStatus: 400,
							code: 99,
							subcode: 2207999,
							traceId: TRACE,
						},
						check: { state, likelyNotPublished: true },
					},
				},
			});
			const words = String(record?.error?.message);
			expect(words).toContain("no documented meaning");
			expect(words).toContain("Meta code 99, subcode 2207999");
			expect(words).toContain("probably nothing was published");
			expect(words).toContain("do not send it again before you checked");
			expect(words).not.toContain("no answer");
			expect(words).not.toContain("so nothing was published");
			expect(failureLines(record?.error?.failure as never, "ko")).toContain(
				"짐작: 아직 게시 전 상태라 게시되지 않았을 가능성이 크지만, 확인된 것은 아닙니다",
			);
			// the same render stays blocked, and not one request leaves, even when Meta would take it now
			fake.modes.igPublishAnswer = undefined;
			expect(requests).toBeGreaterThan(0);
			requests = 0;
			await expect(again()).rejects.toMatchObject({
				code: "duplicate",
				recordId: record?.id,
			});
			expect(requests).toBe(0);
			expect(fake.state.igPublishCalls).toBe(1);
		});

	test("the same number when the container cannot be asked: unknown, both answers kept, never sent again", async () => {
		const s = setup({
			igPublishAnswer: { status: 400, body: graphError(99, 2207999) },
			igStateAfterPublish: { status: 500, body: graphError(2) },
		});
		const { error, record, again } = await send(s, "instagram");
		expect(error).toBeUndefined();
		expect(record).toMatchObject({
			status: "uncertain",
			error: {
				code: "upload_uncertain",
				failure: {
					why: "unmapped",
					published: "unknown",
					retry: "after_check",
					service: { code: 99, subcode: 2207999 },
					check: { service: { httpStatus: 500, code: 2 } },
				},
			},
		});
		expect(record?.error?.failure?.check?.state).toBeUndefined();
		expect(record?.error?.message).toContain("state could not be read");
		expect(record?.error?.message).not.toContain("no answer");
		await expect(again()).rejects.toMatchObject({ code: "duplicate" });
		expect(fake.state.igPublishCalls).toBe(1);
	});

	test("a container still IN_PROGRESS proves nothing: unknown", async () => {
		const s = setup({
			igPublishAnswer: { status: 400, body: graphError(99, 2207999) },
			igStateAfterPublish: "IN_PROGRESS",
		});
		const { record } = await send(s, "instagram");
		expect(record?.status).toBe("uncertain");
		expect(record?.error?.failure?.check).toEqual({ state: "IN_PROGRESS" });
	});

	test("no answer is said only when none came", async () => {
		const s = setup({}, silent("/media_publish"));
		const { record } = await send(s, "instagram");
		expect(record).toMatchObject({
			status: "uncertain",
			error: {
				failure: {
					why: "no_answer",
					published: "unknown",
					service: { network: "ECONNRESET" },
					check: { state: "FINISHED" },
				},
			},
		});
		expect(record?.error?.message).toContain("no answer came (ECONNRESET)");
		expect(record?.error?.message).not.toContain("127.0.0.1");
	});

	for (const [what, answer, why] of [
		[
			"a proxy's page",
			{ status: 502, body: "<html>bad gateway</html>" },
			"service_failed",
		],
		[
			"an answer without an error number",
			{ status: 400, body: {} },
			"unreadable",
		],
		[
			"a success that cannot be read",
			{ status: 200, body: "<html>" },
			"unreadable",
		],
		["a success without an id", { status: 200, body: {} }, "unreadable"],
		[
			"a failure on Meta's side",
			{ status: 500, body: graphError(2) },
			"service_failed",
		],
		[
			"a failure Meta calls temporary",
			{ status: 400, body: graphError(99, undefined, { is_transient: true }) },
			"unmapped",
		],
	] as const)
		test(`${what} proves nothing, even with the container FINISHED: unknown, and not "no answer"`, async () => {
			const s = setup({ igPublishAnswer: answer });
			const { record } = await send(s, "instagram");
			expect(record?.status).toBe("uncertain");
			expect(record?.error?.failure).toMatchObject({
				why,
				published: "unknown",
				retry: "after_check",
			});
			expect(record?.error?.message).not.toContain("no answer");
		});

	for (const [code, subcode, words, ours] of [
		[9, 2207042, "daily limit", "upload_failed"],
		[4, 2207051, "spam", "upload_failed"],
		[25, 2207050, "restricted", "account_restricted"],
		[9007, 2207027, "not ready", "upload_failed"],
	] as const)
		test(`a documented refusal (${code}/${subcode}) says its meaning and that nothing was published`, async () => {
			const s = setup({
				igPublishAnswer: { status: 400, body: graphError(code, subcode) },
				// the number alone is the proof: the container is not needed for it
				igStateAfterPublish: { status: 500, body: {} },
			});
			const { error, record } = await send(s, "instagram");
			expect(error?.code).toBe(ours);
			expect(error?.message).toContain(words);
			expect(error?.message).toContain(String(subcode));
			expect(record).toMatchObject({
				status: "failed",
				error: { failure: { why: "refused", published: "no" } },
			});
		});

	test("a token refused at the publish call keeps its code, published nothing and frees the render", async () => {
		const s = setup({
			igPublishAnswer: { status: 401, body: graphError(190) },
		});
		const { error, record } = await send(s, "instagram");
		expect(error?.message).toContain("nothing was published");
		expect(record).toMatchObject({
			status: "failed",
			error: { failure: { retry: "after_fix", service: { code: 190 } } },
		});
	});

	test("a lost answer whose reel is found by the container but not in the list is published, with a warning instead of silence", async () => {
		// the container is made at the same path with POST: only reading the list fails
		const s = setup(
			{ igPublish: "fail_published" },
			silent("17841400000000001/media", "GET"),
		);
		const { record } = await send(s, "instagram");
		expect(record?.status).toBe("complete");
		expect(record?.warning).toMatchObject({
			code: "link_unknown",
			failure: { published: "yes", retry: "no_need", step: "confirm" },
		});
	});

	test("what Meta says did not come with a published reel is a warning on a complete record", async () => {
		const s = setup({
			igPublishAnswer: {
				status: 200,
				body: { id: "1800001", config_issue: "CAPTION_NOT_ATTACHED" },
			},
		});
		const { record } = await send(s, "instagram");
		expect(record?.status).toBe("complete");
		expect(record?.warning?.code).toBe("published_in_part");
		expect(record?.warning?.message).toContain("no caption");
	});

	test("the token reaches neither the error, the record nor the lines, though Meta's sentence does", async () => {
		const s = setup({
			igPublishAnswer: {
				status: 400,
				// a trace id that is the token itself is not a trace id
				body: graphError(99, 2207999, { fbtrace_id: CANARY.igPage }),
			},
		});
		const { error, record } = await send(s, "instagram");
		const shown = [
			String(error?.message),
			JSON.stringify(error?.failure),
			...failureLines(record?.error?.failure as never, "ko"),
			...filesOf(join(s.dir, "publishing")),
		].join("\n");
		for (const value of Object.values(CANARY))
			expect(shown).not.toContain(value);
		// the sentence stays, the token in it does not
		expect(record?.error?.failure?.service?.said).toBe("echo <redacted>");
		expect(record?.error?.failure?.service?.traceId).toBeUndefined();
	});
});

/** A refusal whose sentence names tokens in every way Meta could: ours, another one, in an address, and beside a control character. */
const LEAKY = `You cannot post now.\u001b[31m pageToken=${CANARY.igPage} {"access_token":"${CANARY.igUser}"} botToken: "other token value" see https://graph.example/v1/media?access_token=abc123&x=1 or ask a.person@example.com`;

describe("Meta's own sentence", () => {
	for (const step of ["publish", "start"] as const)
		test(`a refusal at ${step} keeps the numbers, the trace and the sentence, and no token`, async () => {
			const body = graphError(99, 2207999, {
				message: LEAKY,
				error_user_msg: undefined,
			});
			const s =
				step === "publish"
					? setup({ igPublishAnswer: { status: 400, body } })
					: setup(
							{},
							(real) =>
								(async (input, init) =>
									init?.method === "POST" &&
									new URL(String(input)).pathname.endsWith("/media")
										? Response.json(body, { status: 400 })
										: real(input, init)) as typeof fetch,
						);
			const { error, record } = await send(s, "instagram");
			const failure = record?.error?.failure;
			expect(failure).toMatchObject({
				step,
				why: "unmapped",
				// the publish call itself went out; before it, nothing can have been published
				published: step === "publish" ? "unknown" : "no",
				service: { code: 99, subcode: 2207999, traceId: TRACE },
			});
			expect(failure?.service?.said).toStartWith("You cannot post now.");
			const shown = [
				String(error?.message),
				JSON.stringify(error?.failure),
				...failureLines(failure as never, "ko"),
				...failureLines(failure as never, "en"),
				...filesOf(join(s.dir, "publishing")),
			].join("\n");
			expect(shown).toContain('it said: "You cannot post now.');
			for (const value of [
				...Object.values(CANARY),
				"other token value",
				"abc123",
				"a.person@",
				"\u001b",
			])
				expect(shown).not.toContain(value);
		});

	test("a sentence from outside (a copy of a record) is cleaned again", () => {
		const failure = readFailure({
			step: "publish",
			why: "unmapped",
			published: "no",
			retry: "cause_unknown",
			service: { code: 99, said: LEAKY + "x".repeat(500) },
		});
		expect(failure?.service?.said?.length).toBeLessThanOrEqual(300);
		expect(failure?.service?.said).not.toContain("abc123");
		expect(failure?.service?.said).not.toContain(CANARY.igPage);
	});
});

describe("Instagram before the publish call", () => {
	test("a container request without an answer is not called a refusal", async () => {
		const s = setup({}, silent("17841400000000001/media"));
		const { error, record } = await send(s, "instagram");
		expect(error?.code).toBe("upload_not_started");
		expect(error?.message).toContain("did not answer (ECONNRESET)");
		expect(error?.message).not.toContain("refused");
		expect(record?.error?.failure).toMatchObject({
			step: "start",
			why: "no_answer",
			published: "no",
		});
	});

	test("a container Meta could not process says the documented meaning of the number in its status", async () => {
		const s = setup({});
		fake.modes.igStateAfterPublish = undefined;
		const status = {
			status_code: "ERROR",
			status: "Error: Media upload has failed with error code 2207026",
		};
		const publisher = s.publisher as Publisher;
		const real = globalThis.fetch;
		globalThis.fetch = (async (input: never, init: never) =>
			new URL(String(input)).pathname === "/graph/900001"
				? Response.json(status)
				: real(input, init)) as typeof fetch;
		try {
			const { error, record } = await send({ ...s, publisher }, "instagram");
			expect(error?.message).toContain("video file is not supported");
			expect(record?.error?.failure).toMatchObject({
				step: "processing",
				published: "no",
				service: { subcode: 2207026 },
				check: { state: "ERROR" },
			});
		} finally {
			globalThis.fetch = real;
		}
	});
});

describe("the duplicate refusal", () => {
	test("names the record that blocks, its status and why", async () => {
		const s = setup({ igPublish: "fail_unpublished" });
		const { record, again } = await send(s, "instagram");
		const error = (await again().catch((e) => e)) as PublishError;
		expect(error).toMatchObject({
			code: "duplicate",
			recordId: record?.id,
		});
		expect(error.message).toContain(String(record?.id));
		expect(error.message).toContain("uncertain");
		expect(error.message).toContain("may have sent this render");
		expect(failureOf(error, { step: "check", published: "no" })).toMatchObject({
			published: "unknown",
			retry: "after_check",
		});
	});

	test("a complete record says it was already sent", async () => {
		const s = setup();
		const { record, again } = await send(s, "instagram");
		const error = (await again().catch((e) => e)) as PublishError;
		expect(error.message).toContain(`${record?.id} (complete`);
		expect(error.message).toContain("already sent this render");
	});

	test("a claim without a record, or with records that cannot be read, still refuses and says so", async () => {
		const s = setup();
		const channel = channelOf(s, "instagram");
		const request = requestFor(channel);
		const { review, file } = await s.publisher.review(request, s.path);
		expect(s.publisher.store.claim(channel.id, file.sha256)).toBe(true);
		const bare = (await s.publisher
			.upload(request, s.path, review.hash)
			.catch((e) => e)) as PublishError;
		expect(bare.code).toBe("duplicate");
		expect(bare.message).toContain("no publish record says how it ended");
		const records = join(s.publisher.store.dir, "records");
		mkdirSync(records, { recursive: true });
		writeFileSync(join(records, "pub_damaged.json"), "{");
		const damaged = (await s.publisher
			.upload(request, s.path, review.hash)
			.catch((e) => e)) as PublishError;
		expect(damaged.code).toBe("duplicate");
		expect(damaged.message).toContain("could not be read");
	});
});

describe("a stored failure", () => {
	test("a record written before #2223 loads as it is and has no failure to show", async () => {
		const s = setup();
		const old = {
			id: "pub_old000000001",
			project: "/p",
			channelId: "ch_instagram",
			platform: "instagram" as const,
			filename: "a.mp4",
			sha256: "a".repeat(64),
			bytes: 1,
			title: "t",
			privacy: "public" as const,
			status: "uncertain" as const,
			error: { code: "upload_uncertain", message: "no answer came" },
			approval: "b".repeat(64),
			createdAt: "2026-12-16T00:00:00.000Z",
		};
		s.publisher.store.saveRecord(old);
		const [loaded] = s.publisher.store.records();
		expect(loaded).toEqual(old);
		expect(readFailure(loaded?.error?.failure)).toBeUndefined();
	});

	test("what a disconnect preserves comes back with the failure", async () => {
		const s = setup({
			igPublishAnswer: { status: 400, body: graphError(99, 2207999) },
		});
		const { record } = await send(s, "instagram");
		const channel = s.publisher.store.channel("ch_instagram") as Channel;
		s.publisher.store.preserveChannelData(channel);
		expect(s.publisher.store.records()).toEqual([]);
		s.publisher.store.attachPreserved(channel);
		expect(s.publisher.store.records()[0]?.error).toEqual(
			record?.error as never,
		);
	});

	test("a failure from outside is read word by word: an odd word is left out, an odd shape is no failure", () => {
		const good = {
			step: "publish",
			why: "unmapped",
			published: "no",
			retry: "cause_unknown",
		};
		expect(
			readFailure({
				...good,
				service: {
					code: 99,
					reason: "see https://example.com/?token=1",
					traceId: "a b",
				},
				extra: "x",
			}),
		).toEqual({ ...good, service: { code: 99 } } as never);
		expect(readFailure({ ...good, published: "maybe" })).toBeUndefined();
		expect(readFailure(undefined)).toBeUndefined();
	});

	test("an unknown published state is never safe to send again, whatever the cause", () => {
		const e = new PublishError("rate_limited", "x");
		expect(failureOf(e, { step: "publish", published: "unknown" }).retry).toBe(
			"after_check",
		);
		expect(failureOf(e, { step: "publish", published: "no" }).retry).toBe(
			"later",
		);
	});
});

test("Meta's numbers: a subcode that is not documented is not explained by the code beside it", () => {
	expect(metaMeaning({ code: 9, subcode: 2207042 })?.text).toContain(
		"daily limit",
	);
	expect(metaMeaning({ code: 9, subcode: 2207999 })).toBeUndefined();
	expect(metaMeaning({ code: 4, subcode: 2207999 })).toBeUndefined();
	expect(metaMeaning({ code: 368 })?.text).toContain("policies");
	expect(metaMeaning({ code: 99 })).toBeUndefined();
	// what Meta answered for `trial_params` on one account (.agents/skills/fishcut/references/instagram-publish.md): not in its pages
	expect(metaMeaning({ code: 10, subcode: 2207081 })).toBeUndefined();
});
