// A job's placeholder in a draft project (#1554): the placeholder 조각 a voice, render, Manim or 3D job puts on the
// timeline when it starts is never written into the CapCut draft (its result is, with its seed, when it arrives).
// While the job runs the draft folder does not change by one byte, edits made meanwhile are written without it, the
// draft's own states still refuse the start, and the daemon's judge answers what the real apply answers. All values
// plainly fake (the synthetic draft of packages/core/capcut/synthetic-drafts.ts).
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { draftToDocument } from "@fishcut/core/capcut/document";
import { readDraftFolder } from "@fishcut/core/capcut/draft-folder";
import {
	draftSideOf,
	mediaByStat,
	startDraftProject,
	thisMacCache,
} from "@fishcut/core/capcut/draft-sync";
import { syntheticDrafts } from "@fishcut/core/capcut/synthetic-drafts";
import type { VideoDocument } from "@fishcut/core/document";
import { Daemon } from "../src/daemon.ts";
import { ApiError } from "../src/errors.ts";

const SLOW = 60_000;

let root: string;
let daemon: Daemon;
let token = "";
/** Drafts whose `lsof` gives no answer (the daemon cannot know who has them open). */
const unanswered = new Set<string>();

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

let n = 0;
async function draftProject(
	/** Runs on the draft before the daemon opens the project (its first `lsof` lookup). */
	beforeOpen: (draft: string) => void = () => {},
): Promise<{
	draft: string;
	dir: string;
	id: string;
	doc: VideoDocument;
}> {
	const draft = join(root, "drafts", `fishcut-test-placeholder-${n}`);
	const dir = join(root, "projects", `p${n++}`);
	cpSync(join(root, "src", "synthetic-basic"), draft, { recursive: true });
	beforeOpen(draft);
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

/** Every file under a folder and its bytes (copied from capcut-draft-judge.test.ts). */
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
	return out.join("\n");
}

const segs = (doc: VideoDocument) => doc.tracks.flatMap((t) => t.segments);

/** The commands a voice job sends when it starts: a placeholder on the sound track (speech-jobs.ts). */
function voiceStart(doc: VideoDocument, at_us = 6_000_000): Cmd[] {
	const track = doc.tracks.find((t) => t.type === "audio")?.id as string;
	return [
		C("segment.add", {
			track_id: track,
			id: "seg_fake_voice",
			asset: {
				id: "asset_fake_voice",
				kind: "placeholder",
				name: "Narration",
				provenance: {
					provider: "fake-tts",
					recipe_hash: "a".repeat(64),
				},
				props: {
					for_kind: "audio",
					label: "Narration",
					expected_duration_us: 2_000_000,
				},
			},
			at_us,
			duration_us: 2_000_000,
			timing: "estimated",
		}),
	];
}

/** The commands a render job sends when it starts: a new picture track and a placeholder on it (composition-jobs.ts). */
function renderStart(): Cmd[] {
	return [
		C("track.add", {
			id: "trk_fake_render",
			type: "visual",
			name: "HyperFrames",
		}),
		C("segment.add", {
			track_id: "trk_fake_render",
			id: "seg_fake_render",
			asset: {
				id: "asset_fake_render",
				kind: "placeholder",
				name: "fake-composition",
				provenance: {
					provider: "fake-render",
					recipe_hash: "b".repeat(64),
				},
				props: {
					for_kind: "video",
					label: "fake-composition",
					expected_duration_us: 1_000_000,
				},
			},
			at_us: 0,
			duration_us: 1_000_000,
		}),
	];
}

/** A render's start aimed at the video track the draft already has (`track_id` of composition-jobs.ts). */
function renderOnVideo(doc: VideoDocument): Cmd[] {
	const [first] = renderStart().slice(1);
	const track = doc.tracks.find((t) => t.capcut?.type === "video")?.id;
	return [
		{
			...(first as Cmd),
			params: { ...(first as Cmd).params, track_id: track, at_us: 20_000_000 },
		},
	];
}

