// 자동 자막 in a draft project (#1715): `captions.generate` ends `done` and its subtitles are in the CapCut draft as
// CapCut captions (the entry `capcut caption add` makes), at the heard words' times; one undo gives the draft back;
// an end whose `lsof` answer is not fresh still writes (#1582's B for this job and for 이중 언어 자막 of those
// subtitles). The fake transcriber hears the same words in every file, so the draft keeps one 조각 with sound. #1716:
// the tracks a run hears, the characters of a subtitle, the look of two runs read back from CapCut's side, the pause
// rule on a synthetic signal (off: a file ffmpeg cannot read) heard through the project's link to a file outside the
// draft folder, and the draft write a job's start asks for. All values
// plainly fake (synthetic-drafts.ts, lavfi tones).
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
	cpSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join, relative } from "node:path";
import { draftToDocument, NAMESPACE_FILE } from "@fishcut/core/capcut/document";
import { readDraftFolder } from "@fishcut/core/capcut/draft-folder";
import {
	draftSideOf,
	mediaByStat,
	segmentsOutsideDraft,
	startDraftProject,
	thisMacCache,
} from "@fishcut/core/capcut/draft-sync";
import { entriesOf } from "@fishcut/core/capcut/entries";
import { syntheticDrafts } from "@fishcut/core/capcut/synthetic-drafts";
import type { VideoDocument } from "@fishcut/core/document";
import { FFMPEG } from "@fishcut/core/ffmpeg";
import { Daemon } from "../src/daemon.ts";

const SLOW = 60_000;
const FAKES = ["fake-transcribe.ts", "fake-translate.ts"].map((f) =>
	join(import.meta.dir, "../../../packages/core/providers/test", f),
);

let root: string;
let daemon: Daemon;
let token = "";
/** Drafts whose `lsof` gives no answer (the daemon cannot know who has them open). */
const unanswered = new Set<string>();
// Script the two lookups deterministically: one when the request starts, one before applying its result.
const finishLookups = new Map<string, { pid: string; command: string }[][]>();
const previous = {
	modules: process.env.FISHCUT_PROVIDER_MODULES,
	transcript: process.env.FISHCUT_FAKE_TRANSCRIPT,
};

// biome-ignore lint/suspicious/noExplicitAny: tests read the daemon's JSON
type Answer = { status: number; body: any };

async function local(path: string, body?: unknown): Promise<Answer> {
	const r = await fetch(`http://localhost${path}`, {
		method: body === undefined ? "GET" : "POST",
		...(body !== undefined ? { body: JSON.stringify(body) } : {}),
		unix: daemon.socketPath,
	} as RequestInit);
	return { status: r.status, body: await r.json() };
}

/** Over the port with the token: the screen. */
async function screen(path: string, body?: unknown): Promise<Answer> {
	const r = await fetch(`${daemon.url}${path}`, {
		method: body === undefined ? "GET" : "POST",
		...(body !== undefined ? { body: JSON.stringify(body) } : {}),
		headers: { authorization: `Bearer ${token}` },
	});
	return { status: r.status, body: await r.json() };
}

const at = (id: string, rest = "") => `/api/projects/${id}${rest}`;

/** On fake-clip-1's clock (the draft plays its 1 s .. 4 s at 0 s .. 3 s), off the 30 fps frame grid. */
const w = (text: string, from: number, to: number) => ({
	text,
	start_us: Math.round(from * 1e6),
	end_us: Math.round(to * 1e6),
});
const WORDS = [
	w("잘린", 0.2, 0.6),
	w("안녕하세요.", 1.2345, 1.71),
	w("오늘은", 1.9012, 2.3),
	w("자막을", 2.31, 2.777),
	w("만듭니다.", 2.8, 3.2),
	w("다음", 3.4, 3.6),
];
/**
 * The subtitles those words give on the timeline (file time - 1 s), worked out by hand from CAPTION_RULES: a sentence
 * end starts a new cue, a cue runs on into a gap under 0.3 s, and times go to the start of their 30 fps frame
 * (233 334 us is frame 7's first whole microsecond). The word before the played part is not heard.
 */
