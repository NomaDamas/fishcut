// A job's result in a draft project (#1554): a voice, a render, a Manim or 3D clip started on the screen reaches the
// CapCut draft when it arrives, written once with its seed (`seededResult`); a result CapCut's draft cannot take fails
// the job before anything is committed. The voice runs the fake speech provider the Proofs use (no model, no network).
// All values plainly fake (the synthetic draft of packages/core/capcut/synthetic-drafts.ts).
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { draftToDocument, NAMESPACE_FILE } from "@fishcut/core/capcut/document";
import { readDraftFolder } from "@fishcut/core/capcut/draft-folder";
import {
	draftSideOf,
	mediaByStat,
	segmentsOutsideDraft,
	startDraftProject,
	thisMacCache,
} from "@fishcut/core/capcut/draft-sync";
import { entriesOf, segmentOfEntry } from "@fishcut/core/capcut/entries";
import { reverseCopyRel } from "@fishcut/core/capcut/native-reverse";
import { seedOf } from "@fishcut/core/capcut/new-entries";
import { syntheticDrafts } from "@fishcut/core/capcut/synthetic-drafts";
import {
	CommandRunner,
	createDefaultCommands,
	FREEZE_PROVIDER,
	REVERSE_PROVIDER,
} from "@fishcut/core/commands";
import type { Asset, VideoDocument } from "@fishcut/core/document";
import { FFMPEG } from "@fishcut/core/ffmpeg";
import type { HistoryEntry } from "@fishcut/core/history";
import {
	loadHistory,
	SAVED_HISTORY_FILE,
	saveHistory,
} from "@fishcut/core/history/saved";
import { createDefaultKinds } from "@fishcut/core/kinds";
import { Daemon } from "../src/daemon.ts";
import { ApiError } from "../src/errors.ts";
import { reverseJob } from "../src/segment-media-jobs.ts";

const SLOW = 60_000;
const FAKE_SPEECH = join(
	import.meta.dir,
	"../../../packages/core/providers/test/fake-speech.ts",
);

let root: string;
let daemon: Daemon;
let token = "";
let clip: string;
/** Drafts whose `lsof` gives no answer (the daemon cannot know who has them open). */
const unanswered = new Set<string>();
/** Drafts another program (CapCut) has open: `lsof` names a process. */
const held = new Set<string>();
const finishLookups = new Map<string, { pid: string; command: string }[][]>();
async function holdersOf(draft: string) {
	const planned = finishLookups.get(draft)?.shift();
	if (planned) return planned;
	if (unanswered.has(draft)) return undefined;
	return held.has(draft) ? [{ pid: "4242", command: "CapCut" }] : [];
}
const previousModules = process.env.FISHCUT_PROVIDER_MODULES;

// biome-ignore lint/suspicious/noExplicitAny: tests read the daemon's JSON
type Answer = { status: number; body: any };
// biome-ignore lint/suspicious/noExplicitAny: a command as JSON
type Cmd = { type: string; params: any };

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
const C = (type: string, params: object): Cmd => ({ type, params });
const segs = (doc: VideoDocument) => doc.tracks.flatMap((t) => t.segments);

/** The synthetic-basic draft's two timeline files. */
const TIMELINE_FILES = [
	"draft_info.json",
	"Timelines/5EED0002-0000-4000-8000-000000000001/draft_info.json",
];

/** The first video entry (fake-clip-1, the main track's first 조각) without a sound stream. */
const silentFirstClip = (text: string) =>
	text.replace('"has_audio":true', '"has_audio":false');

let n = 0;
async function draftProject(
	/** Changes the copied draft's timeline text before the import (both of its files). */
	edit?: (text: string) => string,
): Promise<{
	draft: string;
	dir: string;
	id: string;
	doc: VideoDocument;
}> {
	const draft = join(root, "drafts", `fishcut-test-results-${n}`);
	const dir = join(root, "projects", `p${n++}`);
	cpSync(join(root, "src", "synthetic-basic"), draft, { recursive: true });
	if (edit)
		for (const rel of TIMELINE_FILES) {
			const file = join(draft, rel);
			writeFileSync(file, edit(readFileSync(file, "utf8")), "utf8");
		}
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
	return { draft, dir, id, doc: (await screen(at(id))).body.doc };
}

/** Every file under a folder and its bytes. */
function snapshot(dir: string): string {
	if (!existsSync(dir)) return "";
	const out: string[] = [];
	const walk = (d: string, rel: string) => {
		for (const e of readdirSync(d, { withFileTypes: true }).sort((a, b) =>
			a.name.localeCompare(b.name),
		)) {
			const r = rel === "" ? e.name : `${rel}/${e.name}`;
			if (e.isDirectory()) walk(join(d, e.name), r);
			else if (e.isSymbolicLink()) out.push(`${r}@`);
			else out.push(`${r}:${readFileSync(join(d, e.name), "base64")}`);
		}
	};
	walk(dir, "");
	// a digest: a failing comparison prints two short strings, not the folder
	return createHash("sha256").update(out.join("\n")).digest("hex");
}

