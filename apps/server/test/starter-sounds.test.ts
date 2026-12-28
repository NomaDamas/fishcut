// 기본 소리 묶음 through the daemon (#1225): the one-time question's answer, the job library.install_starter fetching
// pinned CC0 sounds into 내 라이브러리 (kept only when the sha256 matches), the library list showing them after the
// shared indexes, and an import of the same bytes keeping its 출처 기록. The pins point at the local fake Openverse
// (packages/core/providers/test/fake-audio-search.ts); FISHCUT_API_FAKE_ONLY=1 refuses any other address.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	readStarterSounds,
	STARTER_SOUNDS,
	type StarterSound,
} from "@fishcut/core/library/starter-sounds";
import {
	type FakeAudioSearch,
	startFakeAudioSearch,
	toneWav,
} from "../../../packages/core/providers/test/fake-audio-search.ts";
import { Daemon } from "../src/daemon.ts";

let root: string;
let daemon: Daemon;
let fake: FakeAudioSearch;
let projectId: string;
const ENV = [
	"FISHCUT_API_FAKE_ONLY",
	"FISHCUT_API_BASE_OPENVERSE",
	"FISHCUT_API_BASE_FREESOUND",
	"FISHCUT_KEY_STORE",
	"FISHCUT_STARTER_SOUNDS",
	"FISHCUT_LIBRARY_AUDIO_DIR",
] as const;
const previous = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
const tone = createHash("sha256").update(toneWav()).digest("hex");
const pin = (over: Partial<StarterSound>): StarterSound => ({
	id: "starter_bgm_sonata",
	kind: "bgm",
	use_for: ["cinematic"],
	source: "openverse",
	source_id: "d96f3587-c79d-4ad2-94f4-6871fd75bb05",
	via: "wikimedia_audio",
	sha256: tone,
	bytes: toneWav().length,
	duration_ms: 500,
	license_id: "CC0-1.0",
	license_url: "https://creativecommons.org/publicdomain/zero/1.0/",
	title: "Frederic Chopin Piano Sonata No.2",
	author: "Frederic Chopin",
	source_url: "https://commons.wikimedia.org/w/index.php?curid=1",
	...over,
});
const PINS = [
	pin({}),
	// same item, other bytes pinned: never kept
	pin({ id: "starter_bgm_wrong_bytes", sha256: "0".repeat(64) }),
	// a CC BY item pinned as CC0: the source no longer agrees, never kept
	pin({
		id: "starter_bgm_now_by",
		source_id: "86ebfe5c-3248-47b6-9eba-861661867b4b",
	}),
];

// biome-ignore lint/suspicious/noExplicitAny: HTTP JSON is inspected in integration assertions.
async function call(path: string, init: RequestInit = {}): Promise<any> {
	const res = await fetch(`http://localhost${path}`, {
		...init,
		unix: daemon.socketPath,
	} as RequestInit);
	return { status: res.status, body: await res.json() };
}
const post = (path: string, body: unknown) =>
	call(path, { method: "POST", body: JSON.stringify(body) });

async function runJob(type: string, params: object) {
	const started = await post(`/api/projects/${projectId}/jobs`, {
		type,
		params,
	});
	if (started.status !== 200) return started;
	for (let n = 0; n < 30; n++) {
		const job = (await call(`/api/jobs/${started.body.job.id}?wait=2`)).body
			.job;
		if (!["queued", "running"].includes(job.status)) return job;
	}
	throw new Error("starter job timeout");
}

beforeAll(async () => {
	fake = startFakeAudioSearch();
	root = mkdtempSync("/tmp/fc-starter-");
	const list = join(root, "starter.json");
	writeFileSync(list, JSON.stringify({ sounds: PINS }));
	process.env.FISHCUT_API_FAKE_ONLY = "1";
	process.env.FISHCUT_API_BASE_OPENVERSE = fake.base;
	process.env.FISHCUT_API_BASE_FREESOUND = fake.base;
	process.env.FISHCUT_KEY_STORE = "memory";
	process.env.FISHCUT_STARTER_SOUNDS = list;
	process.env.FISHCUT_LIBRARY_AUDIO_DIR = join(root, "no-shared-library");
	daemon = new Daemon({ dataDir: join(root, "data"), gitSha: "test" });
	daemon.start();
	projectId = (
		await post("/api/projects/open", {
			path: join(root, "project"),
			create: true,
			name: "starter",
		})
	).body.project.id;
});
afterAll(async () => {
	await daemon.stop();
	fake.stop();
	for (const k of ENV)
		if (previous[k] === undefined) delete process.env[k];
		else process.env[k] = previous[k];
	rmSync(root, { recursive: true, force: true });
});

