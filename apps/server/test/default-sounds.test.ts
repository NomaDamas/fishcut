// 기본 소리 (#2812) through the daemon: a machine that has none of the sounds the frame names gets the music and the
// title card's sound without a key, each fetched once from the pinned CC0 list and laid with one history entry; a
// machine that has the frame's own sound keeps using it. The pins point at the local fake Openverse
// (packages/core/providers/test/fake-audio-search.ts); FISHCUT_API_FAKE_ONLY=1 refuses any other address.
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "bun:test";
import { createHash } from "node:crypto";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
	endOf,
	type Segment,
	type VideoDocument,
} from "@fishcut/core/document";
import type { StarterSound } from "@fishcut/core/library/starter-sounds";
import {
	type FakeAudioSearch,
	startFakeAudioSearch,
	toneWav,
} from "../../../packages/core/providers/test/fake-audio-search.ts";
import { Daemon } from "../src/daemon.ts";

let root: string;
let daemon: Daemon;
let fake: FakeAudioSearch;
let projects = 0;
const ENV = [
	"FISHCUT_API_FAKE_ONLY",
	"FISHCUT_API_BASE_OPENVERSE",
	"FISHCUT_KEY_STORE",
	"FISHCUT_STARTER_SOUNDS",
	"FISHCUT_LIBRARY_AUDIO_DIR",
] as const;
const previous = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
/** The one file the fake serves: 4 s, so the music of a 10 s video is laid three times. */
const SOUND = toneWav(4);
const sha256 = (bytes: Uint8Array) =>
	createHash("sha256").update(bytes).digest("hex");
const pin = (over: Partial<StarterSound>): StarterSound => ({
	id: "starter_bgm_sonata",
	kind: "bgm",
	default_for: "bgm",
	use_for: ["cinematic"],
	source: "openverse",
	source_id: "d96f3587-c79d-4ad2-94f4-6871fd75bb05",
	via: "wikimedia_audio",
	sha256: sha256(SOUND),
	bytes: SOUND.length,
	duration_ms: 4000,
	license_id: "CC0-1.0",
	license_url: "https://creativecommons.org/publicdomain/zero/1.0/",
	title: "Piano Sonata",
	author: "Frederic Chopin",
	source_url: "https://commons.wikimedia.org/w/index.php?curid=1",
	...over,
});
const BGM = pin({});
const DING = pin({
	id: "starter_sfx_ding",
	kind: "sfx",
	default_for: "card_sfx",
	title: "Ding",
});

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

async function runJob(id: string, params: object) {
	const started = await post(`/api/projects/${id}/jobs`, {
		type: "frame.default_sound",
		params,
	});
	if (started.status !== 200) return started;
	for (let n = 0; n < 30; n++) {
		const job = (await call(`/api/jobs/${started.body.job.id}?wait=2`)).body
			.job;
		if (!["queued", "running"].includes(job.status)) return job;
	}
	throw new Error("the job did not end");
}

const read = async (id: string) => {
	const { project, doc } = (await call(`/api/projects/${id}`)).body as {
		project: { undo: { label: string }[] };
		doc: VideoDocument;
	};
	return { project, doc };
};
const on = (doc: VideoDocument, track: string): readonly Segment[] =>
	doc.tracks.find((t) => t.id === track)?.segments ?? [];

/** A 10 s letterbox video: a script, the title with its card, and a voice. */
async function video(o: { title?: boolean } = {}): Promise<string> {
	const n = ++projects;
	const id = (
		await post("/api/projects/open", {
			path: join(root, `project-${n}`),
			create: true,
			name: `video ${n}`,
		})
	).body.project.id;
	const applied = await post(`/api/projects/${id}/apply`, {
		label: "setup",
		commands: [
			{
				type: "frame.apply",
				params: { frame: "letterbox", style: "dev-demo" },
			},
			{
				type: "script.set",
				params: {
					lines: [
						{ id: "l1", text: "터미널 하나로 끝내는 영상 편집" },
						{ id: "l2", text: "명령 한 줄이면 다 바뀜" },
					],
				},
			},
			...(o.title === false
				? []
				: [
						{
							type: "frame.set_title",
							params: {
								frame: "letterbox",
								style: "dev-demo",
								lines: ["터미널 하나로", "끝내는 영상 편집"],
							},
						},
					]),
			{
				type: "segment.add",
				params: {
					track_id: "trk_narration",
					id: "seg_voice",
					at_us: 0,
					duration_us: 10_000_000,
					asset: {
						kind: "placeholder",
						props: { for_kind: "audio" },
						provenance: { provider: "import", recipe_hash: "d".repeat(64) },
					},
				},
			},
		],
	});
	expect(applied.status).toBe(200);
	return id;
}