const EXPECTED: [string, number, number][] = [
	["안녕하세요.", 233_334, 900_000],
	["오늘은 자막을 만듭니다.", 900_000, 2_400_000],
	["다음", 2_400_000, 2_600_000],
];

let n = 0;
/**
 * A draft project of synthetic-basic where only fake-clip-1 sounds: fake-clip-2 and the music are at volume 0 (or
 * only fake-clip-2 with `music`). `src` is the folder of drafts whose media it plays (`src-wav`: fake-clip-1 is a
 * synthetic signal with pauses).
 */
async function draftProject(
	o: { src?: string; music?: boolean } = {},
): Promise<{
	draft: string;
	dir: string;
	id: string;
}> {
	const draft = join(root, "drafts", `fishcut-test-captions-${n}`);
	const dir = join(root, "projects", `p${n++}`);
	cpSync(join(root, o.src ?? "src", "synthetic-basic"), draft, {
		recursive: true,
	});
	const folder = readDraftFolder(draft);
	const plain = JSON.parse(
		JSON.stringify(
			draftToDocument(folder, { media: mediaByStat, cache: thisMacCache() })
				.doc,
		),
	) as VideoDocument;
	startDraftProject(dir, {
		draft,
		source: folder,
		doc: { ...plain, id: crypto.randomUUID() },
		documentId: plain.id,
	});
	const opened = await local("/api/projects/open", { path: dir });
	expect(opened.body.error).toBeUndefined();
	const id = opened.body.project.id as string;
	await daemon.projects.get(id)?.holdersLookedUp();
	const doc = (await screen(at(id))).body.doc as VideoDocument;
	const sounding = doc.tracks
		.flatMap((t) => t.segments)
		.filter(
			(s) =>
				(s.kind === "audio" && !o.music) || (s.kind === "video" && s.at_us > 0),
		);
	expect(sounding).toHaveLength(o.music ? 1 : 2);
	const quiet = await screen(at(id, "/apply"), {
		commands: sounding.map((s) => ({
			type: "segment.set_audio",
			params: { segment_id: s.id, props: { volume: 0 } },
		})),
	});
	expect(quiet.status).toBe(200);
	return { draft, dir, id };
}

/** The draft as CapCut reads it: its own files, without fishcut.json. */
function capcutSide(draft: string): VideoDocument {
	const folder = readDraftFolder(draft);
	return draftToDocument(
		{
			...folder,
			files: folder.files.filter((f) => f.path !== NAMESPACE_FILE),
		},
		{ media: mediaByStat, cache: thisMacCache() },
	).doc as VideoDocument;
}

/** The words and times of the text 조각 on tracks named `name` (자막), in time order. */
function captionsOf(doc: VideoDocument, name = "자막"): (string | number)[][] {
	return doc.tracks
		.filter((t) => t.name === name)
		.flatMap((t) => t.segments)
		.map((s) => [
			String(doc.assets.find((a) => a.id === s.asset_id)?.props.text),
			s.at_us,
			s.at_us + s.duration_us,
		])
		.sort((a, b) => Number(a[1]) - Number(b[1]));
}

/** Each picture track as its layer and the times of its 조각: the same in the draft and the document, ids aside. */
function pictureLayers(d: VideoDocument): string[] {
	return d.tracks
		.filter((t) => t.type === "visual")
		.map(
			(t) =>
				`${t.layer}:${t.segments.map((s) => `${s.at_us}+${s.duration_us}`).join(",")}`,
		)
		.sort();
}

/**
 * The invariant of every step of a draft project (as in capcut-draft-job-results.test.ts): the draft read without
 * fishcut.json has the document's picture layers, and no 조각 of the document is outside the draft.
 */
function layersHold(p: { id: string; draft: string }): void {
	const doc = daemon.projects.get(p.id)?.doc as VideoDocument;
	expect(pictureLayers(capcutSide(p.draft))).toEqual(
		pictureLayers(draftSideOf(doc)),
	);
	expect(segmentsOutsideDraft(doc)).toEqual([]);
}