describe("the repository's pinned list", () => {
	test("CC0 Openverse items only, none from Freesound, every id once, about 20 sound effects and 10 songs", () => {
		expect(readStarterSounds({ sounds: [...STARTER_SOUNDS] })).toHaveLength(
			STARTER_SOUNDS.length,
		);
		for (const s of STARTER_SOUNDS) {
			expect(s.source).toBe("openverse");
			expect(s.via).not.toBe("freesound");
			expect(s.license_id).toBe("CC0-1.0");
		}
		const sfx = STARTER_SOUNDS.filter((s) => s.kind === "sfx");
		const bgm = STARTER_SOUNDS.filter((s) => s.kind === "bgm");
		expect(sfx.length).toBeLessThanOrEqual(25);
		expect(bgm.length).toBeLessThanOrEqual(15);
		for (const s of bgm) {
			expect(s.duration_ms).toBeGreaterThanOrEqual(15_000);
			expect(s.duration_ms).toBeLessThanOrEqual(60_000);
		}
	});

	test("one sound is the default for each frame sound: a song and a sound effect (#2812)", () => {
		expect(
			STARTER_SOUNDS.filter((s) => s.default_for).map((s) => [
				s.default_for,
				s.kind,
			]),
		).toEqual([
			["card_sfx", "sfx"],
			["bgm", "bgm"],
		]);
		const list = (over: Partial<StarterSound>[]) => () =>
			readStarterSounds({ sounds: over.map(pin) });
		expect(list([{ default_for: "bgm" }])).not.toThrow();
		expect(list([{ default_for: "card_sfx" }])).toThrow("default_for");
		expect(list([{ default_for: "voice" as "bgm" }])).toThrow("default_for");
		expect(
			list([
				{ default_for: "bgm" },
				{ id: "starter_bgm_other", default_for: "bgm" },
			]),
		).toThrow("default_for bgm twice");
	});

	test("a pin from Freesound, under another license or without its sha256 is refused", () => {
		const bad = (over: object) => () =>
			readStarterSounds({ sounds: [{ ...pin({}), ...over }] });
		expect(bad({ via: "freesound" })).toThrow("Freesound");
		expect(bad({ license_id: "CC-BY-4.0" })).toThrow("CC0-1.0");
		expect(bad({ sha256: "" })).toThrow("sha256");
		expect(() => readStarterSounds({ sounds: [pin({}), pin({})] })).toThrow(
			"twice",
		);
	});
});

describe("기본 소리 묶음", () => {
	test("not asked yet; declining is kept and does not take anything", async () => {
		const first = await call("/api/library/starter");
		expect(first.body).toMatchObject({
			answer: null,
			total: 3,
			installed: 0,
			bgm: 3,
		});
		expect(
			(await post("/api/library/starter", { answer: "installed" })).status,
		).toBe(400);
		const declined = await post("/api/library/starter", {
			answer: "declined",
		});
		expect(declined.body.answer).toBe("declined");
		expect((await call("/api/library/audio")).body.sounds).toEqual([]);
	});

	test("the job waits out the rate limits of the source and of its file host and keeps only the pins whose bytes match; the library lists them, the import keeps the 출처 기록", async () => {
		// the source's rate limit at first, then the file host's own (#2801): the worker waits what Retry-After says
		// and asks again
		fake.fail = { status: 429, headers: { "retry-after": "1" }, times: 1 };
		fake.mediaFail = { status: 429, headers: { "retry-after": "2" }, times: 1 };
		const job = await runJob("library.install_starter", {});
		expect(job).toMatchObject({ status: "done", error: null });
		expect(job.notes).toContain("rate limited: waiting 1 s");
		expect(job.notes).toContain("rate limited: waiting 2 s");
		expect(job.result).toMatchObject({ added: 1, installed: 1, total: 3 });
		expect(
			job.result.failed.map((f: { id: string; error: string }) => [
				f.id,
				f.error.split(":")[0],
			]),
		).toEqual([
			["starter_bgm_wrong_bytes", "sha256_mismatch"],
			["starter_bgm_now_by", "changed"],
		]);
		const data = join(root, "data", "library");
		expect(
			existsSync(join(data, "audio", "starter", "starter_bgm_sonata.wav")),
		).toBe(true);
		expect((await call("/api/library/starter")).body).toMatchObject({
			answer: "installed",
			installed: 1,
		});

		const sounds = (await call("/api/library/audio")).body.sounds;
		expect(sounds).toEqual([
			expect.objectContaining({
				id: "starter_bgm_sonata",
				kind: "bgm",
				name: "Frederic Chopin Piano Sonata No.2",
				artist: "Frederic Chopin",
				available: true,
			}),
		]);
		const one = (await call("/api/library/audio/starter_bgm_sonata")).body;
		expect(one).toMatchObject({ listed: true, available: true });
		const file = await fetch(`http://localhost${one.url}`, {
			unix: daemon.socketPath,
		} as RequestInit);
		const bytes = new Uint8Array(await file.arrayBuffer());
		expect(createHash("sha256").update(bytes).digest("hex")).toBe(tone);

		const imported = await call(
			`/api/projects/${projectId}/import?name=${one.file_name}`,
			{
				method: "POST",
				body: bytes,
				headers: { "content-type": "application/octet-stream" },
			},
		);
		expect(imported.status).toBe(200);
		expect(imported.body.asset.provenance.params).toMatchObject({
			source: "openverse",
			source_id: "d96f3587-c79d-4ad2-94f4-6871fd75bb05",
			license_id: "CC0-1.0",
			// the record is what the source says at fetch time
			author: "Frédéric Chopin",
		});

		// a second run fetches nothing already here
		const again = await runJob("library.install_starter", {});
		expect(again.result).toMatchObject({ added: 0, installed: 1 });
	}, 30000);

	test("refuses params", async () => {
		const bad = await post(`/api/projects/${projectId}/jobs`, {
			type: "library.install_starter",
			params: { ids: ["x"] },
		});
		expect(bad.status).toBe(400);
	});
});