/** A voice on a sound track the job makes ("Narration", speech-jobs.ts when the project has none). */
const voiceOnNewTrack = (): Cmd[] => [
	C("track.add", {
		id: "trk_fake_narration",
		type: "audio",
		name: "Narration",
	}),
	C("segment.add", {
		track_id: "trk_fake_narration",
		id: "seg_fake_narration",
		asset: {
			id: "asset_fake_narration",
			kind: "placeholder",
			name: "Narration",
			provenance: { provider: "fake-tts", recipe_hash: "d".repeat(64) },
			props: { for_kind: "audio", label: "Narration" },
		},
		at_us: 0,
		duration_us: 1_000_000,
	}),
];

/** A job's start the way the job does it: the project's apply as the system. A 409 comes back as its code. */
function startJob(id: string, commands: Cmd[]): string {
	const project = daemon.projects.get(id);
	if (!project) throw new Error(`no project ${id}`);
	try {
		const r = project.apply({
			commands: commands as never,
			actor: "system",
			label: "fake job start",
		});
		return r.ok ? "ok" : `rejected ${JSON.stringify(r.errors)}`;
	} catch (e) {
		if (e instanceof ApiError) return e.body.code;
		throw e;
	}
}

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

beforeAll(() => {
	root = realpathSync(mkdtempSync(join("/tmp", "fc-draft-placeholder.")));
	process.env.FISHCUT_PROJECTS_DIR = join(root, "fishcut-projects");
	const media = join(root, "media");
	mkdirSync(media, { recursive: true });
	for (const f of ["fake-clip-1.mp4", "fake-clip-2.mp4", "fake-music.mp3"])
		writeFileSync(join(media, f), `fake bytes of ${f}`);
	for (const [rel, text] of Object.entries(syntheticDrafts())) {
		const file = join(root, "src", rel);
		mkdirSync(join(file, ".."), { recursive: true });
		writeFileSync(file, text.replaceAll("/synthetic-media", media), "utf8");
	}
	daemon = new Daemon({
		dataDir: join(root, "data"),
		socket: join(root, "d.sock"),
		gitSha: "test",
		draftHolders: async (draft) => (unanswered.has(draft) ? undefined : []),
	});
	daemon.start();
	token = JSON.parse(
		readFileSync(join(root, "data/daemon.json"), "utf8"),
	).token;
});

afterAll(async () => {
	await daemon.stop();
	rmSync(root, { recursive: true, force: true });
});

describe("draftSideOf: the document as the draft gets it (#1554)", () => {
	test("placeholders, their assets and the job's own tracks that held only placeholders are left out; the rest is kept", async () => {
		const p = await draftProject();
		const project = daemon.projects.get(p.id);
		expect(
			startJob(p.id, [
				...voiceStart(p.doc),
				...voiceOnNewTrack(),
				...renderOnVideo(p.doc),
			]),
		).toBe("ok");
		const doc = project?.doc as VideoDocument;
		const side = draftSideOf(doc);
		expect(segs(side).some((s) => s.kind === "placeholder")).toBe(false);
		expect(side.assets.some((a) => a.kind === "placeholder")).toBe(false);
		expect(side.tracks.map((t) => t.id)).toEqual(p.doc.tracks.map((t) => t.id));
		expect(side.tracks).toEqual(p.doc.tracks);
		// nothing to leave out: the same document
		expect(draftSideOf(p.doc)).toBe(p.doc);
		// a track the draft gave that only a placeholder still holds stays, empty (S1 of the review): the document
		// without the placeholder writes it so
		const onlyPlaceholders = {
			...doc,
			tracks: doc.tracks.map((t) => ({
				...t,
				segments: t.segments.filter((s) => s.kind === "placeholder"),
			})),
		} as VideoDocument;
		const kept = draftSideOf(onlyPlaceholders);
		expect(kept.tracks.map((t) => t.id)).toEqual(p.doc.tracks.map((t) => t.id));
		expect(segs(kept)).toEqual([]);
	});
});