/** Every entry undone and done again, one by one: each step 200 and the layers hold after it. */
async function walkBackAndForth(p: { id: string; draft: string }) {
	const n = ((await screen(at(p.id))).body.project.undo as unknown[]).length;
	for (const path of [
		...Array<string>(n).fill("/undo"),
		...Array<string>(n).fill("/redo"),
	]) {
		const r = await screen(at(p.id, path), {});
		expect({ path, status: r.status, error: r.body.error }).toEqual({
			path,
			status: 200,
			error: undefined,
		});
		layersHold(p);
	}
}

/** The bytes of CapCut's own files of the draft (fishcut.json aside), as one digest. */
function capcutFiles(draft: string): string {
	const out: string[] = [];
	const walk = (d: string, rel: string) => {
		for (const e of readdirSync(d, { withFileTypes: true }).sort((a, b) =>
			a.name.localeCompare(b.name),
		)) {
			const r = rel === "" ? e.name : `${rel}/${e.name}`;
			if (r === NAMESPACE_FILE) continue;
			if (e.isDirectory()) walk(join(d, e.name), r);
			else out.push(`${r}:${readFileSync(join(d, e.name), "base64")}`);
		}
	};
	walk(draft, "");
	return createHash("sha256").update(out.join("\n")).digest("hex");
}

async function finished(jobId: string): Promise<{
	status: string;
	error?: unknown;
	notes?: string[];
	result?: {
		captions?: number;
		segment_ids?: string[];
		pauses_measured?: number;
		starts_moved?: number;
		draft?: { backup: string | null; verified: boolean };
	};
}> {
	return (await screen(`/api/jobs/${jobId}?wait=60`)).body.job;
}

const generate = (id: string, replace = false) =>
	screen(at(id, "/jobs"), {
		type: "captions.generate",
		params: { model: "fake-transcribe-model", language: "ko", replace },
	});

beforeAll(async () => {
	root = realpathSync(mkdtempSync(join("/tmp", "fc-draft-captions.")));
	process.env.FISHCUT_PROJECTS_DIR = join(root, "fishcut-projects");
	process.env.FISHCUT_PROVIDER_MODULES = FAKES.join(":");
	const transcript = join(root, "words.json");
	writeFileSync(transcript, JSON.stringify(WORDS));
	process.env.FISHCUT_FAKE_TRANSCRIPT = transcript;
	const media = join(root, "media");
	mkdirSync(media, { recursive: true });
	for (const f of ["fake-clip-1.mp4", "fake-clip-2.mp4", "fake-music.mp3"])
		writeFileSync(join(media, f), `fake bytes of ${f}`);
	// fake-clip-1 as a signal: a tone with a 0.1 s hum at 1.75 s (file clock), a pause 35 dB below the tone's peak
	const wavMedia = join(root, "media-wav");
	mkdirSync(wavMedia, { recursive: true });
	for (const f of ["fake-clip-2.mp4", "fake-music.mp3"])
		writeFileSync(join(wavMedia, f), `fake bytes of ${f}`);
	const tone = Bun.spawn(
		[
			FFMPEG,
			"-nostdin",
			"-y",
			"-v",
			"error",
			"-f",
			"lavfi",
			"-i",
			"aevalsrc='if(between(t,1.75,1.85),0.006*sin(2*PI*120*t),0.5*sin(2*PI*440*t))':s=24000:d=8",
			"-c:a",
			"pcm_s16le",
			"-f",
			"wav",
			join(wavMedia, "fake-clip-1.mp4"),
		],
		{ stderr: "pipe" },
	);
	if ((await tone.exited) !== 0)
		throw new Error(await new Response(tone.stderr).text());
	for (const [rel, text] of Object.entries(syntheticDrafts()))
		for (const [src, dir] of [
			["src", media],
			["src-wav", wavMedia],
		] as const) {
			const file = join(root, src, rel);
			mkdirSync(join(file, ".."), { recursive: true });
			writeFileSync(file, text.replaceAll("/synthetic-media", dir), "utf8");
		}
	daemon = new Daemon({
		dataDir: join(root, "data"),
		socket: join(root, "d.sock"),
		gitSha: "test",
		draftHolders: async (draft) =>
			finishLookups.get(draft)?.shift() ??
			(unanswered.has(draft) ? undefined : []),
	});
	daemon.start();
	token = JSON.parse(
		readFileSync(join(root, "data/daemon.json"), "utf8"),
	).token;
});