beforeAll(() => {
	fake = startFakeAudioSearch();
	fake.wav = SOUND;
	root = mkdtempSync("/tmp/fc-default-");
	const list = join(root, "starter.json");
	writeFileSync(
		list,
		JSON.stringify({
			sounds: [
				BGM,
				DING,
				pin({ id: "starter_bgm_other", default_for: undefined }),
			],
		}),
	);
	process.env.FISHCUT_API_FAKE_ONLY = "1";
	process.env.FISHCUT_API_BASE_OPENVERSE = fake.base;
	process.env.FISHCUT_KEY_STORE = "memory";
	process.env.FISHCUT_STARTER_SOUNDS = list;
});
let machines = 0;
/** A machine that has nothing yet, or the shared library named. */
async function machine(library?: string) {
	await daemon?.stop();
	process.env.FISHCUT_LIBRARY_AUDIO_DIR =
		library ?? join(root, "no-shared-library");
	daemon = new Daemon({
		dataDir: join(root, `data-${++machines}`),
		gitSha: "test",
	});
	daemon.start();
	fake.requests.length = 0;
	fake.fail = undefined;
	fake.mediaFail = undefined;
	fake.wav = SOUND;
}
beforeEach(() => machine());
afterAll(async () => {
	await daemon.stop();
	fake.stop();
	for (const k of ENV)
		if (previous[k] === undefined) delete process.env[k];
		else process.env[k] = previous[k];
	rmSync(root, { recursive: true, force: true });
});

