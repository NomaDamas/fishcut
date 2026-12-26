// 목소리 프리셋 (#1675) through the real daemon with the fake speech provider: the shared presets and 내 목소리 프리셋
// over `/api/voice-presets` (list, save, replace, refuse, remove), the files in the data folder (never in a project),
// and `speech.synthesize` / `speech.sample` with `{"preset": "<id>"}` (a device preset, params replacing its fields,
// a speaker's preset, an unknown or removed id).
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
	existsSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Daemon } from "../src/daemon.ts";

let root: string;
let daemon: Daemon;
let projectId: string;
let projectDir: string;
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
const save = (body: object) => call("/api/voice-presets", body);
const dir = () => join(root, "data", "voice-presets");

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
/** The provenance params of the narration a finished `speech.synthesize` job made. */
async function narrationParams(segmentId: string) {
	const { doc } = (await call(p())).body;
	const seg = doc.tracks
		.flatMap(
			(t: { segments: { id: string; asset_id: string }[] }) => t.segments,
		)
		.find((s: { id: string }) => s.id === segmentId);
	const asset = doc.assets.find((a: { id: string }) => a.id === seg.asset_id);
	return asset.provenance.params as {
		model: string;
		voice: { mode: string; name?: string; instruct?: string };
		rate: number;
		speakers?: {
			[speaker: string]: { model: string; voice: { name?: string } };
		};
	};
}