afterAll(async () => {
	await daemon.stop();
	for (const [key, value] of [
		["FISHCUT_PROVIDER_MODULES", previous.modules],
		["FISHCUT_FAKE_TRANSCRIPT", previous.transcript],
	] as const)
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	rmSync(root, { recursive: true, force: true });
});

describe("자동 자막 in a draft project (#1715)", () => {
	test(
		"the job ends done, the draft has CapCut captions at the heard times, and one undo gives the draft back",
		async () => {
			const p = await draftProject();
			const before = capcutFiles(p.draft);
			// the draft's own text 조각 on its track named 자막 stays: the subtitles go on a new 자막 track
			const own = captionsOf(capcutSide(p.draft));
			expect(own).toHaveLength(1);
			const after = [...own, ...EXPECTED].sort(
				(a, b) => Number(a[1]) - Number(b[1]),
			);
			const started = await generate(p.id);
			expect(started.status).toBeLessThan(300);
			const job = await finished(started.body.job.id);
			expect({ status: job.status, error: job.error }).toEqual({
				status: "done",
				error: null,
			});
			expect(job.result?.captions).toBe(EXPECTED.length);
			// the pause rule is off for a file ffmpeg cannot read (#1716): the words keep the provider's times
			expect(job.result).toMatchObject({ pauses_measured: 0, starts_moved: 0 });
			expect(job.notes?.some((m) => m.includes("pauses not measured"))).toBe(
				true,
			);
			expect(captionsOf(capcutSide(p.draft))).toEqual(after);
			// the history's document says the same as the draft read without fishcut.json
			expect(
				captionsOf(daemon.projects.get(p.id)?.doc as VideoDocument),
			).toEqual(after);
			// CapCut's own caption entries (the kind `capcut caption add` makes)
			const info = JSON.parse(
				readFileSync(join(p.draft, "draft_info.json"), "utf8"),
			);
			const captions = entriesOf(info, "texts").filter((e) =>
				EXPECTED.some(([words]) => String(e.content).includes(String(words))),
			);
			expect(captions.map((e) => e.type)).toEqual(
				EXPECTED.map(() => "subtitle"),
			);
			layersHold(p);
			const undo = await screen(at(p.id, "/undo"), {});
			expect(undo.status).toBe(200);
			expect(capcutFiles(p.draft)).toBe(before);
			expect((await screen(at(p.id, "/redo"), {})).status).toBe(200);
			await walkBackAndForth(p);
		},
		SLOW,
	);

	// #1715 (0ea39c258): both jobs must check who holds the draft when the result is ready to write.
	test(
		"generated caption jobs respect a newly opened draft and write only when it is free at completion",
		async () => {
			for (const type of ["captions.generate", "captions.translate"]) {
				for (const blocked of [false, true]) {
					const p = await draftProject();
					if (type === "captions.translate") {
						const made = await generate(p.id, true);
						expect((await finished(made.body.job.id)).status).toBe("done");
					}
					const before = capcutFiles(p.draft);
					const answers = [
						[],
						blocked ? [{ pid: "4123", command: "CapCut" }] : [],
					];
					finishLookups.set(p.draft, answers);
					try {
						const started =
							type === "captions.generate"
								? await generate(p.id, true)
								: await screen(at(p.id, "/jobs"), {
										type,
										params: {
											language: "en",
											from: "ko",
											model: "fake-translate-model",
										},
									});
						expect(started.status).toBeLessThan(300);
						const job = await finished(started.body.job.id);
						expect(answers).toHaveLength(0);
						if (blocked) {
							expect(job.status).toBe("failed");
							expect(String(job.error)).toContain("4123");
							expect(capcutFiles(p.draft)).toBe(before);
						} else {
							expect(job.status).toBe("done");
							const lines = captionsOf(
								capcutSide(p.draft),
								type === "captions.generate" ? "자막" : "자막 en",
							);
							expect(lines).toEqual(
								type === "captions.generate"
									? EXPECTED
									: EXPECTED.map(([word, from, to]) => [
											`[en] ${word}`,
											from,
											to,
										]),
							);
						}
					} finally {
						finishLookups.delete(p.draft);
					}
				}
			}
		},
		SLOW,
	);

	test(
		"an end whose lsof answer is not fresh still writes: the job takes the draft's turn (#1582)",
		async () => {
			const p = await draftProject();
			const own = captionsOf(capcutSide(p.draft));
			// the start's lsof gives no answer; it answers again while the work runs
			unanswered.add(p.draft);
			const started = await generate(p.id);
			unanswered.delete(p.draft);
			expect(started.status).toBeLessThan(300);
			const job = await finished(started.body.job.id);
			expect({ status: job.status, error: job.error }).toEqual({
				status: "done",
				error: null,
			});
			expect(captionsOf(capcutSide(p.draft))).toEqual(
				[...own, ...EXPECTED].sort((a, b) => Number(a[1]) - Number(b[1])),
			);
		},
		SLOW,
	);

	test(
		"a second run with replace takes the place of the first in the draft",
		async () => {
			const p = await draftProject();
			for (const replace of [false, true]) {
				const started = await generate(p.id, replace);
				expect(started.status).toBeLessThan(300);
				expect((await finished(started.body.job.id)).status).toBe("done");
			}
			// the draft's own text 조각 on its track named 자막 went with the first run's subtitles
			expect(captionsOf(capcutSide(p.draft))).toEqual(EXPECTED);
		},
		SLOW,
	);

	test(
		"이중 언어 자막 of those subtitles reaches the draft too, also when lsof had no answer at its start",
		async () => {
			const p = await draftProject();
			const made = await generate(p.id);
			expect((await finished(made.body.job.id)).status).toBe("done");
			const translate = () =>
				screen(at(p.id, "/jobs"), {
					type: "captions.translate",
					params: { language: "en", from: "ko", model: "fake-translate-model" },
				});
			const fresh = await translate();
			expect(fresh.status).toBeLessThan(300);
			expect((await finished(fresh.body.job.id)).status).toBe("done");
			unanswered.add(p.draft);
			const late = await translate();
			unanswered.delete(p.draft);
			expect(late.status).toBeLessThan(300);
			const job = await finished(late.body.job.id);
			expect({ status: job.status, error: job.error }).toEqual({
				status: "done",
				error: null,
			});
			// the fake provider answers "[en] <line>"; translating again replaced the first translation
			expect(captionsOf(capcutSide(p.draft), "자막 en")).toEqual(
				EXPECTED.map(([words, from, to]) => [`[en] ${words}`, from, to]),
			);
			const info = JSON.parse(
				readFileSync(join(p.draft, "draft_info.json"), "utf8"),
			);
			// a translation copies its source's look but not its seed: CapCut gets plain texts, not captions
			expect(
				entriesOf(info, "texts")
					.filter((e) => String(e.content).includes("[en]"))
					.map((e) => e.type),
			).toEqual(EXPECTED.map(() => "text"));
			layersHold(p);
			await walkBackAndForth(p);
		},
		SLOW,
	);
});