describe("a machine with none of the frame's sounds", () => {
	test("the music comes once without a key and plays under the whole video, one history entry", async () => {
		const id = await video();
		expect(
			(await call(`/api/projects/${id}/default-sounds`)).body,
		).toMatchObject({
			bgm: {
				id: "starter_bgm_sonata",
				name: "Piano Sonata",
				artist: "Frederic Chopin",
				available: false,
				bytes: SOUND.length,
			},
			card_sfx: { id: "starter_sfx_ding", available: false },
		});
		const before = await read(id);
		const job = await runJob(id, { role: "bgm" });
		expect(job).toMatchObject({
			status: "done",
			error: null,
			result: {
				role: "bgm",
				sound: { id: "starter_bgm_sonata", name: "Piano Sonata" },
				fetched: true,
				duration_us: 4_000_000,
			},
		});
		const { doc, project } = await read(id);
		expect(on(doc, "trk_bgm").map((s) => [s.at_us, endOf(s)])).toEqual([
			[0, 4_000_000],
			[4_000_000, 8_000_000],
			[8_000_000, 10_000_000],
		]);
		expect(project.undo.length).toBe(before.project.undo.length + 1);
		expect(project.undo.map((e) => e.label)).toContain("기본 음악");
		// the asset goes by the song's title and names where it came from, under its license
		const asset = doc.assets.find(
			(a) => a.id === on(doc, "trk_bgm")[0]?.asset_id,
		);
		expect(asset).toMatchObject({
			kind: "audio",
			name: "Piano Sonata",
			provenance: {
				provider: "openverse",
				params: { license_id: "CC0-1.0", author: "Frédéric Chopin" },
			},
		});
		expect(
			existsSync(join(root, `project-${projects}`, asset?.source?.path ?? "")),
		).toBe(true);
		// one item looked up and one file fetched, not the whole list, and no question answered for the person
		expect(fake.requests).toHaveLength(2);
		expect((await call("/api/library/starter")).body).toMatchObject({
			answer: null,
			installed: 1,
		});
		// one undo takes all of it away
		await post(`/api/projects/${id}/undo`, {});
		expect(on((await read(id)).doc, "trk_bgm")).toEqual([]);

		// the next video finds it here
		fake.requests.length = 0;
		const next = await video();
		expect(
			(await call(`/api/projects/${next}/default-sounds`)).body.bgm,
		).toMatchObject({ id: "starter_bgm_sonata", available: true, bytes: null });
		const again = await runJob(next, { role: "bgm" });
		expect(again.result.fetched).toBe(false);
		expect(on((await read(next)).doc, "trk_bgm")).toHaveLength(3);
		// asked for again it is the same asset, not another copy of the file
		const count = (await read(next)).doc.assets.length;
		await runJob(next, { role: "bgm" });
		expect((await read(next)).doc.assets).toHaveLength(count);
		expect(fake.requests).toEqual([]);
	}, 60_000);

	test("the card's sound lands on the title line's first word + 0.6 s", async () => {
		const id = await video();
		const job = await runJob(id, { role: "card_sfx" });
		expect(job).toMatchObject({ status: "done", error: null });
		const { doc } = await read(id);
		const [placed, ...rest] = on(doc, "trk_sfx");
		expect(rest).toEqual([]);
		expect(placed).toMatchObject({
			id: "seg_card_sfx",
			duration_us: 4_000_000,
			anchors: {
				start: { word_id: "l1.w1", edge: "start", offset_us: 600_000 },
			},
		});
	}, 30_000);

	test("what cannot be laid is refused before anything is fetched", async () => {
		const untitled = await video({ title: false });
		const refused = await runJob(untitled, { role: "card_sfx" });
		expect(refused.status).toBe(422);
		expect(refused.body.error.message).toContain("title card");
		expect((await runJob(untitled, { role: "voice" })).status).toBe(400);
		expect((await runJob(untitled, {})).status).toBe(400);
		const blank = (
			await post("/api/projects/open", {
				path: join(root, `blank-${++projects}`),
				create: true,
				name: "blank",
			})
		).body.project.id;
		expect((await runJob(blank, { role: "bgm" })).body.error.message).toContain(
			"no frame",
		);
		expect(
			(await call(`/api/projects/${blank}/default-sounds`)).body,
		).toMatchObject({ bgm: null, card_sfx: null });
		expect(fake.requests).toEqual([]);
	}, 30_000);

	test("a file that does not come, or is not the pinned one, changes nothing and says why", async () => {
		const id = await video();
		const before = (await read(id)).doc;
		fake.fail = { status: 503 };
		const down = await runJob(id, { role: "bgm" });
		expect(down.status).toBe("failed");
		expect(down.error).toContain("503");
		fake.fail = undefined;
		fake.wav = toneWav(3);
		const other = await runJob(id, { role: "bgm" });
		expect(other.status).toBe("failed");
		expect(other.error).toContain("sha256_mismatch");
		expect((await read(id)).doc).toEqual(before);
		expect((await call("/api/library/starter")).body.installed).toBe(0);
	}, 60_000);
});

describe("a machine that has the frame's own sound", () => {
	test("keeps using it, without the network", async () => {
		const library = join(root, "shared", "audio");
		mkdirSync(join(library, "bgm"), { recursive: true });
		writeFileSync(join(library, "bgm", "own.wav"), toneWav(12));
		writeFileSync(
			join(library, "index.jsonl"),
			`${JSON.stringify({ id: "bgm_009", kind: "bgm", name: "Own song", path: "audio/bgm/own.wav", artist: "Someone", duration: 12, use_for: [], tier: "core" })}\n`,
		);
		await machine(library);
		const id = await video();
		expect(
			(await call(`/api/projects/${id}/default-sounds`)).body,
		).toMatchObject({
			bgm: { id: "bgm_009", name: "Own song", available: true, bytes: null },
			// this one is only named by the frame, so the pinned one stands in
			card_sfx: { id: "starter_sfx_ding", available: false },
		});
		const job = await runJob(id, { role: "bgm" });
		expect(job).toMatchObject({
			status: "done",
			result: { sound: { id: "bgm_009" }, fetched: false },
		});
		const { doc } = await read(id);
		expect(on(doc, "trk_bgm").map((s) => [s.at_us, endOf(s)])).toEqual([
			[0, 10_000_000],
		]);
		// the name a project bundle knows a shared library sound by
		expect(
			doc.assets.find((a) => a.id === on(doc, "trk_bgm")[0]?.asset_id)?.name,
		).toBe("bgm_009-own.wav");
		expect(fake.requests).toEqual([]);
	}, 30_000);
});