/** Waits until the project emitted one of `names` (a write outside a request runs after a lookup answers). */
async function until(events: string[], names: string[]): Promise<void> {
	for (let i = 0; i < 100; i++) {
		if (events.some((e) => names.includes(e))) return;
		await new Promise((r) => setTimeout(r, 50));
	}
	throw new Error(`none of ${names.join(", ")} came: ${events.join(", ")}`);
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

/** A job's start as the job makes it (the system's apply); its placeholder asset is `asset`. */
function startJob(id: string, commands: Cmd[]): void {
	const r = daemon.projects.get(id)?.apply({
		commands: commands as never,
		actor: "system",
		label: "fake job start",
	});
	expect(r?.ok).toBe(true);
}

/** A render's start: a new picture track and a placeholder on it (composition-jobs.ts). */
const renderStart = (trackId: string, assetId: string): Cmd[] => [
	C("track.add", { id: trackId, type: "visual", name: "HyperFrames" }),
	C("segment.add", {
		track_id: trackId,
		id: `seg_${assetId}`,
		asset: {
			id: assetId,
			kind: "placeholder",
			name: "fake-composition",
			provenance: { provider: "fake-render", recipe_hash: "b".repeat(64) },
			props: { for_kind: "video", label: "fake-composition" },
		},
		at_us: 0,
		duration_us: 1_000_000,
	}),
];

/** A render's start aimed at the video track the draft holds (`track_id`), after its last 조각. */
const renderOnVideo = (doc: VideoDocument, assetId: string): Cmd[] => [
	{
		...(renderStart("unused", assetId)[1] as Cmd),
		params: {
			...(renderStart("unused", assetId)[1] as Cmd).params,
			track_id: doc.tracks.find((t) => t.capcut?.type === "video")?.id,
			at_us: 20_000_000,
		},
	},
];

/**
 * The invariant of every step (#1554): the draft read without fishcut.json has the document's picture layers, and no
 * 조각 of the document is outside the draft (`segmentsOutsideDraft`). A
 * running job's placeholder is not in the draft, so the document is taken as the draft gets it (`draftSideOf`).
 */
function layersHold(p: { id: string; draft: string }): void {
	const project = daemon.projects.get(p.id);
	// no drag is open here, so the document is the committed one
	expect(project?.gestureOpen).toBe(false);
	const doc = project?.doc as VideoDocument;
	expect(pictureLayers(capcutSide(p.draft))).toEqual(
		pictureLayers(draftSideOf(doc)),
	);
	// a result the codec just wrote is never named as a 조각 outside the draft
	expect(segmentsOutsideDraft(doc)).toEqual([]);
}

/** Every entry undone and done again, one by one: each step 200 and the layers hold after it. */
async function walkBackAndForth(p: {
	id: string;
	draft: string;
}): Promise<void> {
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

/** A finished clip in the project's media folder, as a render job hands it to writeBack. */
function renderedClip(dir: string, id: string): Asset {
	mkdirSync(join(dir, "media"), { recursive: true });
	cpSync(clip, join(dir, "media", "fake-render.mp4"));
	return {
		id,
		kind: "video",
		name: "fake-render",
		source: {
			root: "project",
			path: "media/fake-render.mp4",
			sha256: "d".repeat(64),
		},
		provenance: { provider: "fake-render", recipe_hash: "b".repeat(64) },
		props: {
			duration_us: 1_000_000,
			width: 64,
			height: 36,
			has_audio: false,
			has_alpha: false,
		},
	} as Asset;
}

async function finished(jobId: string): Promise<{
	status: string;
	error?: unknown;
}> {
	const r = await screen(`/api/jobs/${jobId}?wait=60`);
	return r.body.job;
}

beforeAll(() => {
	root = realpathSync(mkdtempSync(join("/tmp", "fc-draft-results.")));
	process.env.FISHCUT_PROJECTS_DIR = join(root, "fishcut-projects");
	process.env.FISHCUT_PROVIDER_MODULES = FAKE_SPEECH;
	const media = join(root, "media");
	mkdirSync(media, { recursive: true });
	for (const f of ["fake-clip-2.mp4", "fake-music.mp3"])
		writeFileSync(join(media, f), `fake bytes of ${f}`);
	for (const [rel, text] of Object.entries(syntheticDrafts())) {
		const file = join(root, "src", rel);
		mkdirSync(join(file, ".."), { recursive: true });
		writeFileSync(file, text.replaceAll("/synthetic-media", media), "utf8");
	}
	clip = join(media, "fake-render.mp4");
	const made = spawnSync(FFMPEG, [
		"-v",
		"error",
		"-y",
		"-f",
		"lavfi",
		"-i",
		"color=c=blue:s=64x36:d=1",
		"-c:v",
		"mpeg4",
		clip,
	]);
	if (made.status !== 0) throw new Error(String(made.stderr));
	// fake-clip-1 as a real file: 8 s, silent, small (the freeze and reverse jobs read it)
	for (const argv of [
		["-f", "lavfi", "-i", "testsrc=s=64x112:d=8:r=30", "-c:v", "mpeg4"],
		["-f", "lavfi", "-i", "color=c=red:s=64x112", "-frames:v", "1"],
	]) {
		const out = join(
			media,
			argv.includes("mpeg4") ? "fake-clip-1.mp4" : "fake-frame.png",
		);
		const r = spawnSync(FFMPEG, ["-v", "error", "-y", ...argv, out]);
		if (r.status !== 0) throw new Error(String(r.stderr));
	}
	daemon = new Daemon({
		dataDir: join(root, "data"),
		socket: join(root, "d.sock"),
		gitSha: "test",
		draftHolders: holdersOf,
	});
	daemon.start();
	token = JSON.parse(
		readFileSync(join(root, "data/daemon.json"), "utf8"),
	).token;
});

afterAll(async () => {
	await daemon.stop();
	if (previousModules === undefined)
		delete process.env.FISHCUT_PROVIDER_MODULES;
	else process.env.FISHCUT_PROVIDER_MODULES = previousModules;
	rmSync(root, { recursive: true, force: true });
});

describe("a job's result reaches the draft with its seed (#1554)", () => {
	test(
		"a voice started on the screen: the draft has its sound when the job is done",
		async () => {
			const p = await draftProject();
			expect(
				(
					await screen(at(p.id, "/apply"), {
						commands: [
							C("script.set", { lines: [{ text: "가짜 대본 한 줄" }] }),
						],
					})
				).status,
			).toBe(200);
			const before = capcutSide(p.draft);
			const started = await screen(at(p.id, "/jobs"), {
				type: "speech.synthesize",
				params: { model: "fake-tts-model", voice: "x", at_us: 6_000_000 },
			});
			expect(started.status).toBeLessThan(300);
			const job = await finished(started.body.job.id);
			expect(job).toMatchObject({ status: "done" });
			const doc = (await screen(at(p.id))).body.doc as VideoDocument;
			const voice = segs(doc).find(
				(s) => s.kind === "audio" && s.at_us === 6_000_000,
			);
			expect(voice).toBeDefined();
			const asset = doc.assets.find((a) => a.id === voice?.asset_id) as Asset;
			expect(seedOf(asset)).toMatchObject({ entry: "audio" });
			// CapCut's own files now hold one more sound 조각, at the voice's place
			const after = capcutSide(p.draft);
			const sounds = (d: VideoDocument) =>
				segs(d).filter((s) => s.kind === "audio").length;
			expect(sounds(after)).toBe(sounds(before) + 1);
			expect(
				segs(after).some((s) => s.kind === "audio" && s.at_us === 6_000_000),
			).toBe(true);
			// no placeholder is left in the project
			expect(segs(doc).some((s) => s.kind === "placeholder")).toBe(false);
			layersHold(p);
			await walkBackAndForth(p);
		},
		SLOW,
	);

	test(
		"a render on the video track the draft holds: written with its seed; the layers hold at every step",
		async () => {
			const p = await draftProject();
			startJob(p.id, renderOnVideo(p.doc, "asset_fake_render"));
			layersHold(p);
			const project = daemon.projects.get(p.id);
			if (!project) throw new Error("no project");
			const events: string[] = [];
			const off = project.subscribe((e) => events.push(e.event));
			project.writeBack(
				"asset_fake_render",
				renderedClip(p.dir, "asset_fake_render_done"),
			);
			await until(events, ["draft_written", "draft_refused"]);
			off();
			expect(events).not.toContain("draft_refused");
			expect(
				seedOf(
					project.doc.assets.find(
						(a) => a.id === "asset_fake_render_done",
					) as Asset,
				),
			).toMatchObject({ entry: "video" });
			layersHold(p);
			await walkBackAndForth(p);
		},
		SLOW,
	);

	test(
		"a result on a picture track the draft does not hold is refused at the start, by the judge and the apply alike",
		async () => {
			const p = await draftProject();
			// a picture track made in Fishcut and written to the draft: the document has no CapCut type for it
			const source = projectFile(
				p.dir,
				join(root, "media", "fake-frame.png"),
				"media/fake-mine.png",
			);
			const mine = await screen(at(p.id, "/apply"), {
				commands: [
					C("track.add", { id: "trk_fake_mine", type: "visual" }),
					C("segment.insert", {
						to: "trk_fake_mine",
						id: "seg_fake_mine",
						asset: {
							id: "asset_fake_mine",
							kind: "image",
							source,
							props: { width: 64, height: 112 },
						},
						at_us: 0,
					}),
				],
			});
			expect(mine.body.draft).toMatchObject({ written: true, verified: true });
			const placed = (await screen(at(p.id))).body.doc as VideoDocument;
			expect(
				placed.tracks.find((t) => t.id === "trk_fake_mine")?.capcut,
			).toBeUndefined();
			const before = snapshot(p.draft);
			const text = p.doc.tracks.find((t) => t.capcut?.type === "text")?.id;
			const onTrack = (id: string): Cmd[] => [
				{
					...(renderOnVideo(p.doc, `asset_fake_${id}`)[0] as Cmd),
					params: {
						...(renderOnVideo(p.doc, `asset_fake_${id}`)[0] as Cmd).params,
						track_id: id,
					},
				},
			];
			const cases: [string, Cmd[], string][] = [
				[
					"new track",
					renderStart("trk_fake_new", "asset_fake_new"),
					"the job makes a new picture track",
				],
				[
					"text track",
					onTrack(text as string),
					`track ${text} is not a video track in CapCut's draft`,
				],
				[
					"track made in Fishcut",
					onTrack("trk_fake_mine"),
					"track trk_fake_mine was made in Fishcut, and its CapCut track type is not known until the draft is imported again",
				],
			];
			for (const [key, commands, why] of cases) {
				const judged = await screen(at(p.id, "/draft/judge"), {
					cases: { [key]: commands },
				});
				const real = await screen(at(p.id, "/apply"), { commands });
				expect({
					key,
					status: real.status,
					code: real.body.error?.code,
				}).toEqual({
					key,
					status: 409,
					code: "draft_unsupported",
				});
				expect(real.body.error.message).toBe(
					`CapCut's draft cannot take this edit yet: 작업 결과: a job whose result goes on a picture track the draft does not hold cannot start in a draft project yet (${why}): where CapCut puts a new picture track among the others is not settled. A job that takes track_id can be aimed at a video track that already has 조각`,
				);
				expect(judged.body.verdicts[key].refused).toMatchObject({
					code: "draft_unsupported",
					message: real.body.error.message,
				});
			}
			expect(snapshot(p.draft)).toBe(before);
			expect((await screen(at(p.id))).body.doc).toEqual(placed);
		},
		SLOW,
	);

	test(
		"a render's result that comes while lsof has no answer waits, and the next request writes it",
		async () => {
			const p = await draftProject();
			startJob(p.id, renderOnVideo(p.doc, "asset_fake_wait"));
			const project = daemon.projects.get(p.id);
			if (!project) throw new Error("no project");
			const video = segs(p.doc).find((s) => s.kind === "video")?.id;
			const opacity = (value: number) =>
				C("segment.set_transform", {
					segment_id: video,
					props: { opacity: value },
				});
			// nobody knows now who has the draft open: an edit is refused as unchecked
			unanswered.add(p.draft);
			const unchecked = await screen(at(p.id, "/apply"), {
				commands: [opacity(0.4)],
			});
			expect(unchecked.body.error?.code).toBe("draft_unchecked");
			const before = snapshot(p.draft);
			project.writeBack(
				"asset_fake_wait",
				renderedClip(p.dir, "asset_fake_wait_done"),
			);
			await project.holdersLookedUp();
			expect(snapshot(p.draft)).toBe(before);
			// lsof answers again: the next request writes the result with its own edit
			unanswered.delete(p.draft);
			const next = await screen(at(p.id, "/apply"), {
				commands: [opacity(0.3)],
			});
			expect(next.status).toBe(200);
			expect(next.body.draft).toMatchObject({ written: true, verified: true });
			layersHold(p);
			expect(
				segs(capcutSide(p.draft)).filter((s) => s.kind === "video"),
			).toHaveLength(segs(p.doc).filter((s) => s.kind === "video").length + 1);
		},
		SLOW,
	);

	test(
		"a result the draft cannot take fails the job before anything is committed",
		async () => {
			const p = await draftProject();
			startJob(p.id, renderOnVideo(p.doc, "asset_fake_bad"));
			const project = daemon.projects.get(p.id);
			if (!project) throw new Error("no project");
			const doc = project.doc;
			const before = snapshot(p.draft);
			const { duration_us: _d, ...noLength } = renderedClip(
				p.dir,
				"asset_fake_bad_done",
			).props;
			let thrown: unknown;
			try {
				project.writeBack("asset_fake_bad", {
					...renderedClip(p.dir, "asset_fake_bad_done"),
					props: noLength,
				} as Asset);
			} catch (e) {
				thrown = e;
			}
			expect(thrown).toBeInstanceOf(Error);
			expect(thrown).not.toBeInstanceOf(ApiError);
			expect(String(thrown)).toContain(
				"CapCut's draft cannot take this result: asset asset_fake_bad_done: a video without its measured length cannot become a CapCut entry",
			);
			expect(project.doc).toBe(doc);
			expect(snapshot(p.draft)).toBe(before);
		},
		SLOW,
	);
});

/** A file put into the project's media folder as a job leaves it; its locator. */
function projectFile(dir: string, from: string, rel: string) {
	mkdirSync(join(dir, rel, ".."), { recursive: true });
	cpSync(from, join(dir, rel));
	const bytes = readFileSync(join(dir, rel));
	return {
		root: "project",
		path: rel,
		sha256: createHash("sha256").update(bytes).digest("hex"),
		bytes: bytes.length,
	};
}

/** The draft's own timeline (CapCut's file, as JSON). */
// biome-ignore lint/suspicious/noExplicitAny: tests read CapCut's JSON
const timeline = (draft: string): any =>
	JSON.parse(readFileSync(join(draft, TIMELINE_FILES[1] as string), "utf8"));

/** The main track's first 조각: fake-clip-1 from 0 for 3 s, playing 1..4 s of its 8 s file. */
function firstClip(doc: VideoDocument) {
	const segment = segs(doc).find((s) => s.kind === "video" && s.at_us === 0);
	if (!segment) throw new Error("no first clip");
	const asset = doc.assets.find((a) => a.id === segment.asset_id) as Asset;
	return { segment, entry: asset.id, asset };
}

describe("정지 화면 and 거꾸로 재생 in CapCut's own shape (#1554)", () => {
	test(
		"정지 화면: the picture is a photo entry with CapCut's freeze object, copied into the draft",
		async () => {
			const p = await draftProject();
			const { segment, entry } = firstClip(p.doc);
			const source = projectFile(
				p.dir,
				join(root, "media", "fake-frame.png"),
				"media/freeze/fake-frame.png",
			);
			const r = await screen(at(p.id, "/apply"), {
				commands: [
					C("segment.freeze", {
						segment_id: segment.id,
						at_us: 1_000_000,
						duration_us: 3_000_000,
						asset: {
							kind: "image",
							name: "fake-clip-1 정지 화면",
							source,
							provenance: {
								provider: FREEZE_PROVIDER,
								recipe_hash: "f".repeat(64),
							},
							props: { width: 64, height: 112 },
						},
					}),
				],
			});
			expect(r.body.error).toBeUndefined();
			expect(r.body.draft).toMatchObject({ written: true, verified: true });
			// the seed the history keeps: the frame at 1 s of the 조각 is 2 s into its file (it plays from 1 s)
			const doc = (await screen(at(p.id))).body.doc as VideoDocument;
			const picture = doc.assets.find(
				(x) => x.provenance?.provider === FREEZE_PROVIDER,
			) as Asset;
			expect(picture.name).toBe("Freeze");
			expect(seedOf(picture)).toMatchObject({
				entry: "photo",
				name: "Freeze",
				freeze: { source_entry_id: entry, timestamp_us: 2_000_000 },
			});
			// CapCut's file holds that entry: a photo with the freeze object
			const photo = entriesOf(timeline(p.draft), "videos").find(
				(v) => v.id === picture.id,
			) as { type: string; path: string; freeze: { timestamp: number } };
			expect(photo.type).toBe("photo");
			expect(photo.freeze.timestamp).toBe(2_000_000);
			const rel = String(photo.path).replace(
				/^##_draftpath_placeholder_[^/]+\//,
				"",
			);
			expect(existsSync(join(p.draft, rel))).toBe(true);
			// read back without fishcut.json: the picture is there, the 조각 after it moved right by 3 s
			const side = capcutSide(p.draft);
			expect(
				segs(side).some((s) => s.kind === "image" && s.at_us === 1_000_000),
			).toBe(true);
		},
		SLOW,
	);

	test(
		"거꾸로 재생: the 조각's own entry names the reversed copy of the whole file (reverse_path)",
		async () => {
			const p = await draftProject(silentFirstClip);
			const { segment, asset } = firstClip(p.doc);
			const source = projectFile(
				p.dir,
				join(root, "media", "fake-clip-1.mp4"),
				"media/reverse/fake-clip-1-whole.mp4",
			);
			const r = await screen(at(p.id, "/apply"), {
				commands: [
					C("segment.reverse", {
						segment_id: segment.id,
						asset: {
							id: "asset_fake_reversed",
							kind: "video",
							source,
							provenance: {
								provider: REVERSE_PROVIDER,
								recipe_hash: "e".repeat(64),
								params: { asset_id: asset.id, in_us: 0, out_us: 8_000_000 },
							},
							props: {
								duration_us: 8_000_000,
								width: 64,
								height: 112,
								has_audio: false,
							},
						},
					}),
				],
			});
			expect(r.body.error).toBeUndefined();
			expect(r.body.draft).toMatchObject({ written: true, verified: true });
			// the entry of the original file, now with the copy beside it (the CLI's `capcut segment reverse` gives it)
			const video = entriesOf(timeline(p.draft), "videos").find(
				(v) => String(v.path).endsWith("/fake-clip-1.mp4") && v.reverse_path,
			) as { reverse_path: string };
			expect(String(video.reverse_path)).toMatch(/^##_draftpath_placeholder_/);
			expect(
				String(video.reverse_path).endsWith(
					`/${reverseCopyRel(source.sha256)}`,
				),
			).toBe(true);
			expect(existsSync(join(p.draft, reverseCopyRel(source.sha256)))).toBe(
				true,
			);
			// read back without fishcut.json: the 조각 plays 4..7 s of the reversed copy (1..4 s backwards)
			const back = segs(capcutSide(p.draft)).find(
				(s) => s.kind === "video" && s.at_us === 0,
			);
			expect(back?.source).toEqual({ in_us: 4_000_000, out_us: 7_000_000 });
		},
		SLOW,
	);

	test(
		"거꾸로 재생 of a part of the file, or of a clip with sound, is refused with the reason; the draft is as it was",
		async () => {
			const silent = await draftProject(silentFirstClip);
			const first = firstClip(silent.doc);
			const source = projectFile(
				silent.dir,
				join(root, "media", "fake-clip-1.mp4"),
				"media/reverse/fake-clip-1-part.mp4",
			);
			const reversal = (assetId: string, out_us: number) =>
				C("segment.reverse", {
					segment_id: first.segment.id,
					asset: {
						kind: "video",
						source,
						provenance: {
							provider: REVERSE_PROVIDER,
							recipe_hash: "e".repeat(64),
							params: { asset_id: assetId, in_us: 0, out_us },
						},
						props: { duration_us: out_us, width: 64, height: 112 },
					},
				});
			const before = snapshot(silent.draft);
			const part = await screen(at(silent.id, "/apply"), {
				commands: [reversal(first.asset.id, 4_000_000)],
			});
			expect(part.status).toBe(409);
			expect(part.body.error).toMatchObject({ code: "draft_unsupported" });
			expect(part.body.error.message).toContain("this file is a part of it");
			expect(snapshot(silent.draft)).toBe(before);
			const loud = await draftProject();
			const clip = firstClip(loud.doc);
			const was = snapshot(loud.draft);
			const sound = await screen(at(loud.id, "/apply"), {
				commands: [reversal(clip.asset.id, 8_000_000)],
			});
			expect(sound.status).toBe(409);
			expect(sound.body.error.message).toContain(
				"its file has sound (a muted 조각 still has it)",
			);
			expect(snapshot(loud.draft)).toBe(was);
		},
		SLOW,
	);
});

describe("the jobs of 정지 화면 and 거꾸로 재생 on a draft project (#1554)", () => {
	test(
		"정지 화면 from the screen: the frame reaches the draft as CapCut's frozen frame",
		async () => {
			const p = await draftProject();
			const { segment, entry } = firstClip(p.doc);
			const started = await screen(at(p.id, "/jobs"), {
				type: "media.freeze_frame",
				params: { segment_id: segment.id, at_us: 1_000_000 },
			});
			expect(started.status).toBeLessThan(300);
			expect(await finished(started.body.job.id)).toMatchObject({
				status: "done",
			});
			const doc = (await screen(at(p.id))).body.doc as VideoDocument;
			const picture = doc.assets.find(
				(x) => x.provenance?.provider === FREEZE_PROVIDER,
			) as Asset;
			expect(seedOf(picture)).toMatchObject({
				entry: "photo",
				freeze: { source_entry_id: entry, timestamp_us: 2_000_000 },
			});
			expect(
				entriesOf(timeline(p.draft), "videos").some((v) => v.id === picture.id),
			).toBe(true);
			layersHold(p);
			await walkBackAndForth(p);
		},
		SLOW,
	);

	test(
		"거꾸로 재생 from the screen: the whole file reversed without sound, then back to the original without a file",
		async () => {
			const p = await draftProject(silentFirstClip);
			const { segment, asset } = firstClip(p.doc);
			const started = await screen(at(p.id, "/jobs"), {
				type: "media.reverse",
				params: { segment_id: segment.id },
			});
			expect(started.status).toBeLessThan(300);
			expect(await finished(started.body.job.id)).toMatchObject({
				status: "done",
			});
			const doc = (await screen(at(p.id))).body.doc as VideoDocument;
			const reversed = doc.assets.find(
				(x) => x.provenance?.provider === REVERSE_PROVIDER,
			) as Asset;
			expect(reversed.provenance?.params).toEqual({
				asset_id: asset.id,
				in_us: 0,
				out_us: 8_000_000,
			});
			const copy = join(
				p.draft,
				reverseCopyRel(String(reversed.source?.sha256)),
			);
			expect(existsSync(copy)).toBe(true);
			const probe = spawnSync(FFMPEG, ["-hide_banner", "-i", copy]);
			expect(String(probe.stderr)).not.toContain("Audio:");
			expect(
				segs(capcutSide(p.draft)).find(
					(s) => s.kind === "video" && s.at_us === 0,
				)?.source,
			).toEqual({ in_us: 4_000_000, out_us: 7_000_000 });
			// again: back to the original, nothing made
			const back = await screen(at(p.id, "/jobs"), {
				type: "media.reverse",
				params: { segment_id: segment.id },
			});
			expect(await finished(back.body.job.id)).toMatchObject({
				status: "done",
			});
			expect(
				segs(capcutSide(p.draft)).find(
					(s) => s.kind === "video" && s.at_us === 0,
				)?.source,
			).toEqual({ in_us: 1_000_000, out_us: 4_000_000 });
			layersHold(p);
			await walkBackAndForth(p);
		},
		SLOW,
	);

	test(
		"refused at the start, before anything is made: a clip with sound, a file not as long as its entry, a result kind without an entry",
		async () => {
			const loud = await draftProject();
			const before = snapshot(loud.draft);
			const sound = await screen(at(loud.id, "/jobs"), {
				type: "media.reverse",
				params: { segment_id: firstClip(loud.doc).segment.id },
			});
			expect(sound.status).toBe(409);
			expect(sound.body.error).toMatchObject({
				code: "draft_unsupported",
				message:
					"CapCut's draft cannot take this edit yet: 거꾸로 재생: native reverse currently needs a silent opaque video at 1x without a speed curve: its file has sound (a muted 조각 still has it)",
			});
			expect(existsSync(join(loud.dir, "media", "reverse"))).toBe(false);
			// a start that places a placeholder for a kind CapCut's draft has no entry for
			const kind = await screen(at(loud.id, "/apply"), {
				commands: [
					C("segment.add", {
						track_id: loud.doc.tracks.find((t) => t.type === "visual")?.id,
						asset: {
							kind: "placeholder",
							props: { for_kind: "reference", label: "fake" },
						},
						at_us: 20_000_000,
						duration_us: 1_000_000,
					}),
				],
			});
			expect(kind.status).toBe(409);
			expect(kind.body.error.message).toContain(
				"작업 결과: a result of kind reference has no CapCut entry",
			);
			expect(snapshot(loud.draft)).toBe(before);
			// the file itself is asked in the worker, before ffmpeg makes anything: the entry says 6 s, the file is 8 s
			const short = await draftProject((text) =>
				silentFirstClip(text).replace(
					'"duration":8000000',
					'"duration":6000000',
				),
			);
			const was = snapshot(short.draft);
			const doc = (await screen(at(short.id))).body.doc;
			const started = await screen(at(short.id, "/jobs"), {
				type: "media.reverse",
				params: { segment_id: firstClip(short.doc).segment.id },
			});
			expect(started.status).toBeLessThan(300);
			const job = await finished(started.body.job.id);
			expect(job.status).toBe("failed");
			expect(String(job.error)).toContain(
				"거꾸로 재생: the input needs a silent opaque video with a known full-source frame count and matching length: the file is not as long as the asset",
			);
			expect((await screen(at(short.id))).body.doc).toEqual(doc);
			expect(snapshot(short.draft)).toBe(was);
		},
		SLOW,
	);
});

/** The daemon stops and a new one starts on the same data folder (a restart); the token is read again. */
/** Stops the daemon, runs `between` (a test changes what an earlier daemon left), and starts a new one. */
async function restartDaemon(between: () => void = () => {}): Promise<void> {
	await daemon.stop();
	between();
	daemon = new Daemon({
		dataDir: join(root, "data"),
		socket: join(root, "d.sock"),
		gitSha: "test",
		draftHolders: holdersOf,
	});
	daemon.start();
	token = JSON.parse(
		readFileSync(join(root, "data/daemon.json"), "utf8"),
	).token;
}

describe("a job's result across undo, redo, a re-import and a restart (#1554)", () => {
	test(
		"undo and redo of a finished voice and of a reversal write the same bytes again",
		async () => {
			const p = await draftProject(silentFirstClip);
			await screen(at(p.id, "/apply"), {
				commands: [C("script.set", { lines: [{ text: "가짜 대본 한 줄" }] })],
			});
			// CapCut's 조각 as kind, time and length (the draft's own length is the writer's: the synthetic draft says 9 s
			// for 5 s of 조각, a write says 5 s)
			const shape = () =>
				segs(capcutSide(p.draft))
					.map((s) => `${s.kind}@${s.at_us}+${s.duration_us}`)
					.sort();
			const step = async (path: string) => {
				const r = await screen(at(p.id, path), {});
				expect(r.body.draft).toMatchObject({ written: true, verified: true });
				return snapshot(p.draft);
			};
			const run = async (type: string, params: object) => {
				const before = shape();
				const started = await screen(at(p.id, "/jobs"), { type, params });
				expect(await finished(started.body.job.id)).toMatchObject({
					status: "done",
				});
				const after = snapshot(p.draft);
				const undone = await step("/undo");
				expect(shape()).toEqual(before);
				expect(await step("/redo")).toBe(after);
				expect(await step("/undo")).toBe(undone);
				expect(await step("/redo")).toBe(after);
			};
			await run("speech.synthesize", {
				model: "fake-tts-model",
				voice: "x",
				at_us: 6_000_000,
			});
			await run("media.reverse", {
				segment_id: firstClip(p.doc).segment.id,
			});
		},
		SLOW,
	);

	test(
		"a re-import while a job runs: its result changes nothing, a reversal of a changed 조각 fails, and the draft stays as the re-import left it",
		async () => {
			const p = await draftProject(silentFirstClip);
			startJob(p.id, renderOnVideo(p.doc, "asset_fake_again"));
			const project = daemon.projects.get(p.id);
			if (!project) throw new Error("no project");
			expect(
				(await screen(at(p.id, "/draft/reimport"), {})).body.error,
			).toBeUndefined();
			const before = snapshot(p.draft);
			const doc = project.doc;
			// the result of the job started on the old history has no placeholder to fill: nothing changes (#1481)
			expect(
				project.writeBack(
					"asset_fake_again",
					renderedClip(p.dir, "asset_fake_again_done"),
				),
			).toEqual({ updated: 0, skipped: 0 });
			expect(project.doc).toBe(doc);
			expect(snapshot(p.draft)).toBe(before);
			layersHold(p);
			await walkBackAndForth(p);
			// a reversal whose 조각 CapCut changed meanwhile (its file is now 7 s): the end finds it and fails
			const { segment } = firstClip(p.doc);
			const prepared = reverseJob.prepare(
				project,
				{ segment_id: segment.id },
				{ local: false },
			);
			for (const rel of TIMELINE_FILES) {
				const file = join(p.draft, rel);
				writeFileSync(
					file,
					readFileSync(file, "utf8").replace(
						'"duration":8000000',
						'"duration":7000000',
					),
				);
			}
			expect(
				(await screen(at(p.id, "/draft/reimport"), {})).body.error,
			).toBeUndefined();
			const changed = snapshot(p.draft);
			const made = projectFile(
				p.dir,
				join(root, "media", "fake-clip-1.mp4"),
				"media/reverse/fake-made.mp4",
			);
			expect(() =>
				prepared.finish(
					project,
					{
						path: made.path,
						sha256: made.sha256,
						bytes: made.bytes,
						metadata: { width: 64, height: 112, has_audio: false },
					},
					{ id: "job_fake" } as never,
				),
			).toThrow("거꾸로 재생: the 조각 or its file changed while the job ran");
			expect(snapshot(p.draft)).toBe(changed);
			layersHold(p);
		},
		SLOW,
	);

	test(
		"a restart while a job runs: the draft stays as it was, and the next edit writes it without the placeholder",
		async () => {
			const p = await draftProject();
			startJob(p.id, renderOnVideo(p.doc, "asset_fake_restart"));
			const before = snapshot(p.draft);
			const sides = segs(capcutSide(p.draft)).length;
			await restartDaemon();
			const opened = await local("/api/projects/open", { path: p.dir });
			expect(opened.body.error).toBeUndefined();
			const id = opened.body.project.id as string;
			await daemon.projects.get(id)?.holdersLookedUp();
			expect(snapshot(p.draft)).toBe(before);
			const edit = await screen(at(id, "/apply"), {
				commands: [
					C("segment.set_transform", {
						segment_id: firstClip(p.doc).segment.id,
						props: { opacity: 0.5 },
					}),
				],
			});
			expect(edit.body.draft).toMatchObject({ written: true, verified: true });
			expect(segs(capcutSide(p.draft))).toHaveLength(sides);
			layersHold({ id, draft: p.draft });
			await walkBackAndForth({ id, draft: p.draft });
		},
		SLOW,
	);
});

/** What the real apply answered, in the verdict's terms (copied from capcut-draft-judge.test.ts). */
function asVerdict(r: Answer): object {
	if (r.status === 200) return { warnings: r.body.draft?.warnings ?? [] };
	if (r.status === 422)
		return {
			error: {
				code: "batch_rejected",
				message: r.body.error.details?.[0]?.message,
			},
			warnings: [],
		};
	return {
		refused: {
			code: r.body.error.code,
			message: r.body.error.message,
			...(r.body.error.details !== undefined
				? { details: r.body.error.details }
				: {}),
		},
		warnings: [],
	};
}

/** The verdict without what the real apply cannot show (copied from capcut-draft-judge.test.ts). */
function comparable(v: {
	refused?: { fields?: unknown };
	warnings: string[];
}): object {
	if (v.refused === undefined) return v;
	const { fields: _fields, ...refused } = v.refused;
	return { ...v, refused };
}

describe("draft/judge answers 정지 화면, 거꾸로 재생 and a job's result kind as the real apply does (#1554)", () => {
	test(
		"each case: the judge's verdict is the apply's answer",
		async () => {
			const freeze = (d: VideoDocument, dir: string): Cmd =>
				C("segment.freeze", {
					segment_id: firstClip(d).segment.id,
					at_us: 1_000_000,
					asset: {
						kind: "image",
						source: projectFile(
							dir,
							join(root, "media", "fake-frame.png"),
							"media/freeze/fake-judged.png",
						),
						provenance: {
							provider: FREEZE_PROVIDER,
							recipe_hash: "f".repeat(64),
						},
						props: { width: 64, height: 112 },
					},
				});
			const reverse = (d: VideoDocument, dir: string, out_us: number): Cmd =>
				C("segment.reverse", {
					segment_id: firstClip(d).segment.id,
					asset: {
						kind: "video",
						source: projectFile(
							dir,
							join(root, "media", "fake-clip-1.mp4"),
							`media/reverse/fake-judged-${out_us}.mp4`,
						),
						provenance: {
							provider: REVERSE_PROVIDER,
							recipe_hash: "e".repeat(64),
							params: { asset_id: firstClip(d).asset.id, in_us: 0, out_us },
						},
						props: {
							duration_us: out_us,
							width: 64,
							height: 112,
							has_audio: false,
						},
					},
				});
			const cases: [
				string,
				((text: string) => string) | undefined,
				(d: VideoDocument, dir: string) => Cmd,
				number,
			][] = [
				["freeze", undefined, freeze, 200],
				[
					"reverse",
					silentFirstClip,
					(d, dir) => reverse(d, dir, 8_000_000),
					200,
				],
				[
					"reverse-part",
					silentFirstClip,
					(d, dir) => reverse(d, dir, 4_000_000),
					409,
				],
				[
					"reverse-sound",
					undefined,
					(d, dir) => reverse(d, dir, 8_000_000),
					409,
				],
				[
					"result-kind",
					undefined,
					(d) =>
						C("segment.add", {
							track_id: d.tracks.find((t) => t.type === "visual")?.id,
							asset: {
								kind: "placeholder",
								props: { for_kind: "reference", label: "fake" },
							},
							at_us: 20_000_000,
							duration_us: 1_000_000,
						}),
					409,
				],
			];
			for (const [key, edit, make, status] of cases) {
				const p = await draftProject(edit);
				const command = make(p.doc, p.dir);
				const judged = await screen(at(p.id, "/draft/judge"), {
					cases: { [key]: [command] },
				});
				expect(judged.status).toBe(200);
				const real = await screen(at(p.id, "/apply"), { commands: [command] });
				expect({ key, status: real.status }).toEqual({ key, status });
				expect({ key, ...comparable(judged.body.verdicts[key]) }).toEqual({
					key,
					...asVerdict(real),
				});
			}
		},
		SLOW,
	);
});

/** A voice's start: a placeholder on the sound track (speech-jobs.ts). */
const voiceStart = (
	doc: VideoDocument,
	assetId: string,
	at_us: number,
): Cmd[] => [
	C("segment.add", {
		track_id: doc.tracks.find((t) => t.type === "audio")?.id,
		id: `seg_${assetId}`,
		asset: {
			id: assetId,
			kind: "placeholder",
			name: "Narration",
			provenance: { provider: "fake-tts", recipe_hash: "a".repeat(64) },
			props: {
				for_kind: "audio",
				label: "Narration",
				expected_duration_us: 1_000_000,
			},
		},
		at_us,
		duration_us: 1_000_000,
		timing: "estimated",
	}),
];

/** A finished voice in the project's media folder, as the speech job hands it to writeBack. */
function spokenClip(dir: string, id: string): Asset {
	mkdirSync(join(dir, "media", "speech"), { recursive: true });
	const file = join(dir, "media", "speech", `${id}.wav`);
	const r = spawnSync(FFMPEG, [
		"-v",
		"error",
		"-y",
		"-f",
		"lavfi",
		"-i",
		"anullsrc=r=44100:cl=mono",
		"-t",
		"1",
		file,
	]);
	if (r.status !== 0) throw new Error(String(r.stderr));
	return {
		id,
		kind: "audio",
		name: "Narration",
		source: {
			root: "project",
			path: `media/speech/${id}.wav`,
			sha256: "c".repeat(64),
		},
		provenance: { provider: "fake-tts", recipe_hash: "a".repeat(64) },
		props: { duration_us: 1_000_000, sample_rate: 44_100, channels: 1 },
	} as Asset;
}

describe("two jobs at once, and a placeholder 조각 deleted or undone while its job runs (#1554)", () => {
	const entryNames = async (id: string) =>
		((await screen(at(id))).body.project.undo as { label: string }[]).map(
			(e) => e.label,
		);

	test(
		"a voice and a 거꾸로 재생 at once: an entry each, every undo and redo 200, the layers hold",
		async () => {
			const p = await draftProject(silentFirstClip);
			startJob(p.id, voiceStart(p.doc, "asset_two_voice", 12_000_000));
			const started = await screen(at(p.id, "/jobs"), {
				type: "media.reverse",
				params: { segment_id: firstClip(p.doc).segment.id },
			});
			expect(await finished(started.body.job.id)).toMatchObject({
				status: "done",
			});
			layersHold(p);
			const project = daemon.projects.get(p.id);
			if (!project) throw new Error("no project");
			const events: string[] = [];
			const off = project.subscribe((e) => events.push(e.event));
			project.writeBack(
				"asset_two_voice",
				spokenClip(p.dir, "asset_two_voice_done"),
			);
			await until(events, ["draft_written", "draft_refused"]);
			off();
			expect(events).not.toContain("draft_refused");
			expect(await entryNames(p.id)).toEqual(["fake job start", "거꾸로 재생"]);
			layersHold(p);
			await walkBackAndForth(p);
		},
		SLOW,
	);

	test(
		"two voices at once, the second result first: an entry each, every undo and redo 200",
		async () => {
			const p = await draftProject();
			startJob(p.id, voiceStart(p.doc, "asset_first_voice", 12_000_000));
			startJob(p.id, voiceStart(p.doc, "asset_second_voice", 14_000_000));
			const project = daemon.projects.get(p.id);
			if (!project) throw new Error("no project");
			await project.holdersLookedUp();
			for (const id of ["asset_second_voice", "asset_first_voice"]) {
				const events: string[] = [];
				const off = project.subscribe((e) => events.push(e.event));
				project.writeBack(id, spokenClip(p.dir, `${id}_done`));
				await until(events, ["draft_written", "draft_refused"]);
				off();
				expect({ id, refused: events.includes("draft_refused") }).toEqual({
					id,
					refused: false,
				});
			}
			expect(await entryNames(p.id)).toEqual([
				"fake job start",
				"fake job start",
			]);
			expect(
				segs(capcutSide(p.draft)).filter(
					(s) => s.kind === "audio" && s.at_us >= 12_000_000,
				),
			).toHaveLength(2);
			await walkBackAndForth(p);
		},
		SLOW,
	);

	test(
		"its placeholder 조각 deleted before the result: undo of the deletion, and every undo before it, is 200",
		async () => {
			const p = await draftProject();
			startJob(p.id, voiceStart(p.doc, "asset_c3_voice", 12_000_000));
			const del = await screen(at(p.id, "/apply"), {
				commands: [C("segment.delete", { segment_id: "seg_asset_c3_voice" })],
			});
			expect(del.status).toBe(200);
			const project = daemon.projects.get(p.id);
			if (!project) throw new Error("no project");
			const events: string[] = [];
			const off = project.subscribe((e) => events.push(e.event));
			project.writeBack(
				"asset_c3_voice",
				spokenClip(p.dir, "asset_c3_voice_done"),
			);
			await until(events, ["draft_written", "draft_refused"]);
			off();
			layersHold(p);
			// the result is only in the pool now: its file is copied, CapCut's timeline has no entry for it
			expect(
				entriesOf(timeline(p.draft), "audios").some(
					(v) => v.id === "asset_c3_voice_done",
				),
			).toBe(false);
			// undo of the deletion brings the 조각 back with the result's seed; the start is undone after it
			const back = await screen(at(p.id, "/undo"), {});
			expect(back.status).toBe(200);
			expect(
				entriesOf(timeline(p.draft), "audios").some(
					(v) => v.id === "asset_c3_voice_done",
				),
			).toBe(true);
			expect((await screen(at(p.id, "/undo"), {})).status).toBe(200);
			expect((await screen(at(p.id))).body.project.undo).toHaveLength(0);
			for (const path of ["/redo", "/redo"])
				expect((await screen(at(p.id, path), {})).status).toBe(200);
			layersHold(p);
			await walkBackAndForth(p);
		},
		SLOW,
	);

	test(
		"its start undone before the result: redo brings the voice back and the draft has the sound",
		async () => {
			const p = await draftProject();
			startJob(p.id, voiceStart(p.doc, "asset_redo_voice", 12_000_000));
			expect((await screen(at(p.id, "/undo"), {})).status).toBe(200);
			const project = daemon.projects.get(p.id);
			if (!project) throw new Error("no project");
			project.writeBack(
				"asset_redo_voice",
				spokenClip(p.dir, "asset_redo_voice_done"),
			);
			const redo = await screen(at(p.id, "/redo"), {});
			expect(redo.status).toBe(200);
			expect(redo.body.draft).toMatchObject({ written: true, verified: true });
			expect(
				segs(capcutSide(p.draft)).some(
					(s) => s.kind === "audio" && s.at_us === 12_000_000,
				),
			).toBe(true);
			layersHold(p);
		},
		SLOW,
	);
});

describe("a job that ends by an apply takes the draft's turn (#1554)", () => {
	// #1554 (4c3ef4b28): jobs that edit media acquire a new write turn when the worker finishes.
	test(
		"finishing a media job checks the draft again for every generated edit result",
		async () => {
			const scene = join(root, "media", "property-cut.mp4");
			const made = spawnSync(FFMPEG, [
				"-v",
				"error",
				"-y",
				"-f",
				"lavfi",
				"-i",
				"color=c=white:s=64x112:r=30:d=8,drawbox=color=black:t=fill:enable='lt(t,2)'",
				"-c:v",
				"mpeg4",
				scene,
			]);
			expect(made.status, String(made.stderr)).toBe(0);
			for (const variant of ["freeze", "reverse", "cached reverse", "cuts"]) {
				const type =
					variant === "freeze"
						? "media.freeze_frame"
						: variant === "cuts"
							? "media.split_cuts"
							: "media.reverse";
				for (const blocked of [false, true]) {
					const p = await draftProject((text) =>
						variant === "cuts"
							? silentFirstClip(text).replaceAll(
									join(root, "media", "fake-clip-1.mp4"),
									scene,
								)
							: silentFirstClip(text),
					);
					if (variant === "cached reverse") {
						const first = await screen(at(p.id, "/jobs"), {
							type: "media.reverse",
							params: { segment_id: firstClip(p.doc).segment.id },
						});
						expect((await finished(first.body.job.id)).status).toBe("done");
						const project = daemon.projects.get(p.id);
						expect(
							reverseJob.prepare(
								project,
								{ segment_id: firstClip(project.doc).segment.id },
								{ local: true },
							).worker.op,
						).toBe("none");
					}
					const before = snapshot(p.draft);
					const answers = [
						[],
						blocked ? [{ pid: "4124", command: "CapCut" }] : [],
					];
					finishLookups.set(p.draft, answers);
					try {
						const params = {
							segment_id: firstClip(daemon.projects.get(p.id).doc).segment.id,
							...(type === "media.freeze_frame" ? { at_us: 1_000_000 } : {}),
						};
						const started = await screen(at(p.id, "/jobs"), { type, params });
						expect(started.status).toBeLessThan(300);
						const job = await finished(started.body.job.id);
						expect(answers).toHaveLength(0);
						expect(job.status).toBe(blocked ? "failed" : "done");
						if (blocked) {
							expect(String(job.error)).toContain("4124");
							expect(snapshot(p.draft)).toBe(before);
						} else {
							expect(snapshot(p.draft)).not.toBe(before);
							layersHold(p);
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
		"a reversal that ends after lsof had no answer at its start still lands in the draft",
		async () => {
			const p = await draftProject(silentFirstClip);
			// the start's lsof gives no answer; it answers again while the work runs
			unanswered.add(p.draft);
			const started = await screen(at(p.id, "/jobs"), {
				type: "media.reverse",
				params: { segment_id: firstClip(p.doc).segment.id },
			});
			unanswered.delete(p.draft);
			expect(started.status).toBeLessThan(300);
			expect(await finished(started.body.job.id)).toMatchObject({
				status: "done",
			});
			expect(
				segs(capcutSide(p.draft)).find(
					(s) => s.kind === "video" && s.at_us === 0,
				)?.source,
			).toEqual({ in_us: 4_000_000, out_us: 7_000_000 });
		},
		SLOW,
	);

	test(
		"a reversal whose draft CapCut has open at its end fails with draft_open; the draft is as it was",
		async () => {
			const p = await draftProject(silentFirstClip);
			const before = snapshot(p.draft);
			const started = await screen(at(p.id, "/jobs"), {
				type: "media.reverse",
				params: { segment_id: firstClip(p.doc).segment.id },
			});
			held.add(p.draft);
			try {
				expect(started.status).toBeLessThan(300);
				const job = await finished(started.body.job.id);
				expect(job.status).toBe("failed");
				expect(String(job.error)).toContain(
					"CapCut has the draft open, so it was not written and the edit was not kept: process 4242",
				);
				expect(snapshot(p.draft)).toBe(before);
				expect(daemon.projects.get(p.id)?.doc).toEqual(p.doc);
			} finally {
				held.delete(p.draft);
			}
			layersHold(p);
			await walkBackAndForth(p);
		},
		SLOW,
	);
});

/** The draft's tracks as CapCut reads them: type, CapCut type, layer and 조각 (ids aside). */
const trackShape = (d: VideoDocument) =>
	d.tracks.map(
		(t) =>
			`${t.type}/${String(t.capcut?.type)}:${t.layer}:${t.segments.map((s) => `${s.kind}@${s.at_us}+${s.duration_us}`).join(",")}`,
	);

describe("a running job's placeholder moved, alone on a track or left by a failed job (#1554)", () => {
	/**
	 * A render on the video track, then its placeholder sent where its result cannot be written (`move`): the move is
	 * refused with the reason (the judge alike), and a history an earlier daemon saved with the placeholder there
	 * makes the result fail the job before anything is committed. The draft folder is byte for byte as before, later
	 * edits are 200. An open drag holding it there is `draggedAway`'s case.
	 */
	const movedAway = async (
		assetId: string,
		destination: (doc: VideoDocument) => { commands: Cmd[]; why: string },
	) => {
		const p = await draftProject();
		startJob(p.id, renderOnVideo(p.doc, assetId));
		const before = snapshot(p.draft);
		const { commands, why } = destination(p.doc);
		const moved = await screen(at(p.id, "/apply"), { commands });
		expect(moved.status).toBe(409);
		expect(moved.body.error.code).toBe("draft_unsupported");
		expect(moved.body.error.message).toContain(
			`작업 결과: a job's placeholder 조각 seg_${assetId} would sit where its result cannot be written (${why}). Leave it on a track the draft holds`,
		);
		const judged = await screen(at(p.id, "/draft/judge"), {
			cases: { move: commands },
		});
		expect(JSON.stringify(judged.body)).toContain(
			`seg_${assetId} would sit where its result cannot be written`,
		);
		expect(snapshot(p.draft)).toBe(before);
		layersHold(p);
		// a history an earlier daemon saved with that move undone (no move can be committed so now): the result
		// finds the placeholder there in the redo snapshot, and the job fails before anything is committed
		const runner = new CommandRunner(
			createDefaultKinds(),
			createDefaultCommands(),
		);
		await restartDaemon(() => {
			const file = join(p.dir, SAVED_HISTORY_FILE);
			const saved = loadHistory(readFileSync(file, "utf8"));
			const top = saved?.undo.at(-1) as HistoryEntry;
			const r = runner.apply(top.after, commands as never, { actor: "ai" });
			if (!r.ok) throw new Error(JSON.stringify(r.errors));
			const movedEntry = {
				...top,
				id: "entry_fake_moved",
				label: "옮기기",
				commands: commands.map((c) => c.type),
				before: top.after,
				after: r.doc,
			};
			writeFileSync(file, saveHistory(saved?.undo ?? [], [movedEntry]));
		});
		const opened = await local("/api/projects/open", { path: p.dir });
		expect(opened.body.error).toBeUndefined();
		const q = { id: opened.body.project.id as string, draft: p.draft };
		const project = daemon.projects.get(q.id);
		if (!project) throw new Error("no project");
		await project.holdersLookedUp();
		const doc = project.doc;
		// what the job answers: writeBack's error is the job's error (jobs.ts)
		expect(() =>
			project.writeBack(assetId, renderedClip(p.dir, `${assetId}_done`)),
		).toThrow(
			`CapCut's draft cannot take this result: its placeholder 조각 seg_${assetId} sits where the result cannot be written (${why}). Move the placeholder back to a track the draft holds and run the job again`,
		);
		expect(project.doc).toBe(doc);
		expect(snapshot(p.draft)).toBe(before);
		const edit = await screen(at(q.id, "/apply"), {
			commands: [
				C("segment.set_transform", {
					segment_id: segs(p.doc).find((s) => s.kind === "video")?.id,
					props: { opacity: 0.5 },
				}),
			],
		});
		expect(edit.status).toBe(200);
		expect(edit.body.draft).toMatchObject({ written: true, verified: true });
		layersHold(q);
		await walkBackAndForth(q);
	};

	/**
	 * The same move held by an open drag when the result comes: the drag's document is not asked (its commit judges
	 * it again on the filled document, now a video 조각 and no placeholder). After the commit, whatever it answers,
	 * the draft and the document agree, later edits are 200 and every undo and redo holds.
	 */
	const draggedAway = async (
		assetId: string,
		move: (doc: VideoDocument) => Cmd[],
	): Promise<Answer> => {
		const p = await draftProject();
		startJob(p.id, renderOnVideo(p.doc, assetId));
		const project = daemon.projects.get(p.id);
		if (!project) throw new Error("no project");
		const gid = (await screen(at(p.id, "/gesture/begin"), { label: "옮기기" }))
			.body.gesture_id;
		expect(
			(
				await screen(at(p.id, "/gesture/update"), {
					gesture_id: gid,
					commands: move(p.doc),
				})
			).body.accepted,
		).toBe(true);
		expect(
			project.writeBack(assetId, renderedClip(p.dir, `${assetId}_done`)),
		).toMatchObject({ updated: 2 });
		const commit = await screen(at(p.id, "/gesture/commit"), {
			gesture_id: gid,
		});
		await project.holdersLookedUp();
		layersHold(p);
		const edit = await screen(at(p.id, "/apply"), {
			commands: [
				C("segment.set_transform", {
					segment_id: segs(p.doc).find((s) => s.kind === "video")?.id,
					props: { opacity: 0.5 },
				}),
			],
		});
		expect(edit.status).toBe(200);
		expect(edit.body.draft).toMatchObject({ written: true, verified: true });
		layersHold(p);
		await walkBackAndForth(p);
		return commit;
	};

	test(
		"a drag holds it on CapCut's text track when the result comes: the commit is the codec's 409, the rest holds",
		async () => {
			const p0 = await draftProject();
			const text = p0.doc.tracks.find((t) => t.capcut?.type === "text")?.id;
			const commit = await draggedAway("asset_dr_text", () => [
				C("segment.move", {
					segment_id: "seg_asset_dr_text",
					track_id: text,
					at_us: 20_000_000,
				}),
			]);
			expect(commit.status).toBe(409);
			expect(commit.body.error.code).toBe("draft_unsupported");
		},
		SLOW,
	);

	test(
		"a drag holds it on a track made in Fishcut when the result comes: the commit writes CapCut's layers",
		async () => {
			const commit = await draggedAway("asset_dr_mine", () => [
				C("track.add", { id: "trk_dr_mine", type: "visual", name: "mine" }),
				C("segment.move", {
					segment_id: "seg_asset_dr_mine",
					track_id: "trk_dr_mine",
					at_us: 20_000_000,
				}),
			]);
			expect(commit.status).toBe(200);
			expect(commit.body.entry.commands).toContain("track.set_layer");
		},
		SLOW,
	);

	test(
		"a pasted copy of the placeholder on CapCut's text track is refused with the same reason",
		async () => {
			const p = await draftProject();
			startJob(p.id, renderOnVideo(p.doc, "asset_paste"));
			const before = snapshot(p.draft);
			const text = p.doc.tracks.find((t) => t.capcut?.type === "text")?.id;
			const r = await screen(at(p.id, "/apply"), {
				commands: [
					C("segment.paste", {
						id: "seg_pasted",
						segment: {
							kind: "placeholder",
							asset_id: "asset_paste",
							duration_us: 1_000_000,
						},
						to: text,
						at_us: 30_000_000,
					}),
				],
			});
			expect(r.status).toBe(409);
			expect(r.body.error.message).toContain(
				`작업 결과: a job's placeholder 조각 seg_pasted would sit where its result cannot be written (track ${text} is not a video track in CapCut's draft)`,
			);
			expect(snapshot(p.draft)).toBe(before);
			layersHold(p);
		},
		SLOW,
	);

	test(
		"a start whose result kind does not fit its track: refused by the judge and the apply alike",
		async () => {
			const p = await draftProject();
			const before = snapshot(p.draft);
			const video = p.doc.tracks.find((t) => t.capcut?.type === "video")?.id;
			// a voice aimed at the video track (speech.synthesize's track_id)
			const commands = [
				{
					...(voiceStart(p.doc, "asset_wrong_kind", 20_000_000)[0] as Cmd),
					params: {
						...(voiceStart(p.doc, "asset_wrong_kind", 20_000_000)[0] as Cmd)
							.params,
						track_id: video,
					},
				},
			];
			const why = `작업 결과: track ${video} is not a sound track, and the result is a sound; the job cannot start`;
			const applied = await screen(at(p.id, "/apply"), { commands });
			expect(applied.status).toBe(409);
			expect(applied.body.error.message).toContain(why);
			const judged = await screen(at(p.id, "/draft/judge"), {
				cases: { start: commands },
			});
			expect(JSON.stringify(judged.body)).toContain(why);
			expect(snapshot(p.draft)).toBe(before);
		},
		SLOW,
	);

	// #1554 (e17f07e83, e0ad4d93f): the same destination contract applies on move, completion and history replay.
	for (const type of ["text", "sticker", "new"] as const) {
		test(
			`a video result moved to a ${type} track is refused without orphaning an edit`,
			async () => {
				const asset = `asset_move_${type}`;
				await movedAway(asset, (doc) => {
					const id =
						type === "new"
							? "trk_new_picture"
							: doc.tracks.find((t) => t.capcut?.type === type)?.id;
					if (!id) throw new Error(`no synthetic ${type} track`);
					const commands =
						type === "new"
							? [C("track.add", { id, type: "visual", name: "mine" })]
							: [];
					commands.push(
						C("segment.move", {
							segment_id: `seg_${asset}`,
							track_id: id,
							at_us: 20_000_000,
						}),
					);
					return {
						commands,
						why:
							type === "new"
								? `track ${id} was made in Fishcut, and its CapCut track type is not known until the draft is imported again`
								: `track ${id} is not a video track in CapCut's draft`,
					};
				});
			},
			SLOW,
		);
	}

	test(
		"alone on the main track after its own 조각 are deleted (P2, P4): the track stays, as without a job",
		async () => {
			const p = await draftProject();
			startJob(p.id, renderOnVideo(p.doc, "asset_alone"));
			const q = await draftProject();
			const main = p.doc.tracks.find((t) => t.capcut?.type === "video");
			if (!main) throw new Error("no video track");
			for (const s of main.segments) {
				for (const x of [p, q]) {
					const d = await screen(at(x.id, "/apply"), {
						commands: [C("segment.delete", { segment_id: s.id })],
					});
					expect(d.status).toBe(200);
				}
				layersHold(p);
				expect(trackShape(capcutSide(p.draft))).toEqual(
					trackShape(capcutSide(q.draft)),
				);
			}
			// the result comes: written on the track that stayed
			const project = daemon.projects.get(p.id);
			if (!project) throw new Error("no project");
			const events: string[] = [];
			const off = project.subscribe((e) => events.push(e.event));
			project.writeBack("asset_alone", renderedClip(p.dir, "asset_alone_done"));
			await until(events, ["draft_written", "draft_refused"]);
			off();
			expect(events).not.toContain("draft_refused");
			layersHold(p);
			await walkBackAndForth(p);
		},
		SLOW,
	);

	test(
		"a failed job's placeholder: left out of every write, later edits written, deleting it writes nothing",
		async () => {
			const p = await draftProject();
			// nothing removes a failed job's placeholder: one whose result never comes is the same
			startJob(p.id, renderOnVideo(p.doc, "asset_failed"));
			const video = segs(p.doc).find((s) => s.kind === "video")?.id;
			const edit = await screen(at(p.id, "/apply"), {
				commands: [
					C("segment.set_transform", {
						segment_id: video,
						props: { opacity: 0.5 },
					}),
				],
			});
			expect(edit.body.draft).toMatchObject({ written: true, verified: true });
			expect(segs(capcutSide(p.draft))).toHaveLength(segs(p.doc).length);
			layersHold(p);
			const before = snapshot(p.draft);
			const del = await screen(at(p.id, "/apply"), {
				commands: [C("segment.delete", { segment_id: "seg_asset_failed" })],
			});
			expect(del.status).toBe(200);
			expect(snapshot(p.draft)).toBe(before);
			layersHold(p);
			await walkBackAndForth(p);
		},
		SLOW,
	);
});

describe("a result at an awkward moment, and the jobs that replace an asset (#1554)", () => {
	test(
		"a result that comes while CapCut has the draft open: the draft stays, the next written edit carries it",
		async () => {
			const p = await draftProject();
			startJob(p.id, renderOnVideo(p.doc, "asset_held"));
			const project = daemon.projects.get(p.id);
			if (!project) throw new Error("no project");
			const video = segs(p.doc).find((s) => s.kind === "video")?.id;
			const opacity = (value: number) =>
				C("segment.set_transform", {
					segment_id: video,
					props: { opacity: value },
				});
			const before = snapshot(p.draft);
			held.add(p.draft);
			try {
				// a request learns that CapCut has it open (the answer the result's write then reads)
				const refused = await screen(at(p.id, "/apply"), {
					commands: [opacity(0.4)],
				});
				expect(refused.body.error?.code).toBe("draft_open");
				const events: string[] = [];
				const off = project.subscribe((e) => events.push(e.event));
				project.writeBack("asset_held", renderedClip(p.dir, "asset_held_done"));
				await project.holdersLookedUp();
				off();
				expect(events).not.toContain("draft_written");
				expect(snapshot(p.draft)).toBe(before);
			} finally {
				held.delete(p.draft);
			}
			const next = await screen(at(p.id, "/apply"), {
				commands: [opacity(0.3)],
			});
			expect(next.status).toBe(200);
			expect(next.body.draft).toMatchObject({ written: true, verified: true });
			expect(
				segs(capcutSide(p.draft)).filter((s) => s.kind === "video"),
			).toHaveLength(segs(p.doc).filter((s) => s.kind === "video").length + 1);
			layersHold(p);
			await walkBackAndForth(p);
		},
		SLOW,
	);

	test(
		"a result that comes while a drag is open: written by the drag's commit",
		async () => {
			const p = await draftProject();
			startJob(p.id, renderOnVideo(p.doc, "asset_drag"));
			const project = daemon.projects.get(p.id);
			if (!project) throw new Error("no project");
			const before = snapshot(p.draft);
			const gid = (
				await screen(at(p.id, "/gesture/begin"), { label: "투명도" })
			).body.gesture_id;
			expect(
				(
					await screen(at(p.id, "/gesture/update"), {
						gesture_id: gid,
						commands: [
							C("segment.set_transform", {
								segment_id: segs(p.doc).find((s) => s.kind === "video")?.id,
								props: { opacity: 0.5 },
							}),
						],
					})
				).body.accepted,
			).toBe(true);
			project.writeBack("asset_drag", renderedClip(p.dir, "asset_drag_done"));
			await project.holdersLookedUp();
			expect(snapshot(p.draft)).toBe(before);
			const commit = await screen(at(p.id, "/gesture/commit"), {
				gesture_id: gid,
			});
			expect(commit.status).toBe(200);
			await project.holdersLookedUp();
			expect(
				segs(capcutSide(p.draft)).filter((s) => s.kind === "video"),
			).toHaveLength(segs(p.doc).filter((s) => s.kind === "video").length + 1);
			layersHold(p);
			await walkBackAndForth(p);
		},
		SLOW,
	);

	test(
		"composition.rerender and visual3d.regenerate_cut are refused at the start with their own reason",
		async () => {
			const p = await draftProject();
			const before = snapshot(p.draft);
			// the start both jobs apply (composition-frame-jobs.ts, stage3d-jobs.ts): a placeholder asset, then the
			// 조각's asset replaced by it. A video 조각 on a placeholder asset never reaches the codec
			for (const label of ["컴포지션 다시 만들기", "3D 컷 다시 만들기"]) {
				const commands = [
					C("asset.add", {
						id: "asset_again",
						kind: "placeholder",
						name: "fake-again",
						provenance: {
							provider: "fake-render",
							recipe_hash: "c".repeat(64),
						},
						props: { for_kind: "video", label },
					}),
					C("asset.replace", {
						segment_id: segs(p.doc).find((s) => s.kind === "video")?.id,
						asset_id: "asset_again",
					}),
				];
				let thrown: unknown;
				try {
					daemon.projects.get(p.id)?.apply({
						commands: commands as never,
						actor: "system",
						label,
					});
				} catch (e) {
					thrown = e;
				}
				expect(thrown).toBeInstanceOf(ApiError);
				expect((thrown as ApiError).body.code).toBe("draft_unsupported");
				const message = String((thrown as ApiError).message);
				expect(message).toContain(
					"작업 결과: a job that replaces a 조각's asset by its result (render again, regenerate a cut, a voice made again on its 조각) cannot start in a draft project yet",
				);
				expect(message).not.toContain("kind placeholder has no CapCut entry");
			}
			expect(snapshot(p.draft)).toBe(before);
			expect(daemon.projects.get(p.id)?.doc).toEqual(p.doc);
		},
		SLOW,
	);
});

describe("one result for several 조각, and two reversed halves of one file (#1554)", () => {
	test(
		"a pasted copy and a split half of a placeholder on the same video track: one result fills all three",
		async () => {
			const p = await draftProject();
			startJob(p.id, renderOnVideo(p.doc, "asset_three"));
			const video = p.doc.tracks.find((t) => t.capcut?.type === "video")?.id;
			for (const commands of [
				[
					C("segment.paste", {
						id: "seg_three_paste",
						segment: {
							kind: "placeholder",
							asset_id: "asset_three",
							duration_us: 1_000_000,
						},
						to: video,
						at_us: 30_000_000,
					}),
				],
				[
					C("segment.split", {
						segment_id: "seg_asset_three",
						at_us: 20_500_000,
						new_id: "seg_three_split",
					}),
				],
			]) {
				const r = await screen(at(p.id, "/apply"), { commands });
				expect({ status: r.status, error: r.body.error }).toEqual({
					status: 200,
					error: undefined,
				});
				layersHold(p);
			}
			const project = daemon.projects.get(p.id);
			if (!project) throw new Error("no project");
			const events: string[] = [];
			const off = project.subscribe((e) => events.push(e.event));
			project.writeBack("asset_three", renderedClip(p.dir, "asset_three_done"));
			await until(events, ["draft_written", "draft_refused"]);
			off();
			expect(events).not.toContain("draft_refused");
			expect(
				segs(project.doc)
					.filter((s) => s.asset_id === "asset_three_done")
					.map((s) => s.id)
					.sort(),
			).toEqual(["seg_asset_three", "seg_three_paste", "seg_three_split"]);
			const edit = await screen(at(p.id, "/apply"), {
				commands: [
					C("segment.set_transform", {
						segment_id: "seg_three_paste",
						props: { opacity: 0.5 },
					}),
				],
			});
			expect(edit.body.draft).toMatchObject({ written: true, verified: true });
			layersHold(p);
			await walkBackAndForth(p);
		},
		SLOW,
	);

	test(
		"a split, then each half reversed from the screen: each reversed half has an entry of its own",
		async () => {
			const p = await draftProject(silentFirstClip);
			const first = firstClip(p.doc).segment.id;
			const split = await screen(at(p.id, "/apply"), {
				commands: [
					C("segment.split", {
						segment_id: first,
						at_us: 1_500_000,
						new_id: "seg_right",
					}),
				],
			});
			expect(split.status).toBe(200);
			for (const segment_id of [first, "seg_right"]) {
				const started = await screen(at(p.id, "/jobs"), {
					type: "media.reverse",
					params: { segment_id },
				});
				expect(started.status).toBeLessThan(300);
				expect(await finished(started.body.job.id)).toMatchObject({
					status: "done",
				});
				layersHold(p);
			}
			// CapCut's 조각 of the two halves: each names its own entry, and each entry its reversed copy
			const videos = entriesOf(timeline(p.draft), "videos");
			const ids = videos.map((v) => String(v.id));
			expect(new Set(ids).size).toBe(ids.length);
			const reversed = videos
				.filter((v) => String(v.reverse_path ?? "") !== "")
				.map((v) => String(v.id));
			expect(reversed).toHaveLength(2);
			// each reversed entry is shown by a 조각, and not by the same one: the two halves each have their own
			const shownBy = reversed.map(
				(id) => segmentOfEntry(timeline(p.draft), id)?.id,
			);
			expect(shownBy.every((id) => typeof id === "string")).toBe(true);
			expect(new Set(shownBy).size).toBe(2);
			await walkBackAndForth(p);
		},
		SLOW,
	);
});