/** The 자동 자막 job with params, from the screen or (with `capcut`) from this machine's socket. */
const run = (
	id: string,
	params: { [key: string]: unknown },
	capcut?: { [key: string]: unknown },
) =>
	(capcut ? local : screen)(at(id, "/jobs"), {
		type: "captions.generate",
		params: { model: "fake-transcribe-model", language: "ko", ...params },
		...(capcut ? { capcut } : {}),
	});

async function done(started: Answer) {
	expect({ status: started.status, error: started.body.error }).toEqual({
		status: 200,
		error: undefined,
	});
	const job = await finished(started.body.job.id);
	expect({ status: job.status, error: job.error }).toEqual({
		status: "done",
		error: null,
	});
	return job;
}

/** The ids of the draft project's picture track that plays the clips and of its audio track. */
function trackIds(id: string): { video: string; audio: string } {
	const doc = daemon.projects.get(id)?.doc as VideoDocument;
	const of = (kind: string) =>
		doc.tracks.find((t) => t.segments.some((s) => s.kind === kind))
			?.id as string;
	return { video: of("video"), audio: of("audio") };
}

describe("자동 자막 options in a draft project (#1716)", () => {
	test(
		"track_ids: a run hears only the tracks it names; an unknown or empty list is refused before it starts",
		async () => {
			const p = await draftProject({ music: true });
			const { video, audio } = trackIds(p.id);
			await done(await run(p.id, { track_ids: [video], replace: true }));
			// fake-clip-1 plays its file's 1 s .. 4 s from 0 s: the words 1 s earlier, the first one not played
			expect(captionsOf(capcutSide(p.draft))).toEqual(EXPECTED);
			await done(await run(p.id, { track_ids: [audio], replace: true }));
			// the music plays its file from 0 s: the same words at their own times, the first one heard too
			const music = captionsOf(capcutSide(p.draft));
			expect(music[0]).toEqual(["잘린 안녕하세요.", 200_000, 1_900_000]);
			expect(music.map(([words]) => words)).toEqual([
				"잘린 안녕하세요.",
				"오늘은 자막을 만듭니다.",
				"다음",
			]);
			const unknown = await run(p.id, { track_ids: ["no-such-track"] });
			expect([unknown.status, unknown.body.error?.code]).toEqual([
				404,
				"not_found",
			]);
			for (const bad of [[], "x", [1]]) {
				const r = await run(p.id, { track_ids: bad });
				expect([r.status, r.body.error?.code]).toEqual([400, "bad_params"]);
			}
		},
		SLOW,
	);

	test(
		"two runs, two looks: colour, size, outline and place of each run read back from CapCut's side; max_chars bounds a subtitle",
		async () => {
			const p = await draftProject({ music: true });
			const { video, audio } = trackIds(p.id);
			await done(await run(p.id, { track_ids: [video], replace: true }));
			const look = {
				color: "#33CC66",
				font_size: 47.3,
				stroke_color: "#101010",
				stroke_width: 3.7,
				x: 0.05,
				y: 0.36,
			};
			const second = await done(
				await run(p.id, { track_ids: [audio], max_chars: 8, look }),
			);
			const side = capcutSide(p.draft);
			const texts = side.tracks
				.filter((t) => t.name === "자막")
				.flatMap((t) => t.segments.map((s) => ({ t, s })))
				.map(({ t, s }) => ({
					track: t.id,
					segment: s,
					props: side.assets.find((a) => a.id === s.asset_id)?.props ?? {},
				}));
			const first = texts.filter((x) => x.props.color !== "#33CC66");
			const green = texts.filter((x) => x.props.color === "#33CC66");
			// the first run keeps CapCut's caption look; the second has its own
			expect(first.map((x) => x.props.text)).toEqual(
				EXPECTED.map(([words]) => words),
			);
			expect(green).toHaveLength(second.result?.captions ?? -1);
			// 9 characters do not fit 8: 잘린 / 안녕하세요.; 오늘은 자막을 is 7
			expect(green.map((x) => x.props.text)).toEqual([
				"잘린",
				"안녕하세요.",
				"오늘은 자막을",
				"만듭니다.",
				"다음",
			]);
			for (const x of green) {
				expect([...String(x.props.text)].length).toBeLessThanOrEqual(8);
				expect(x.props.stroke_color).toBe("#101010");
				expect(Number(x.props.font_size)).toBeCloseTo(47.3, 6);
				expect(Number(x.props.stroke_width)).toBeCloseTo(3.7, 6);
				expect(Number(x.segment.props.x)).toBeCloseTo(0.05, 6);
				expect(Number(x.segment.props.y)).toBeCloseTo(0.36, 6);
			}
			// the history says what the draft reads, the box's padding (which follows the size) included
			const kept = daemon.projects.get(p.id)?.doc as VideoDocument;
			for (const x of green)
				expect(
					kept.assets.find(
						(a) => a.props.text === x.props.text && a.props.color === "#33CC66",
					)?.props,
				).toEqual(x.props);
			// still CapCut captions, the kind `capcut caption add` makes
			const info = JSON.parse(
				readFileSync(join(p.draft, "draft_info.json"), "utf8"),
			);
			expect(
				entriesOf(info, "texts")
					.filter((e) => String(e.content).includes("다음"))
					.map((e) => e.type),
			).toEqual(["subtitle", "subtitle"]);
			layersHold(p);
			await walkBackAndForth(p);
		},
		SLOW,
	);

	test(
		"look and max_chars outside what a draft's caption holds are refused before the job starts",
		async () => {
			const p = await draftProject();
			for (const [params, says] of [
				[
					{ look: { font_family: "Pretendard" } },
					'unknown look field "font_family"',
				],
				[
					{ look: { background: "#000000" } },
					'unknown look field "background"',
				],
				[{ look: { color: "white" } }, "#RRGGBB"],
				[{ look: { stroke_color: "#000000" } }, "go together"],
				[{ look: { font_size: 0 } }, "from 1 to 1000"],
				[{ look: { y: 1.5 } }, "from -1 to 1"],
				[{ look: [] }, "must be an object"],
				[{ max_chars: 0 }, "whole number"],
				[{ max_chars: 2.5 }, "whole number"],
			] as const) {
				const r = await run(p.id, params);
				expect([r.status, r.body.error?.code]).toEqual([400, "bad_params"]);
				expect(String(r.body.error?.message)).toContain(says);
			}
		},
		SLOW,
	);

	test(
		"the pause rule on: in a synthetic signal the first word after a pause starts where the pause ends",
		async () => {
			const p = await draftProject({ src: "src-wav" });
			// a draft names its media by absolute path: the signal sits outside the draft folder and the project
			// folder, and the project reaches it through a link in its media/ folder (linkDraftMedia)
			const wav = join(root, "media-wav", "fake-clip-1.mp4");
			for (const dir of [p.draft, p.dir])
				expect(relative(dir, wav).startsWith("..")).toBe(true);
			const link = readdirSync(join(p.dir, "media"))
				.map((f) => join(p.dir, "media", f))
				.find((f) => realpathSync(f) === wav);
			expect(link && lstatSync(link).isSymbolicLink()).toBe(true);
			const job = await done(await run(p.id, {}));
			// the pauses were measured in that file: the job heard it
			expect(job.result).toMatchObject({ pauses_measured: 1, starts_moved: 1 });
			// 오늘은 was heard at 1.9012 s, 51 ms after the hum (1.75 .. 1.85 s) ended: it starts at 0.85 s on the
			// timeline (frame 25), and the subtitle before runs on to it; off (a file ffmpeg cannot read) it is EXPECTED
			expect(
				captionsOf(capcutSide(p.draft)).filter(([w]) => w !== "가짜 자막"),
			).toEqual([
				["안녕하세요.", 233_334, 833_334],
				["오늘은 자막을 만듭니다.", 833_334, 2_400_000],
				["다음", 2_400_000, 2_600_000],
			]);
		},
		SLOW,
	);

	test(
		"the draft write a start asks for (capcut, this machine only): each run of the CLI gets its backup",
		async () => {
			const p = await draftProject();
			// the screen's default: one backup per session, and the session's first edit (the volume) made it
			const a = await done(await run(p.id, { replace: true }));
			const b = await done(await run(p.id, { replace: true }));
			expect(a.result?.draft?.backup).toBeNull();
			expect(b.result?.draft?.backup).toBeNull();
			// `capcut` asks for one at each run, as `./fishcut capcut caption generate` does
			const c = await done(
				await run(p.id, { replace: true }, { backup: "project" }),
			);
			const d = await done(
				await run(p.id, { replace: true }, { backup: "project" }),
			);
			for (const r of [c, d]) {
				expect(r.result?.draft?.backup).toEqual(expect.any(String));
				expect(r.result?.draft?.verified).toBe(true);
			}
			expect(c.result?.draft?.backup).not.toBe(d.result?.draft?.backup);
			// over the port the screen cannot ask for one
			const port = await screen(at(p.id, "/jobs"), {
				type: "captions.generate",
				params: { model: "fake-transcribe-model" },
				capcut: { backup: "project" },
			});
			expect([port.status, port.body.error?.code]).toEqual([403, "forbidden"]);
			expect(captionsOf(capcutSide(p.draft))).toEqual(EXPECTED);
		},
		SLOW,
	);
});