beforeAll(async () => {
	root = mkdtempSync(join(tmpdir(), "fc-voice-presets."));
	process.env.FISHCUT_PROVIDER_MODULES = join(
		import.meta.dir,
		"fixtures/generation-provider.ts",
	);
	daemon = new Daemon({ dataDir: join(root, "data"), gitSha: "test" });
	daemon.start();
	projectDir = join(root, "project");
	projectId = (
		await call("/api/projects/open", {
			path: projectDir,
			create: true,
			name: "presets",
		})
	).body.project.id;
	const set = await call(p("/apply"), {
		commands: [
			{
				type: "script.set",
				params: {
					lines: [
						{ id: "l1", text: "첫 번째 줄입니다" },
						{ id: "l2", text: "두 번째 줄", speaker: "a" },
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

describe("/api/voice-presets", () => {
	test("lists the shared presets and none of mine at first", async () => {
		const got = await call("/api/voice-presets");
		expect(got.status).toBe(200);
		expect(got.body.shared.map((s: { id: string }) => s.id)).toEqual([
			"ko-supertonic-m1",
			"en-ryan-narrator",
		]);
		expect(got.body.shared[0].source).toContain("docs/decisions.md");
		expect(got.body.mine).toEqual([]);
	});

	test("save keeps one file in the data folder; the same id replaces it; a rate left out is the model's default", async () => {
		const a = await save({
			id: "my.fake-x",
			label: "시험 x",
			language: "ko",
			model: "fake-tts-model",
			voice: "x",
			rate: 9.5,
		});
		expect(a.status).toBe(200);
		expect(a.body.preset).toMatchObject({
			schema: "fishcut.voice-preset",
			id: "my.fake-x",
			label: "시험 x",
			rate: 9.5,
		});
		const file = join(dir(), "my.fake-x.json");
		expect(existsSync(file)).toBe(true);
		expect(statSync(file).mode & 0o777).toBe(0o600);
		// never in the project folder
		expect(existsSync(join(projectDir, "voice-presets"))).toBe(false);

		const b = await save({
			id: "my.fake-y",
			label: "시험 y",
			language: "ko",
			model: "fake-tts-model",
			voice: "y",
		});
		expect(b.status).toBe(200);
		// the model has no shared preset: the language's planning estimate
		expect(b.body.preset.rate).toBe(8.5);

		const replaced = await save({
			id: "my.fake-x",
			label: "시험 x 둘째",
			language: "ko",
			model: "fake-tts-model",
			voice: "x",
			rate: 9,
			instruct: "calm",
		});
		expect(replaced.body.preset).toMatchObject({ rate: 9, instruct: "calm" });
		const list = (await call("/api/voice-presets")).body.mine;
		expect(list.map((m: { id: string }) => m.id).sort()).toEqual([
			"my.fake-x",
			"my.fake-y",
		]);
		expect(list.find((m: { id: string }) => m.id === "my.fake-x").label).toBe(
			"시험 x 둘째",
		);

		// an id the daemon makes
		const made = await save({
			label: "아이디 자동",
			language: "en",
			model: "fake-tts-model",
			voice: "y",
		});
		expect(made.body.preset.id).toMatch(/^my\.[0-9a-f]{8}$/);
		expect(
			(
				await call(
					`/api/voice-presets/${made.body.preset.id}`,
					undefined,
					"DELETE",
				)
			).status,
		).toBe(200);
	});

	test("a file someone broke by hand is left alone and not listed", async () => {
		writeFileSync(join(dir(), "my.broken.json"), "{not json");
		writeFileSync(
			join(dir(), "my.other-name.json"),
			JSON.stringify({ schema: "fishcut.voice-preset", id: "my.mismatch" }),
		);
		const ids = (await call("/api/voice-presets")).body.mine.map(
			(m: { id: string }) => m.id,
		);
		expect(ids).not.toContain("my.broken");
		expect(ids).not.toContain("my.mismatch");
		expect(readdirSync(dir())).toContain("my.broken.json");
		rmSync(join(dir(), "my.broken.json"));
		rmSync(join(dir(), "my.other-name.json"));
	});

	test("it refuses what the catalog or the fields cannot hold", async () => {
		const good = {
			label: "x",
			language: "ko",
			model: "fake-tts-model",
			voice: "x",
		};
		const refuse = async (override: object, text: string, status = 400) => {
			const r = await save({ ...good, id: "my.refused", ...override });
			expect(r.status, JSON.stringify(override)).toBe(status);
			expect(r.body.error.message).toContain(text);
		};
		await refuse({ stray: 1 }, 'unknown field "stray"');
		await refuse({ label: "" }, "label");
		await refuse({ label: "가".repeat(41) }, "label");
		await refuse({ language: "ja" }, "ja");
		await refuse({ model: "whisper-large-v3-turbo" }, "text_to_speech");
		await refuse({ model: "no-such-model" }, "no-such-model");
		await refuse({ voice: "zzz" }, 'voice "zzz"');
		await refuse({ rate: -1 }, "rate");
		await refuse({ rate: 31 }, "rate");
		await refuse({ voice_mode: "other" }, "voice_mode");
		await refuse({ id: "ko-supertonic-m1" }, "shared voice preset", 409);
		await refuse({ id: "Not Mine" }, "my.");
		await refuse({ id: "my.UPPER" }, "my.");
		expect(existsSync(join(dir(), "my.refused.json"))).toBe(false);
	});

	test("remove: one of mine goes; a shared id is a 409; an unknown id is a 404", async () => {
		const shared = await call(
			"/api/voice-presets/ko-supertonic-m1",
			undefined,
			"DELETE",
		);
		expect(shared.status).toBe(409);
		expect(shared.body.error.code).toBe("conflict");
		const none = await call("/api/voice-presets/my.none", undefined, "DELETE");
		expect(none.status).toBe(404);
		await save({
			id: "my.gone",
			label: "곧 지움",
			language: "ko",
			model: "fake-tts-model",
			voice: "x",
		});
		const gone = await call("/api/voice-presets/my.gone", undefined, "DELETE");
		expect(gone.status).toBe(200);
		expect(gone.body.removed).toBe("my.gone");
		expect(gone.body.mine.map((m: { id: string }) => m.id)).not.toContain(
			"my.gone",
		);
		expect(existsSync(join(dir(), "my.gone.json"))).toBe(false);
	});
});

describe("speech jobs with a preset", () => {
	let segmentId: string;

	test("a device preset gives the model, voice and rate of the narration", async () => {
		const made = await run("speech.synthesize", {
			preset: "my.fake-x",
			instruct: "bright",
		});
		expect(made.status, JSON.stringify(made.body)).toBe(200);
		expect(made.job.status, JSON.stringify(made.job.error)).toBe("done");
		segmentId = made.job.result.segment_id;
		const params = await narrationParams(segmentId);
		expect(params).toMatchObject({
			model: "fake-tts-model",
			voice: { mode: "preset", name: "x", instruct: "bright" },
			rate: 9,
		});
	});

	test("the job's params replace the preset's fields; a speaker's preset gives that speaker's voice", async () => {
		const again = await run("speech.synthesize", {
			preset: "my.fake-x",
			voice: "y",
			rate: 7,
			segment_id: segmentId,
			speakers: { a: { preset: "my.fake-y" } },
		});
		expect(again.job.status, JSON.stringify(again.job.error)).toBe("done");
		const params = await narrationParams(again.job.result.segment_id);
		expect(params).toMatchObject({
			model: "fake-tts-model",
			voice: { name: "y" },
			rate: 7,
		});
		// the preset's instruction stays only with the voice it was saved for: another voice drops it
		expect(params.voice.instruct).toBeUndefined();
		expect(params.speakers?.a).toMatchObject({
			model: "fake-tts-model",
			voice: { name: "y" },
		});
	});

	test("speech.sample takes the preset too", async () => {
		const sample = await run("speech.sample", { preset: "my.fake-y" });
		expect(sample.job.status, JSON.stringify(sample.job.error)).toBe("done");
		expect(sample.job.result).toMatchObject({
			model: "fake-tts-model",
			voice: { name: "y" },
		});
	});

	test("an unknown, a removed or a wrong-language preset is refused before anything is placed", async () => {
		const before = (await call(p())).body.project.undo.length;
		const unknown = await run("speech.synthesize", { preset: "my.nope" });
		expect(unknown.status).toBe(400);
		expect(unknown.body.error.code).toBe("bad_params");
		expect(unknown.body.error.message).toContain("my.fake-x");
		await call("/api/voice-presets/my.fake-y", undefined, "DELETE");
		const removed = await run("speech.synthesize", { preset: "my.fake-y" });
		expect(removed.status).toBe(400);
		const wrong = await run("speech.synthesize", {
			preset: "en-ryan-narrator",
			language: "ko",
		});
		expect(wrong.status).toBe(400);
		expect(wrong.body.error.message).toContain("en preset");
		expect((await call(p())).body.project.undo.length).toBe(before);
	});
});

test("the saved file is plain JSON a person can read", () => {
	const file = JSON.parse(readFileSync(join(dir(), "my.fake-x.json"), "utf8"));
	expect(Object.keys(file).sort()).toEqual(
		[
			"id",
			"instruct",
			"label",
			"language",
			"model",
			"rate",
			"saved_at",
			"schema",
			"voice",
		].sort(),
	);
});