describe("while a job runs, its placeholder stays out of the draft (#1554)", () => {
	test(
		"a voice on the sound track and a render on the video track: the draft folder is byte for byte the same",
		async () => {
			for (const previousWrite of [false, true]) {
				const p = await draftProject();
				const video = segs(p.doc).find((s) => s.kind === "video")?.id;
				if (previousWrite)
					expect(
						(
							await screen(at(p.id, "/apply"), {
								commands: [
									C("segment.set_transform", {
										segment_id: video,
										props: { opacity: 0.5 },
									}),
								],
							})
						).status,
					).toBe(200);
				const before = snapshot(p.draft);
				expect(startJob(p.id, voiceStart(p.doc))).toBe("ok");
				expect(snapshot(p.draft)).toBe(before);
				expect(startJob(p.id, renderOnVideo(p.doc))).toBe("ok");
				expect(snapshot(p.draft)).toBe(before);
				const doc = daemon.projects.get(p.id)?.doc as VideoDocument;
				expect(
					segs(doc)
						.filter((s) => s.kind === "placeholder")
						.map((s) => s.id)
						.sort(),
				).toEqual(["seg_fake_render", "seg_fake_voice"]);
			}
		},
		SLOW,
	);

	test(
		"an edit made while the job runs is written and read back without the placeholder (no draft_unverified)",
		async () => {
			const p = await draftProject();
			expect(
				startJob(p.id, [
					...voiceStart(p.doc),
					...voiceOnNewTrack(),
					...renderOnVideo(p.doc),
				]),
			).toBe("ok");
			const video = segs(p.doc).find((s) => s.kind === "video")?.id;
			const r = await screen(at(p.id, "/apply"), {
				commands: [
					C("segment.set_transform", {
						segment_id: video,
						props: { opacity: 0.4 },
					}),
				],
			});
			expect(r.status).toBe(200);
			expect(r.body.draft).toMatchObject({ written: true, verified: true });
			const written = [
				readFileSync(join(p.draft, "draft_info.json"), "utf8"),
				readFileSync(join(p.draft, "fishcut.json"), "utf8"),
			].join("\n");
			for (const id of [
				"seg_fake_voice",
				"asset_fake_voice",
				"seg_fake_render",
				"asset_fake_render",
				"trk_fake_narration",
				"seg_fake_narration",
			])
				expect(written).not.toContain(id);
			// undo of that edit writes the draft back, still without the placeholder
			expect((await screen(at(p.id, "/undo"), {})).status).toBe(200);
			expect(
				readFileSync(join(p.draft, "draft_info.json"), "utf8"),
			).not.toContain("seg_fake_voice");
		},
		SLOW,
	);

	test(
		"a placeholder-only start still meets the draft's states: changed, open, unchecked, missing refuse it and keep nothing",
		async () => {
			const states: [string, (p: { draft: string }) => void][] = [
				[
					"draft_changed",
					(p) => {
						// CapCut saved the draft: both timeline files change
						const main = JSON.parse(
							readFileSync(join(p.draft, "Timelines/project.json"), "utf8"),
						).main_timeline_id as string;
						for (const f of [
							join(p.draft, "draft_info.json"),
							join(p.draft, "Timelines", main, "draft_info.json"),
						]) {
							const j = JSON.parse(readFileSync(f, "utf8"));
							j.update_time = Number(j.update_time ?? 0) + 1;
							writeFileSync(f, JSON.stringify(j));
						}
					},
				],
				["draft_open", (p) => writeFileSync(join(p.draft, ".locked"), "")],
				// lsof has not answered since the project opened
				["draft_unchecked", () => {}],
				["draft_missing", (p) => renameSync(p.draft, `${p.draft}-moved-away`)],
			];
			for (const [code, make] of states) {
				const p = await draftProject((draft) => {
					if (code === "draft_unchecked") unanswered.add(draft);
				});
				make(p);
				expect({ code, got: startJob(p.id, voiceStart(p.doc)) }).toEqual({
					code,
					got: code,
				});
				const doc = daemon.projects.get(p.id)?.doc as VideoDocument;
				expect(segs(doc).some((s) => s.kind === "placeholder")).toBe(false);
				unanswered.delete(p.draft);
			}
		},
		SLOW,
	);
});

