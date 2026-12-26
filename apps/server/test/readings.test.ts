// 읽기 (#2168) through the real daemon with the fake speech provider: 내 읽기 사전 over `/api/readings`, the file in
// the data folder, a reading in the project (`script.set_reading`), and `speech.synthesize` reading through them: the
// provenance keeps the readings the narration was read through and only the line a reading changes is synthesized again.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Daemon } from "../src/daemon.ts";

let root: string;
let daemon: Daemon;
let projectId: string;
const previous = process.env.FISHCUT_PROVIDER_MODULES;
// biome-ignore lint/suspicious/noExplicitAny: HTTP JSON is inspected in integration assertions.
type Answer = { status: number; body: any };
async function call(
	path: string,
	body?: unknown,
	method?: string,
): Promise<Answer> {
	const res = await fetch(`http://localhost${path}`, {
		method: method ?? (body === undefined ? "GET" : "POST"),
		...(body !== undefined ? { body: JSON.stringify(body) } : {}),
		unix: daemon.socketPath,
	} as RequestInit);
	return { status: res.status, body: await res.json() };
}
const p = (tail = "") => `/api/projects/${projectId}${tail}`;
const file = () => join(root, "data", "readings.json");

// biome-ignore lint/suspicious/noExplicitAny: HTTP JSON is inspected in integration assertions.
type Ran = { status: number; body?: any; job?: any };
async function run(type: string, params: object): Promise<Ran> {
	const started = await call(p("/jobs"), { type, params });
	if (started.status !== 200) return started;
	for (let n = 0; n < 40; n++) {
		const job = (await call(`/api/jobs/${started.body.job.id}?wait=2`)).body
			.job;
		if (!["queued", "running"].includes(job.status))
			return { status: 200, job };
	}
	throw new Error(`${type} timeout`);
}
const NARRATE = { model: "fake-tts-model", voice: "x", rate: 9 };

async function narrationAsset(segmentId: string) {
	const { doc } = (await call(p())).body;
	const seg = doc.tracks
		.flatMap(
			(t: { segments: { id: string; asset_id: string }[] }) => t.segments,
		)
		.find((s: { id: string }) => s.id === segmentId);
	return doc.assets.find((a: { id: string }) => a.id === seg.asset_id);
}
async function narrationParams(segmentId: string) {
	return (await narrationAsset(segmentId)).provenance.params as {
		readings?: { project?: unknown[]; user?: unknown[] };
		line_texts: string[];
	};
}

beforeAll(async () => {
	root = mkdtempSync(join(tmpdir(), "fc-readings."));
	process.env.FISHCUT_PROVIDER_MODULES = join(
		import.meta.dir,
		"fixtures/generation-provider.ts",
	);
	daemon = new Daemon({ dataDir: join(root, "data"), gitSha: "test" });
	daemon.start();
	projectId = (
		await call("/api/projects/open", {
			path: join(root, "project"),
			create: true,
			name: "readings",
		})
	).body.project.id;
	const set = await call(p("/apply"), {
		commands: [
			{
				type: "script.set",
				params: {
					lines: [
						{ id: "l1", text: "Strategy 2~3배 빨라요" },
						{ id: "l2", text: "Nvidia 24시간을 돌려요" },
						{ id: "l3", text: "안녕하세요 여러분" },
					],
				},
			},
		],
		label: "script",
	});
	expect(set.status).toBe(200);
});
afterAll(async () => {
	await daemon.stop();
	if (previous === undefined) delete process.env.FISHCUT_PROVIDER_MODULES;
	else process.env.FISHCUT_PROVIDER_MODULES = previous;
	rmSync(root, { recursive: true, force: true });
});

