// 출처 표기 in the document's language (#1726): the header and the marker follow `VideoDocument.language`, and every path
// into compose() (the `publish.review` job, the `publish.upload` job, a schedule at create time and at fire time) says
// the same words, because the approval hash covers the composed description. The real chain runs: a document file opened
// as a Project, the job types' `prepare`, the worker boundary (JSON), `requestOf`, and the Publisher's own approval check
// on a real file. No real service, no real keychain: the stand-in for the network only records that a request reached the
// service, which happens only after the approval matched.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CommandRunner, createDefaultCommands } from "@fishcut/core/commands";
import {
	createAsset,
	createDocument,
	createSegment,
	createTrack,
	serializeDocument,
} from "@fishcut/core/document";
import type { Json } from "@fishcut/core/kernel";
import { createDefaultKinds } from "@fishcut/core/kinds";
import {
	compose,
	MemoryVault,
	Publisher,
	type PublishSchedule,
	tokenAccount,
} from "@fishcut/core/publishing";
import { Project } from "../src/project.ts";
import { PublishScheduler } from "../src/publishing/publish-schedule.ts";
import { publishJobTypes } from "../src/publishing/publishing.ts";
import { requestOf } from "../src/publishing/publishing-work.ts";

const dirs: string[] = [];
afterAll(() => {
	for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

const T0 = Date.parse("2026-11-25T00:00:00Z");
const WHEN = new Date(T0 + 3_600_000).toISOString();

// an invented sound: a CC BY file the video plays from 0.5 s to 2.5 s of its 4 s
const SOURCE_URL = "https://sounds.example.org/people/jane/sounds/7/";
const SOUND: { [key: string]: Json } = {
	source: "openverse",
	source_id: "id-7",
	source_url: SOURCE_URL,
	title: "Soft Whoosh",
	author: "Jane Example",
	author_url: null,
	license_id: "CC-BY-4.0",
	license_url: "https://creativecommons.org/licenses/by/4.0/",
	attribution_text: "Soft Whoosh by Jane Example",
	fetched_at: "2026-11-25T00:00:00.000Z",
	via: "freesound",
	preview_only: true,
};
const CREDIT = `"Soft Whoosh", Jane Example, CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/), ${SOURCE_URL}`;

/** The shape of a published English description: a paragraph, a blank line, a Sources list that runs to the end. */
const ENGLISH_WITH_LIST = [
	"Why a famous guess about prime numbers still stands, in one minute.",
	"",
	"Sources:",
	"- Example Notes: https://notes.example.org/zeta",
	"- Example Paper: https://papers.example.org/zeta-zeros",
].join("\n");
/** English and Korean script styles of the catalog, with the frame each was made for (packages/core/templates/styles). */
const HEY_CLAUDE: Started = { frame: "fullscreen", style: "hey-claude" };
const DEV_DEMO: Started = { frame: "letterbox", style: "dev-demo" };
const ENGLISH_PLAIN =
	"Why a famous guess about prime numbers still stands, in one minute.";

type Params = { [key: string]: Json };

/** A document started with a script style, as `frame.apply` records it: the style and the frame it fits. */
type Started = { frame: string; style: string };

function world(language: string | undefined, started?: Started) {
	const root = mkdtempSync(join(tmpdir(), "fishcut-credits-language-"));
	dirs.push(root);
	const requests: string[] = [];
	const vault = new MemoryVault();
	const publisherOf = () =>
		new Publisher({
			dir: join(root, "data", "publishing"),
			vault,
			// a configured YouTube app client, so an upload that passes the approval goes on to ask the service
			env: {
				FISHCUT_KEYCHAIN_SERVICE: "fishcut-test-nothing-uses-this",
				FISHCUT_YOUTUBE_CLIENT_ID: "1234-abcd.apps.googleusercontent.com",
				FISHCUT_YOUTUBE_CLIENT_SECRET: "test-secret",
			} as NodeJS.ProcessEnv,
			fetch: Object.assign(
				async (url: URL | RequestInfo) => {
					requests.push(String(url));
					throw new Error("no network in this test");
				},
				{ preconnect: () => {} },
			) as unknown as typeof fetch,
		});
	const publisher = publisherOf();
	publisher.store.saveChannel({
		id: "yt",
		platform: "youtube",
		name: "Main",
		createdAt: new Date(T0).toISOString(),
	});
	vault.set(
		tokenAccount("yt"),
		JSON.stringify({ platform: "youtube", channelId: "yt", refreshToken: "x" }),
	);
	const projectDir = join(root, "short");
	mkdirSync(join(projectDir, "exports"), { recursive: true });
	writeFileSync(join(projectDir, "exports", "short.mp4"), "first render");
	const kinds = createDefaultKinds();
	const doc = {
		...createDocument({ name: "short" }),
		...(language ? { language } : {}),
		...(started ?? {}),
		assets: [
			createAsset(kinds, {
				id: "whoosh",
				kind: "audio",
				name: "Soft Whoosh",
				source: {
					root: "project",
					path: "media/imported/openverse-id-7.wav",
					sha256: "0".repeat(64),
				},
				provenance: {
					provider: "openverse",
					recipe_hash: "0".repeat(64),
					params: SOUND,
				},
				props: { duration_us: 4_000_000 },
			}),
		],
		tracks: [
			createTrack({
				id: "sfx",
				type: "audio",
				segments: [
					createSegment(kinds, {
						id: "s",
						kind: "audio",
						asset_id: "whoosh",
						at_us: 0,
						duration_us: 2_000_000,
						source: { in_us: 500_000, out_us: 2_500_000 },
					}),
				],
			}),
		],
	};
	writeFileSync(join(projectDir, "document.json"), serializeDocument(doc));
	const project = Project.open(
		projectDir,
		new CommandRunner(createDefaultKinds(), createDefaultCommands()),
	);
	/** What a job type hands the worker process: its params, after the JSON boundary. */
	const workerOf = (
		type: "publish.review" | "publish.upload",
		params: Params,
		p: Publisher = publisher,
	): Params => {
		const job = publishJobTypes(p).find((j) => j.type === type);
		if (!job) throw new Error(`no job type ${type}`);
		return JSON.parse(
			JSON.stringify(job.prepare(project, params, {} as never).worker),
		);
	};
	const requestFor = (
		type: "publish.review" | "publish.upload",
		params: Params,
		p: Publisher = publisher,
	) => requestOf(p, workerOf(type, params, p));
	return {
		project,
		publisher,
		publisherOf,
		requests,
		workerOf,
		requestFor,
		projectDir,
	};
}

/** The code a send stops with: `network` is the stand-in refusing, which only happens after the approval matched. */
const codeOf = async (send: () => Promise<unknown>): Promise<string> => {
	try {
		await send();
		return "sent";
	} catch (error) {
		return (error as { code?: string }).code ?? "unexpected";
	}
};

const params = (description: string, extra: Params = {}): Params => ({
	channel: "Main",
	title: "T",
	description,
	...extra,
});

/** Drives every path into compose() and reports the description each one composed. */
async function paths(
	language: string | undefined,
	description: string,
	started?: Started,
) {
	// the review job, then the upload job with that review's approval
	const a = world(language, started);
	const review = a.requestFor("publish.review", params(description));
	const reviewed = await a.publisher.review(review.request, review.file);
	const approval = reviewed.review.hash;
	const upload = a.requestFor(
		"publish.upload",
		params(description, { approval }),
	);
	// `approval_mismatch` unless the upload job composed what the review did; then the stand-in network refuses
	const uploadCode = await codeOf(() =>
		a.publisher.upload(upload.request, upload.file, approval, {
			project: a.projectDir,
		}),
	);

	// a schedule in another world (same document, same file): the approval is checked at create time, and at fire time the
	// ordinary upload job runs on the stored params, as the daemon's `#runSchedule` does
	const b = world(language, started);
	const fired: string[] = [];
	const fireCodes: string[] = [];
	const clock = { t: T0 };
	const scheduler = new PublishScheduler({
		publisher: b.publisher,
		run: async (s: PublishSchedule) => {
			const p = b.publisherOf();
			const { request, file } = b.requestFor("publish.upload", s.params, p);
			fired.push(compose(request).description);
			const code = await codeOf(() =>
				p.upload(request, file, s.approval, { project: b.projectDir }),
			);
			fireCodes.push(code);
			return { kind: "failed", error: `${code}: the stand-in network` };
		},
		hold: { held: false, acquire() {}, release() {} },
		now: () => clock.t,
	});
	await scheduler.create(b.project, params(description, { approval }), WHEN);
	clock.t = Date.parse(WHEN);
	scheduler.tick();
	for (let i = 0; i < 100 && fireCodes.length === 0; i++) await Bun.sleep(20);
	scheduler.stop();
	a.project.close();
	b.project.close();
	return {
		approval,
		review: compose(review.request).description,
		upload: compose(upload.request).description,
		fire: fired[0],
		workerLanguage: a.workerOf("publish.review", params(description)).language,
		uploadCode,
		fireCode: fireCodes[0],
		uploadReachedService: a.requests.length > 0,
		fireReachedService: b.requests.length > 0,
	};
}

// 2929cf57c, 5bce1447e: carry the resolved language through immediate and scheduled publication,
// including documents saved before the language field. paths() uses an isolated fake service.
test("generated document and style language pairs compose the same credits on all paths", async () => {
	for (const style of [undefined, HEY_CLAUDE, DEV_DEMO]) {
		for (const explicit of [undefined, "en", "ko-kr"]) {
			const language = explicit ?? (style === HEY_CLAUDE ? "en" : "ko");
			const [header, trimmed] = language.startsWith("ko")
				? ["출처:", "잘라 씀"]
				: ["Sources:", "trimmed"];
			const r = await paths(explicit, "body", style);
			expect(r.workerLanguage).toBe(language);
			const expected = `body\n\n${header}\n- ${CREDIT}, ${trimmed}`;
			expect([r.review, r.upload, r.fire]).toEqual([
				expected,
				expected,
				expected,
			]);
		}
	}
});

describe("an English document: the same English words on every path", () => {
	test("a Sources list in the description: the line joins it, ends with trimmed, no header, no Korean", async () => {
		const r = await paths("en", ENGLISH_WITH_LIST);
		const expected = `${ENGLISH_WITH_LIST}\n- ${CREDIT}, trimmed`;
		expect(r.review).toBe(expected);
		expect(r.upload).toBe(expected);
		expect(r.fire).toBe(expected);
		expect(r.review).not.toContain("출처");
		expect(r.review).not.toContain("잘라 씀");
		expect(r.review.match(/Sources:/g)?.length).toBe(1);
		expect(r.workerLanguage).toBe("en");
		// the review's approval is the one the upload and the schedule accepted: each went on to ask the service
		expect(r.uploadCode).toBe("network");
		expect(r.fireCode).toBe("network");
		expect(r.uploadReachedService).toBe(true);
		expect(r.fireReachedService).toBe(true);
	});

	test("no Sources list: a Sources header is made, on every path", async () => {
		for (const language of ["en", "en-us"]) {
			const r = await paths(language, ENGLISH_PLAIN);
			const expected = `${ENGLISH_PLAIN}\n\nSources:\n- ${CREDIT}, trimmed`;
			expect(r.review, language).toBe(expected);
			expect(r.upload, language).toBe(expected);
			expect(r.fire, language).toBe(expected);
			expect(r.review).not.toContain("출처");
			expect(r.review).not.toContain("잘라 씀");
			expect(r.uploadCode, language).toBe("network");
			expect(r.fireCode, language).toBe("network");
			expect(r.uploadReachedService, language).toBe(true);
			expect(r.fireReachedService, language).toBe(true);
		}
	});

	test("a description that holds a 출처 list already: the line joins it, no second header", async () => {
		const list = "Fact.\n\n출처:\n- Docs: https://d.example";
		const r = await paths("en", list);
		expect(r.review).toBe(`${list}\n- ${CREDIT}, trimmed`);
		expect(r.upload).toBe(r.review);
		expect(r.fire).toBe(r.review);
		expect(r.review.match(/출처:|Sources:/g)?.length).toBe(1);
	});
});

describe("an English script style and no language: the style's language decides (#1726)", () => {
	test("hey-claude without a language field: Sources, trimmed and the same text on every path", async () => {
		for (const [description, expected] of [
			[ENGLISH_PLAIN, `${ENGLISH_PLAIN}\n\nSources:\n- ${CREDIT}, trimmed`],
			[ENGLISH_WITH_LIST, `${ENGLISH_WITH_LIST}\n- ${CREDIT}, trimmed`],
		] as const) {
			const r = await paths(undefined, description, HEY_CLAUDE);
			expect(r.review).toBe(expected);
			expect(r.upload).toBe(expected);
			expect(r.fire).toBe(expected);
			expect(r.review).not.toContain("출처");
			expect(r.review).not.toContain("잘라 씀");
			expect(r.workerLanguage).toBe("en");
			expect(r.uploadCode).toBe("network");
			expect(r.fireCode).toBe("network");
			expect(r.uploadReachedService).toBe(true);
			expect(r.fireReachedService).toBe(true);
		}
	});

	test("the document's own language still wins over the style's", async () => {
		const r = await paths("ko", "핵심 한 줄", HEY_CLAUDE);
		expect(r.review).toBe(`핵심 한 줄\n\n출처:\n- ${CREDIT}, 잘라 씀`);
		expect(r.fire).toBe(r.review);
		expect(r.workerLanguage).toBe("ko");
	});
});

describe("a Korean or unset document: exactly today's text", () => {
	test("unset and ko say 출처: and 잘라 씀 on every path, and ask for the same approval", async () => {
		const unset = await paths(undefined, "핵심 한 줄");
		const ko = await paths("ko", "핵심 한 줄");
		const expected = `핵심 한 줄\n\n출처:\n- ${CREDIT}, 잘라 씀`;
		for (const r of [unset, ko]) {
			expect(r.review).toBe(expected);
			expect(r.upload).toBe(expected);
			expect(r.fire).toBe(expected);
			expect(r.uploadCode).toBe("network");
			expect(r.fireCode).toBe("network");
			expect(r.uploadReachedService).toBe(true);
			expect(r.fireReachedService).toBe(true);
		}
		// no language and no style: the job's params say Korean, and the approval is the one a `ko` document asks for
		expect(unset.workerLanguage).toBe("ko");
		expect(ko.workerLanguage).toBe("ko");
		expect(ko.approval).toBe(unset.approval);
	});

	test("no language but a Korean script style: the same Korean text on every path", async () => {
		const plain = await paths(undefined, "핵심 한 줄");
		const styled = await paths(undefined, "핵심 한 줄", DEV_DEMO);
		const expected = `핵심 한 줄\n\n출처:\n- ${CREDIT}, 잘라 씀`;
		expect(styled.review).toBe(expected);
		expect(styled.upload).toBe(expected);
		expect(styled.fire).toBe(expected);
		expect(styled.workerLanguage).toBe("ko");
		expect(styled.fireCode).toBe("network");
		expect(styled.approval).toBe(plain.approval);
	});

	test("a Sources list in a Korean document's description is joined, not doubled", async () => {
		const list = "한 줄\n\nSources:\n- Docs: https://d.example";
		const r = await paths("ko", list);
		expect(r.review).toBe(`${list}\n- ${CREDIT}, 잘라 씀`);
		expect(r.fire).toBe(r.review);
		expect(r.review.match(/출처:|Sources:/g)?.length).toBe(1);
	});
});