describe("draft/judge answers a job's start as the real apply does (#1554)", () => {
	test(
		"a voice start, a render on the video track and a render on a new picture track: the same answer from both",
		async () => {
			for (const [key, make, status] of [
				["voice", (d: VideoDocument) => voiceStart(d), 200],
				["render", (d: VideoDocument) => renderOnVideo(d), 200],
				["render on a new track", () => renderStart(), 409],
			] as const) {
				const p = await draftProject();
				const commands = make(p.doc);
				const before = snapshot(p.draft);
				const judged = await screen(at(p.id, "/draft/judge"), {
					cases: { [key]: commands },
				});
				expect(judged.status).toBe(200);
				const real = await screen(at(p.id, "/apply"), {
					commands,
					label: key,
				});
				expect({ key, ...comparable(judged.body.verdicts[key]) }).toEqual({
					key,
					...asVerdict(real),
				});
				expect({ key, status: real.status }).toEqual({ key, status });
				expect(snapshot(p.draft)).toBe(before);
			}
		},
		SLOW,
	);

	test(
		"while a job's placeholder is in the project and another result waits (judgeFrom), an edit is judged as it is applied",
		async () => {
			const cases = (
				video: string,
				doc: VideoDocument | undefined,
			): [string, Cmd[]][] => [
				[
					"opacity",
					[
						C("segment.set_transform", {
							segment_id: video,
							props: { opacity: 0.3 },
						}),
					],
				],
				["render start", doc ? renderOnVideo(doc) : []],
			];
			for (const [key] of cases("", undefined)) {
				const p = await draftProject();
				const video = segs(p.doc).find((s) => s.kind === "video")?.id as string;
				const commands = cases(video, p.doc).find(
					([k]) => k === key,
				)?.[1] as Cmd[];
				// a voice job runs (its placeholder is in the project) ...
				expect(startJob(p.id, voiceStart(p.doc))).toBe("ok");
				// ... and another job's result arrives during a drag, so it waits (the judge's judgeFrom path)
				expect(
					startJob(p.id, [
						C("asset.add", {
							id: "asset_fake_pending",
							kind: "placeholder",
							provenance: { provider: "fake-job", recipe_hash: "c".repeat(64) },
							props: { for_kind: "audio", label: "fake job" },
						}),
					]),
				).toBe("ok");
				const project = daemon.projects.get(p.id);
				if (!project) throw new Error("no project");
				const gid = (
					await screen(at(p.id, "/gesture/begin"), { label: "drag" })
				).body.gesture_id as string;
				const sound = project.doc.assets.find((a) => a.kind === "audio");
				if (!sound) throw new Error("the synthetic draft has a sound");
				const { capcut: _capcut, ...plain } = sound;
				project.writeBack("asset_fake_pending", {
					...plain,
					id: "asset_fake_pending",
				});
				const judged = await screen(at(p.id, "/draft/judge"), {
					cases: { [key]: commands },
				});
				expect(judged.status).toBe(200);
				await screen(at(p.id, "/gesture/update"), {
					gesture_id: gid,
					commands,
				});
				const real = await screen(at(p.id, "/gesture/commit"), {
					gesture_id: gid,
				});
				expect({ key, ...comparable(judged.body.verdicts[key]) }).toEqual({
					key,
					...(real.status === 200
						? { warnings: expect.any(Array) }
						: asVerdict(real)),
				});
				expect({ key, status: real.status }).toEqual({ key, status: 200 });
				// what was written carries the waiting result and this edit, not a placeholder
				const written = readFileSync(join(p.draft, "fishcut.json"), "utf8");
				expect(written).toContain("asset_fake_pending");
				for (const id of ["seg_fake_voice", "seg_fake_render", "HyperFrames"])
					expect(written).not.toContain(id);
			}
		},
		SLOW,
	);
});