describe("/api/readings (내 읽기 사전)", () => {
	test("empty at first; a reading is saved in the data folder, replaced by the same written form, removed without spoken", async () => {
		expect((await call("/api/readings")).body.entries).toEqual([]);
		expect(existsSync(file())).toBe(false);
		const a = await call("/api/readings", {
			written: "Nvidia",
			language: "ko",
			spoken: "엔비디아",
		});
		expect(a.status).toBe(200);
		expect(a.body.entries).toEqual([
			{ written: "Nvidia", language: "ko", spoken: "엔비디아" },
		]);
		expect(JSON.parse(readFileSync(file(), "utf8")).schema).toBe(
			"fishcut.user-readings",
		);
		const b = await call("/api/readings", {
			written: " nvidia ",
			language: "ko",
			spoken: "엔비디아2",
		});
		expect(b.body.entries).toEqual([
			{ written: "nvidia", language: "ko", spoken: "엔비디아2" },
		]);
		// another language is its own entry
		const c = await call("/api/readings", {
			written: "nvidia",
			language: "en",
			spoken: "en vi dee ah",
		});
		expect(c.body.entries.length).toBe(2);
		const d = await call("/api/readings", {
			written: "nvidia",
			language: "ko",
		});
		expect(d.body.entries).toEqual([
			{ written: "nvidia", language: "en", spoken: "en vi dee ah" },
		]);
		const e = await call("/api/readings", {
			written: "nvidia",
			language: "en",
		});
		expect(e.body.entries).toEqual([]);
		expect(existsSync(file())).toBe(false);
	});

	test("refuses a bad body", async () => {
		for (const body of [
			{ written: "", language: "ko", spoken: "a" },
			{ written: "a", language: "korean", spoken: "a" },
			{ written: "a", language: "ko", spoken: "a\nb" },
			{ written: "a", language: "ko", spoken: "b", extra: 1 },
		])
			expect(
				(await call("/api/readings", body)).status,
				JSON.stringify(body),
			).toBe(400);
	});
});

describe("speech.synthesize reads through the readings", () => {
	let synthesized: number;
	let segmentId: string;

	test("a Latin-letter word with no reading stops the job before it changes anything (#2193)", async () => {
		const before = (await call(p())).body.doc;
		const refused = await run("speech.synthesize", NARRATE);
		expect(refused.status).toBe(422);
		const error = refused.body.error;
		expect(error.code).toBe("reading_missing");
		expect(error.message).toContain("Strategy (l1)");
		expect(error.message).toContain("Nvidia (l2)");
		expect(error.next_argv.slice(-1)).toEqual(["readings"]);
		expect(error.details).toEqual({
			language: "ko",
			words: [
				{ written: "Strategy", lines: ["l1"] },
				{ written: "Nvidia", lines: ["l2"] },
			],
		});
		// no placeholder, no narration segment: the document is as it was
		expect((await call(p())).body.doc).toEqual(before);
		// `from: "fit"` calls no provider but reads the same lines: it stops on the same words
		const fit = await run("speech.synthesize", { ...NARRATE, from: "fit" });
		expect(fit.body.error.code).toBe("reading_missing");
	});

	test("lines without a Latin-letter word are synthesized, and a plain narration has no readings in its provenance", async () => {
		const made = await run("speech.synthesize", {
			...NARRATE,
			line_ids: ["l3"],
		});
		expect(made.job.status, JSON.stringify(made.job.error)).toBe("done");
		expect(made.job.result.synthesized).toBe(1);
		segmentId = made.job.result.segment_id;
		expect((await narrationParams(segmentId)).readings).toBeUndefined();
	});

	test("this video's reading and the user's dictionary cover the words; the provenance keeps both", async () => {
		const set = await call(p("/apply"), {
			commands: [
				{
					type: "script.set_reading",
					params: { written: "Strategy", spoken: "스트래티지" },
				},
			],
			label: "읽기",
		});
		expect(set.status, JSON.stringify(set.body)).toBe(200);
		// Nvidia is still unread: the refusal names only it
		const nvidia = await run("speech.synthesize", NARRATE);
		expect(nvidia.body.error.details.words).toEqual([
			{ written: "Nvidia", lines: ["l2"] },
		]);
		await call("/api/readings", {
			written: "Nvidia",
			language: "ko",
			spoken: "엔비디아",
		});
		// the whole script, in the place of the plain narration
		const made = await run("speech.synthesize", {
			...NARRATE,
			segment_id: segmentId,
		});
		expect(made.job?.status, JSON.stringify(made.body)).toBe("done");
		synthesized = made.job.result.synthesized;
		// l3 is in the speech cache from the narration above
		expect(synthesized).toBe(2);
		expect((await narrationParams(segmentId)).readings).toEqual({
			project: [{ written: "Strategy", spoken: "스트래티지" }],
			user: [{ written: "Nvidia", spoken: "엔비디아" }],
		});
	});

	test("a reading of this video changes only the line it reads, and the provenance keeps it", async () => {
		const set = await call(p("/apply"), {
			commands: [
				{
					type: "script.set_reading",
					params: { written: "24시간", spoken: "하루" },
				},
			],
			label: "읽기",
		});
		expect(set.status, JSON.stringify(set.body)).toBe(200);
		const again = await run("speech.synthesize", {
			...NARRATE,
			segment_id: segmentId,
		});
		expect(again.job.status, JSON.stringify(again.job.error)).toBe("done");
		expect(again.job.result.synthesized).toBe(1);
		const params = await narrationParams(again.job.result.segment_id);
		expect(params.readings?.project).toEqual([
			{ written: "Strategy", spoken: "스트래티지" },
			{ written: "24시간", spoken: "하루" },
		]);
	});

	test("the user's dictionary reads too; one that no line uses synthesizes nothing", async () => {
		await call("/api/readings", {
			written: "Zzz",
			language: "ko",
			spoken: "쥐쥐쥐",
		});
		const same = await run("speech.synthesize", {
			...NARRATE,
			segment_id: segmentId,
		});
		expect(same.job.status, JSON.stringify(same.job.error)).toBe("done");
		expect(same.job.result.synthesized).toBe(0);
		await call("/api/readings", {
			written: "Nvidia",
			language: "ko",
			spoken: "엔 비디아",
		});
		const next = await run("speech.synthesize", {
			...NARRATE,
			segment_id: segmentId,
		});
		expect(next.job.result.synthesized).toBe(1);
		const params = await narrationParams(next.job.result.segment_id);
		expect(params.readings?.user?.length).toBe(2);
	});

	test("a word the voice may say as it is has its own text as the reading", async () => {
		const set = await call(p("/apply"), {
			commands: [
				{
					type: "script.set",
					params: {
						lines: [
							{ id: "l1", text: "Strategy 2~3배 빨라요" },
							{ id: "l2", text: "Nvidia 24시간을 돌려요" },
							{ id: "l3", text: "안녕하세요 여러분" },
							{ id: "l4", text: "iPhone도 써요" },
						],
					},
				},
			],
			label: "script",
		});
		expect(set.status, JSON.stringify(set.body)).toBe(200);
		const refused = await run("speech.synthesize", {
			...NARRATE,
			segment_id: segmentId,
		});
		expect(refused.body.error.details.words).toEqual([
			{ written: "iPhone", lines: ["l4"] },
		]);
		await call(p("/apply"), {
			commands: [
				{
					type: "script.set_reading",
					params: { written: "iPhone", spoken: "iPhone" },
				},
			],
			label: "읽기",
		});
		const made = await run("speech.synthesize", {
			...NARRATE,
			segment_id: segmentId,
		});
		expect(made.job?.status, JSON.stringify(made.body)).toBe("done");
	});
	test("a capital abbreviation and a storage size are read by the rules and need no reading", async () => {
		const lines = [
			{ id: "l1", text: "Strategy 2~3배 빨라요" },
			{ id: "l2", text: "Nvidia 24시간을 돌려요" },
			{ id: "l3", text: "안녕하세요 여러분" },
			{ id: "l4", text: "iPhone도 써요" },
			{ id: "l5", text: "AI와 GPU가 9.7GB를 써요" },
		];
		const set = await call(p("/apply"), {
			commands: [{ type: "script.set", params: { lines } }],
			label: "script",
		});
		expect(set.status, JSON.stringify(set.body)).toBe(200);
		const made = await run("speech.synthesize", {
			...NARRATE,
			segment_id: segmentId,
		});
		expect(made.job?.status, JSON.stringify(made.body)).toBe("done");
		// only the new line is synthesized: the others are in the cache
		expect(made.job.result.synthesized).toBe(1);
		// the rule reads AI as the former dictionary entry did: a video's own reading of AI with those letters is the
		// same spoken text, so the clips come from the cache and the recipe (the file name) is the same
		const before = (await narrationAsset(made.job.result.segment_id)).provenance
			.recipe_hash;
		const same = await call(p("/apply"), {
			commands: [
				{
					type: "script.set_reading",
					params: { written: "AI", spoken: "에이아이" },
				},
			],
			label: "읽기",
		});
		expect(same.status, JSON.stringify(same.body)).toBe(200);
		const again = await run("speech.synthesize", {
			...NARRATE,
			segment_id: made.job.result.segment_id,
		});
		expect(again.job?.status, JSON.stringify(again.body)).toBe("done");
		expect(again.job.result.synthesized).toBe(0);
		expect(
			(await narrationAsset(again.job.result.segment_id)).provenance
				.recipe_hash,
		).toBe(before);
	});
});
