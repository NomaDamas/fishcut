// One rule for the screen and the CLI on a draft project (#1482): the daemon's commit guard refuses a change CapCut
// cannot read (it would land only in fishcut.json) and writes a partly readable one with its warning, whatever sends
// it; and a text or an imported file the screen puts on the timeline reaches the draft. The request bodies are the
// screen's own (apps/web features/edit/lib/commands.ts). All values plainly fake (the synthetic draft).
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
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
import { draftToDocument } from "@fishcut/core/capcut/document";
import { readDraftFolder } from "@fishcut/core/capcut/draft-folder";
import {
	draftHolders,
	mediaByStat,
	startDraftProject,
	thisMacCache,
} from "@fishcut/core/capcut/draft-sync";
import { syntheticDrafts } from "@fishcut/core/capcut/synthetic-drafts";
import { CommandRunner, createDefaultCommands } from "@fishcut/core/commands";
import type { VideoDocument } from "@fishcut/core/document";
import { FFMPEG } from "@fishcut/core/ffmpeg";
import { createDefaultKinds } from "@fishcut/core/kinds";
import { Daemon } from "../src/daemon.ts";
import type { ProjectEvent } from "../src/project.ts";

const SLOW = 60_000;

let root: string;
let src: string;
let clip: string;
let daemon: Daemon;
let token = "";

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

function startDaemon(): void {
	daemon = new Daemon({
		dataDir: join(root, "data"),
		socket: join(root, "d.sock"),
		gitSha: "test",
		draftHolders: (draft) => draftHolders(draft),
	});
	daemon.start();
	token = JSON.parse(
		readFileSync(join(root, "data/daemon.json"), "utf8"),
	).token;
}

let n = 0;
async function draftProject(
	/** Changes the document the draft project starts from (a project an older build left, a pending job). */
	start: (doc: VideoDocument) => VideoDocument = (d) => d,
): Promise<{
	draft: string;
	dir: string;
	id: string;
	doc: VideoDocument;
}> {
	const draft = join(root, "drafts", `fishcut-test-rule-${n}`);
	const dir = join(root, "projects", `p${n++}`);
	cpSync(join(src, "synthetic-basic"), draft, { recursive: true });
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
		doc: start({ ...plain, id: crypto.randomUUID() }),
		documentId: plain.id,
	});
	const opened = await local("/api/projects/open", { path: dir });
	expect(opened.body.error).toBeUndefined();
	const id = opened.body.project.id as string;
	await daemon.projects.get(id).holdersLookedUp();
	return { draft, dir, id, doc: (await screen(at(id))).body.doc };
}

const at = (id: string, rest = "") => `/api/projects/${id}${rest}`;

/** Every file under a folder and its bytes ("" when it is not there). */
function snapshot(dir: string): string {
	if (!existsSync(dir)) return "";
	const out: string[] = [];
	const walk = (d: string, rel: string) => {
		for (const e of readdirSync(d, { withFileTypes: true }).sort((a, b) =>
			a.name.localeCompare(b.name),
		)) {
			const r = rel === "" ? e.name : `${rel}/${e.name}`;
			if (e.isDirectory()) walk(join(d, e.name), r);
			else out.push(`${r}:${readFileSync(join(d, e.name), "base64")}`);
		}
	};
	walk(dir, "");
	return out.join("\n");
}

function readBack(draft: string): VideoDocument {
	return draftToDocument(readDraftFolder(draft), {
		media: mediaByStat,
		cache: thisMacCache(),
	}).doc as VideoDocument;
}

function namespaceOf(draft: string): {
	tracks?: { [id: string]: { [k: string]: unknown } };
	segments?: { [id: string]: { [k: string]: unknown } };
} {
	const f = join(draft, "fishcut.json");
	return existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : {};
}

const segOf = (doc: VideoDocument, kind: string) =>
	doc.tracks.flatMap((t) => t.segments).find((s) => s.kind === kind)
		?.id as string;
const trackOf = (doc: VideoDocument, type: string) =>
	doc.tracks.find((t) => t.type === type)?.id as string;

const opacity = (segment: string, value: number) => ({
	type: "segment.set_transform",
	params: { segment_id: segment, props: { opacity: value } },
});
const blur = (segment: string, value: number | null) => ({
	type: "segment.set_motion_blur",
	params: { segment_id: segment, props: { motion_blur: value } },
});
const mute = (track: string, muted: boolean) => ({
	type: "track.set",
	params: { track_id: track, muted },
});

beforeAll(() => {
	root = realpathSync(mkdtempSync(join("/tmp", "fc-draft-rule.")));
	process.env.FISHCUT_PROJECTS_DIR = join(root, "fishcut-projects");
	const media = join(root, "media");
	mkdirSync(media, { recursive: true });
	for (const f of ["fake-clip-1.mp4", "fake-clip-2.mp4", "fake-music.mp3"])
		writeFileSync(join(media, f), `fake bytes of ${f}`);
	src = join(root, "src");
	for (const [rel, text] of Object.entries(syntheticDrafts())) {
		const file = join(src, rel);
		mkdirSync(join(file, ".."), { recursive: true });
		writeFileSync(file, text.replaceAll("/synthetic-media", media), "utf8");
	}
	clip = join(root, "fake-new.mp4");
	const made = Bun.spawnSync([
		FFMPEG,
		"-v",
		"error",
		"-y",
		"-f",
		"lavfi",
		"-i",
		"color=c=black:s=64x36:d=1",
		"-c:v",
		"mpeg4",
		clip,
	]);
	if (made.exitCode !== 0) throw new Error(made.stderr.toString());
	startDaemon();
});

afterAll(async () => {
	await daemon.stop();
	rmSync(root, { recursive: true, force: true });
});

/** The screen's import (POST .../import), then `insertFiles`' body: the clip on the main track at 0. */
async function importAndPlace(id: string): Promise<Answer> {
	const r = await fetch(`${daemon.url}${at(id, "/import")}?name=fake-new.mp4`, {
		method: "POST",
		body: readFileSync(clip),
		headers: {
			authorization: `Bearer ${token}`,
			"content-type": "application/octet-stream",
		},
	});
	const media = await r.json();
	expect(r.status).toBe(200);
	return screen(at(id, "/apply"), {
		label: "가져오기",
		commands: [
			{
				type: "segment.insert",
				params: {
					id: "seg_screen_clip",
					asset: { ...media.asset, id: "asset_screen_clip" },
					to: "main",
					at_us: 0,
					duration_us: 1_000_000,
				},
			},
		],
	});
}

describe("the screen is refused like the CLI (#1482)", () => {
	test(
		"a setting that would land only in fishcut.json: 409 draft_unsupported; the draft, the history and backups/ stay",
		async () => {
			const p = await draftProject();
			const video = segOf(p.doc, "video");
			const visual = trackOf(p.doc, "visual");
			const draft = snapshot(p.draft);
			const backups = snapshot(join(p.dir, "backups"));
			const undo = (await screen(at(p.id))).body.project.undo.length;
			for (const command of [
				mute(trackOf(p.doc, "audio"), true),
				{ type: "track.set", params: { track_id: visual, hidden: true } },
				{ type: "track.set", params: { track_id: visual, locked: true } },
				{ type: "track.set_main", params: { track_id: null } },
				{
					type: "segment.set_disabled",
					params: { segment_id: video, disabled: true },
				},
				blur(video, 0.5),
				{
					type: "keyframe.set",
					params: {
						segment_id: segOf(p.doc, "audio"),
						prop: "volume",
						at_us: 0,
						value: 0.5,
					},
				},
			]) {
				const r = await screen(at(p.id, "/apply"), { commands: [command] });
				expect({ command, status: r.status, code: r.body.error?.code }).toEqual(
					{ command, status: 409, code: "draft_unsupported" },
				);
				expect(r.body.error.message).toContain(
					"the edit would change only fishcut.json",
				);
			}
			expect(snapshot(p.draft)).toBe(draft);
			expect(snapshot(join(p.dir, "backups"))).toBe(backups);
			expect((await screen(at(p.id))).body.project.undo.length).toBe(undo);
		},
		SLOW,
	);

	test(
		"no setting is ever written to fishcut.json alone with a 200 (blend, pan, curves, wheels, chroma: refused or mapped)",
		async () => {
			const p = await draftProject();
			const video = segOf(p.doc, "video");
			const audio = segOf(p.doc, "audio");
			for (const command of [
				{
					type: "segment.set_blend",
					params: { segment_id: video, props: { blend: "screen" } },
				},
				{
					type: "segment.set_audio",
					params: { segment_id: audio, props: { pan: -0.5 } },
				},
				{
					type: "segment.set_curves",
					params: {
						segment_id: video,
						props: { curve_y: "0,0 0.3,0.4 0.7,0.8 1,1" },
					},
				},
				{
					type: "segment.set_wheels",
					params: { segment_id: video, props: { wheel_gain_r: 0.3 } },
				},
				{
					type: "segment.set_chroma_key",
					params: { segment_id: video, props: { chroma_color: "#00FF00" } },
				},
			]) {
				const r = await screen(at(p.id, "/apply"), { commands: [command] });
				if (r.status === 200)
					expect({
						command,
						capcut: (r.body.draft.files as string[]).some(
							(f) => f !== "fishcut.json",
						),
					}).toEqual({ command, capcut: true });
				else
					expect({ command, code: r.body.error.code }).toEqual({
						command,
						code: "draft_unsupported",
					});
			}
		},
		SLOW,
	);

	test(
		"a partly readable change is written; the answer and draft_written carry the warning",
		async () => {
			const p = await draftProject();
			const video = segOf(p.doc, "video");
			const events: ProjectEvent[] = [];
			daemon.projects.get(p.id).subscribe((e) => events.push(e));
			const r = await screen(at(p.id, "/apply"), {
				commands: [opacity(video, 0.5), blur(video, 0.5)],
			});
			expect(r.status).toBe(200);
			expect(r.body.draft.warnings).toEqual([
				`fishcut.json also changes: part of this edit is a Fishcut-only value that CapCut ignores (조각 ${video} props.motion_blur)`,
			]);
			const written = events.find((e) => e.event === "draft_written");
			expect(written?.data).toMatchObject({ warnings: r.body.draft.warnings });
		},
		SLOW,
	);

	test(
		"undo and redo across an older Fishcut-only state are written with a warning, never stuck",
		async () => {
			const p = await draftProject();
			const video = segOf(p.doc, "video");
			const audioTrack = trackOf(p.doc, "audio");
			// E1: a readable change with a Fishcut-only one (written, with its warning)
			expect(
				(
					await screen(at(p.id, "/apply"), {
						commands: [opacity(video, 0.5), mute(audioTrack, true)],
					})
				).status,
			).toBe(200);
			// E2: the leftover turned off (a removal: written)
			expect(
				(
					await screen(at(p.id, "/apply"), {
						commands: [mute(audioTrack, false)],
					})
				).status,
			).toBe(200);
			// undo E2 brings back a state CapCut cannot show: written as a replay
			const u = await screen(at(p.id, "/undo"), {});
			expect(u.status).toBe(200);
			expect(u.body.draft.warnings[0]).toContain("only fishcut.json changes");
			expect(namespaceOf(p.draft).tracks?.[audioTrack]?.muted).toBe(true);
			expect((await screen(at(p.id, "/redo"), {})).status).toBe(200);
			expect((await screen(at(p.id, "/undo"), {})).status).toBe(200);
			expect((await screen(at(p.id, "/undo"), {})).status).toBe(200);
			expect((await screen(at(p.id))).body.project.undo.length).toBe(0);
		},
		SLOW,
	);

	test(
		"a drag whose commit is refused: the document goes back to the start, no entry, the windows are told",
		async () => {
			const p = await draftProject();
			const video = segOf(p.doc, "video");
			const events: ProjectEvent[] = [];
			daemon.projects.get(p.id).subscribe((e) => events.push(e));
			const before = (await screen(at(p.id))).body;
			const begin = await screen(at(p.id, "/gesture/begin"), {
				label: "모션 블러",
			});
			const gid = begin.body.gesture_id;
			for (const v of [0.2, 0.4])
				expect(
					(
						await screen(at(p.id, "/gesture/update"), {
							gesture_id: gid,
							commands: blur(video, v),
						})
					).body.accepted,
				).toBe(true);
			const c = await screen(at(p.id, "/gesture/commit"), { gesture_id: gid });
			expect(c.status).toBe(409);
			expect(c.body.error.code).toBe("draft_unsupported");
			const after = (await screen(at(p.id))).body;
			expect(after.doc).toEqual(before.doc);
			expect(after.project.undo.length).toBe(before.project.undo.length);
			expect(after.project.gesture ?? null).toBeNull();
			// the last event the windows got is the document back at the drag's start
			const last = events.filter((e) => e.event === "updated").at(-1);
			expect(last?.data).toMatchObject({ gesture: null });
			expect(events.map((e) => e.event)).not.toContain("committed");
		},
		SLOW,
	);

	test(
		"a project that is not a draft project takes the same settings as before",
		async () => {
			const opened = await local("/api/projects/open", {
				path: join(root, "projects", "plain"),
				create: true,
				name: "fishcut-test-plain",
			});
			const id = opened.body.project.id as string;
			const r = await screen(at(id, "/apply"), {
				commands: [
					{ type: "track.add", params: { id: "trk_a", type: "audio" } },
					mute("trk_a", true),
				],
			});
			expect(r.status).toBe(200);
			expect(r.body.draft).toBeUndefined();
		},
		SLOW,
	);
});

describe("the screen's new 조각 reach the draft (#1482)", () => {
	test(
		"글자: the screen's addText body is written as a CapCut text and reads back",
		async () => {
			const p = await draftProject();
			const r = await screen(at(p.id, "/apply"), {
				label: "글자",
				commands: [
					{
						type: "segment.insert",
						params: {
							to: "new_overlay",
							new_track_id: "trk_screen_text",
							id: "seg_screen_text",
							asset: {
								id: "asset_screen_text",
								kind: "text",
								name: "글자",
								props: { text: "기본 글자" },
							},
							at_us: 0,
							duration_us: 3_000_000,
							props: {},
						},
					},
					{
						type: "track.set",
						params: { track_id: "trk_screen_text", name: "글자" },
					},
				],
			});
			expect(r.status).toBe(200);
			expect(r.body.draft).toMatchObject({ written: true, warnings: [] });
			expect(
				readBack(p.draft).assets.filter((a) => a.props.text === "기본 글자"),
			).toHaveLength(1);
		},
		SLOW,
	);

	test(
		"an imported video placed on the timeline: copied into the draft and read back; undo then redo keeps the copy",
		async () => {
			const p = await draftProject();
			const r = await importAndPlace(p.id);
			expect(r.status).toBe(200);
			const copy = (r.body.draft.files as string[]).find((f) =>
				f.startsWith("Resources/fishcut-media/"),
			);
			expect(copy).toBeDefined();
			expect(readFileSync(join(p.draft, copy as string))).toEqual(
				readFileSync(clip),
			);
			expect(
				readBack(p.draft).assets.some(
					(a) => a.kind === "video" && a.name === "fake-new.mp4",
				),
			).toBe(true);
			expect((await screen(at(p.id, "/undo"), {})).status).toBe(200);
			// the redo makes the copy again from the document it writes, when the draft no longer has it
			rmSync(join(p.draft, copy as string));
			const redone = await screen(at(p.id, "/redo"), {});
			expect(redone.status).toBe(200);
			expect(redone.body.draft.files).toContain(copy);
			expect(readFileSync(join(p.draft, copy as string))).toEqual(
				readFileSync(clip),
			);
			// after a restart, the copy is made from the draft's state again when it is missing
			rmSync(join(p.draft, copy as string));
			await daemon.stop();
			startDaemon();
			const id = (await local("/api/projects/open", { path: p.dir })).body
				.project.id as string;
			const w = await screen(at(id, "/apply"), {
				commands: [
					{
						type: "document.set_name",
						params: { name: "fishcut-test-renamed" },
					},
				],
			});
			expect(w.status).toBe(200);
			expect(w.body.draft.files).toContain(copy);
			expect(existsSync(join(p.draft, copy as string))).toBe(true);
		},
		SLOW,
	);

	test(
		"the media bin: an asset only added, then placed by id, is one entry; undo gives the pool asset back as it was",
		async () => {
			const p = await draftProject();
			const r = await fetch(
				`${daemon.url}${at(p.id, "/import")}?name=fake-new.mp4`,
				{
					method: "POST",
					body: readFileSync(clip),
					headers: {
						authorization: `Bearer ${token}`,
						"content-type": "application/octet-stream",
					},
				},
			);
			const media = await r.json();
			const added = await screen(at(p.id, "/apply"), {
				label: "가져오기",
				commands: [
					{ type: "asset.add", params: { ...media.asset, id: "asset_pool" } },
				],
			});
			expect(added.status).toBe(200);
			const pooled = (await screen(at(p.id))).body;
			const placed = await screen(at(p.id, "/apply"), {
				label: "놓기",
				commands: [
					{
						type: "segment.insert",
						params: {
							id: "seg_pool",
							asset_id: "asset_pool",
							to: "main",
							at_us: 0,
							duration_us: 1_000_000,
						},
					},
				],
			});
			expect(placed.status).toBe(200);
			const after = (await screen(at(p.id))).body;
			expect(after.project.undo.length).toBe(pooled.project.undo.length + 1);
			expect(
				after.doc.assets.filter((a: { id: string }) => a.id === "asset_pool"),
			).toHaveLength(1);
			expect((await screen(at(p.id, "/undo"), {})).status).toBe(200);
			const undone = (await screen(at(p.id))).body;
			expect(undone.doc).toEqual(pooled.doc);
		},
		SLOW,
	);

	test(
		"layer moves: one CapCut can show is written with no layer in fishcut.json; one it cannot is refused",
		async () => {
			const p = await draftProject();
			const overlay = (k: string) => ({
				type: "segment.insert",
				params: {
					id: `seg_overlay_${k}`,
					to: "new_overlay",
					new_track_id: `trk_overlay_${k}`,
					at_us: 0,
					duration_us: 1_000_000,
					asset: {
						id: `asset_overlay_${k}`,
						kind: "video",
						name: `fake-${k}.mp4`,
						source: {
							root: "project",
							path: `media/imported/fake-${k}.mp4`,
							sha256: k.repeat(64),
						},
						props: {
							duration_us: 1_000_000,
							width: 64,
							height: 36,
							has_audio: false,
						},
					},
				},
			});
			for (const k of ["1", "2"]) {
				mkdirSync(join(p.dir, "media", "imported"), { recursive: true });
				cpSync(clip, join(p.dir, "media", "imported", `fake-${k}.mp4`));
				expect(
					(await screen(at(p.id, "/apply"), { commands: [overlay(k)] })).status,
				).toBe(200);
			}
			const doc = (await screen(at(p.id))).body.doc as VideoDocument;
			const layerOf = (id: string) =>
				doc.tracks.find((t) => t.id === id)?.layer as number;
			const swap = (a: string, b: string) => [
				{ type: "track.set_layer", params: { track_id: a, layer: layerOf(b) } },
				{ type: "track.set_layer", params: { track_id: b, layer: layerOf(a) } },
			];
			const shown = await screen(at(p.id, "/apply"), {
				commands: swap("trk_overlay_1", "trk_overlay_2"),
			});
			expect(shown.status).toBe(200);
			expect(
				Object.values(namespaceOf(p.draft).tracks ?? {}).filter(
					(t) => "layer" in t,
				),
			).toEqual([]);
			const [text, sticker] = doc.tracks.filter(
				(t) =>
					t.type === "visual" &&
					(t.segments[0]?.kind === "text" || t.segments[0]?.kind === "capcut"),
			);
			const hidden = await screen(at(p.id, "/apply"), {
				commands: swap(text?.id as string, sticker?.id as string),
			});
			expect(hidden.status).toBe(409);
			expect(hidden.body.error.code).toBe("draft_unsupported");
		},
		SLOW,
	);
});

describe("refusals and what waits (#1482)", () => {
	// #1482 (a082a6674): updates preview against the document; only commit inspects the currently saved draft.
	test(
		"external changes during any generated drag-preview sequence survive the refused commit",
		async () => {
			for (const count of [1, 3, 5]) {
				const p = await draftProject();
				const v = segOf(p.doc, "video");
				const begin = await screen(at(p.id, "/gesture/begin"), {
					label: "gesture preview",
				});
				const gesture_id = begin.body.gesture_id;
				const rootFile = join(p.draft, "draft_info.json");
				const raw = JSON.parse(readFileSync(rootFile, "utf8"));
				raw.external_save = count;
				const text = JSON.stringify(raw);
				const projectFile = JSON.parse(
					readFileSync(join(p.draft, "Timelines/project.json"), "utf8"),
				).main_timeline_id;
				for (const f of [
					rootFile,
					join(p.draft, "Timelines", projectFile, "draft_info.json"),
				])
					writeFileSync(f, text);
				for (let i = 0; i < count; i++) {
					const preview = await screen(at(p.id, "/gesture/update"), {
						gesture_id,
						commands: [opacity(v, (i + 1) / 10)],
					});
					expect(preview.body.accepted).toBe(true);
				}
				const result = await screen(at(p.id, "/gesture/commit"), {
					gesture_id,
				});
				expect(result.status).toBe(409);
				expect(result.body.error.code).toBe("draft_changed");
				expect(readFileSync(rootFile, "utf8")).toBe(text);
				expect((await screen(at(p.id))).body.project.undo).toEqual([]);
			}
		},
		SLOW,
	);

	test(
		"an imported video refused with draft_open copies nothing; the same edit once the draft is closed copies it",
		async () => {
			const p = await draftProject();
			writeFileSync(join(p.draft, ".locked"), "");
			const refused = await importAndPlace(p.id);
			expect(refused.status).toBe(409);
			expect(refused.body.error.code).toBe("draft_open");
			expect(existsSync(join(p.draft, "Resources", "fishcut-media"))).toBe(
				false,
			);
			rmSync(join(p.draft, ".locked"));
			const r = await importAndPlace(p.id);
			expect(r.status).toBe(200);
			const copy = (r.body.draft.files as string[]).find((f) =>
				f.startsWith("Resources/fishcut-media/"),
			);
			expect(readFileSync(join(p.draft, copy as string))).toEqual(
				readFileSync(clip),
			);
		},
		SLOW,
	);

	test(
		"a job's result that waited for a drag reaches the draft when the drag's commit is refused, without the drag's change",
		async () => {
			const PLACEHOLDER = "asset_job_pending";
			const draft = join(root, "drafts", `fishcut-test-rule-job-${n}`);
			const dir = join(root, "projects", `job${n++}`);
			cpSync(join(src, "synthetic-basic"), draft, { recursive: true });
			const folder = readDraftFolder(draft);
			const plain = JSON.parse(
				JSON.stringify(
					draftToDocument(folder, { media: mediaByStat, cache: thisMacCache() })
						.doc,
				),
			) as VideoDocument;
			const video = segOf(plain, "video");
			// the document has a pending job and a 조각 at opacity 0.6 the draft does not have yet
			startDraftProject(dir, {
				draft,
				source: folder,
				documentId: plain.id,
				doc: {
					...plain,
					id: crypto.randomUUID(),
					assets: [
						...plain.assets,
						{
							id: PLACEHOLDER,
							kind: "placeholder",
							provenance: {
								provider: "fake-job",
								recipe_hash: "e".repeat(64),
								job_id: "job_fake",
							},
							props: { for_kind: "audio", label: "fake job" },
						},
					],
					tracks: plain.tracks.map((t) => ({
						...t,
						segments: t.segments.map((s) =>
							s.id === video
								? { ...s, props: { ...s.props, opacity: 0.6 } }
								: s,
						),
					})),
				} as VideoDocument,
			});
			const id = (await local("/api/projects/open", { path: dir })).body.project
				.id as string;
			const project = daemon.projects.get(id);
			await project.holdersLookedUp();
			const events: ProjectEvent[] = [];
			project.subscribe((e) => events.push(e));
			const audioTrack = trackOf(plain, "audio");
			const begin = await screen(at(id, "/gesture/begin"), { label: "끌기" });
			const gid = begin.body.gesture_id;
			expect(
				(
					await screen(at(id, "/gesture/update"), {
						gesture_id: gid,
						commands: mute(audioTrack, true),
					})
				).body.accepted,
			).toBe(true);
			const sound = project.doc.assets.find((a) => a.kind === "audio");
			if (!sound) throw new Error("the synthetic draft has no sound");
			const { capcut: _capcut, ...finished } = sound;
			project.writeBack(PLACEHOLDER, { ...finished, id: PLACEHOLDER });
			const c = await screen(at(id, "/gesture/commit"), { gesture_id: gid });
			expect(c.status).toBe(409);
			expect(c.body.error.code).toBe("draft_unsupported");
			await project.holdersLookedUp();
			await new Promise((r) => setTimeout(r, 50));
			const opacityInDraft = readBack(draft)
				.tracks.flatMap((t) => t.segments)
				.find((s) => s.id === video)?.props.opacity;
			expect(opacityInDraft).toBe(0.6);
			expect(namespaceOf(draft).tracks?.[audioTrack]?.muted).toBeUndefined();
			const written = events.filter((e) => e.event === "draft_written");
			expect(written.map((e) => e.data)).toEqual([
				expect.objectContaining({ reason: "write_back" }),
			]);
		},
		SLOW,
	);
});

/** A clip file in the project's import folder and the asset the import route gives it (no CapCut fields). */
function pooledClip(dir: string, id: string): VideoDocument["assets"][number] {
	mkdirSync(join(dir, "media", "imported"), { recursive: true });
	cpSync(clip, join(dir, "media", "imported", "fake-new.mp4"));
	return {
		id,
		kind: "video",
		name: "fake-new.mp4",
		source: {
			root: "project",
			path: "media/imported/fake-new.mp4",
			sha256: "ab".repeat(32),
		},
		props: {
			duration_us: 1_000_000,
			width: 64,
			height: 36,
			has_audio: false,
			has_alpha: false,
		},
	} as VideoDocument["assets"][number];
}

const placePooled = (assetId: string) => ({
	type: "segment.insert",
	params: {
		id: "seg_placed",
		asset_id: assetId,
		to: "new_overlay",
		new_track_id: "trk_placed",
		at_us: 0,
		duration_us: 1_000_000,
	},
});

describe("a pool asset the seeded swap cannot replace (#1482)", () => {
	const runner = new CommandRunner(
		createDefaultKinds(),
		createDefaultCommands(),
	);
	const edited = (doc: VideoDocument, commands: object[]): VideoDocument => {
		const r = runner.apply(doc, commands as never, { actor: "ai" });
		if (!r.ok) throw new Error(JSON.stringify(r.errors));
		return r.doc;
	};

	test(
		"used by a 조각 an older build placed (it lives only in fishcut.json): apply and a drag answer that the 조각 is outside the draft, with its id (#1534)",
		async () => {
			let dir = "";
			const p = await draftProject((d) => {
				dir = join(root, "projects", `p${n - 1}`);
				return edited(d, [
					{ type: "asset.add", params: pooledClip(dir, "asset_pool") },
					{
						type: "segment.insert",
						params: {
							id: "seg_left",
							asset_id: "asset_pool",
							to: "new_overlay",
							new_track_id: "trk_left",
							at_us: 0,
							duration_us: 1_000_000,
						},
					},
				]);
			});
			// the one answer of the state (#1561): which 조각, the two ways out and their cost, the ids for the screen
			const outside = {
				code: "draft_unsupported",
				details: {
					segments: ["seg_left"],
					reimport: `/api/projects/${p.id}/draft/reimport`,
				},
			};
			const says =
				"a 조각 of this project is not in CapCut's draft: seg_left (track";
			const draft = snapshot(p.draft);
			const before = (await screen(at(p.id))).body;
			const r = await screen(at(p.id, "/apply"), {
				commands: [placePooled("asset_pool")],
			});
			expect(r.status).toBe(409);
			expect(r.body.error).toMatchObject(outside);
			expect(r.body.error.message).toContain(says);
			expect(r.body.error.message).toContain("cannot be undone");
			expect(r.body.error.message).toContain("초안 다시 불러오기");
			const events: ProjectEvent[] = [];
			daemon.projects.get(p.id).subscribe((e) => events.push(e));
			const gid = (await screen(at(p.id, "/gesture/begin"), { label: "놓기" }))
				.body.gesture_id;
			expect(
				(
					await screen(at(p.id, "/gesture/update"), {
						gesture_id: gid,
						commands: placePooled("asset_pool"),
					})
				).body.accepted,
			).toBe(true);
			const c = await screen(at(p.id, "/gesture/commit"), { gesture_id: gid });
			expect(c.status).toBe(409);
			expect(c.body.error).toMatchObject(outside);
			expect(c.body.error.message).toContain(says);
			const after = (await screen(at(p.id))).body;
			expect(after.doc).toEqual(before.doc);
			expect(after.project.undo.length).toBe(before.project.undo.length);
			expect(snapshot(p.draft)).toBe(draft);
			expect(
				events.filter((e) => e.event === "updated").at(-1)?.data,
			).toMatchObject({ gesture: null });
			expect(events.map((e) => e.event)).not.toContain("committed");
			// the leftover itself: untouched until edited; an edit of it is refused with the same answer, deleting it
			// is written
			const edit = await screen(at(p.id, "/apply"), {
				commands: [
					{
						type: "segment.set_transform",
						params: { segment_id: "seg_left", props: { opacity: 0.5 } },
					},
				],
			});
			expect(edit.body.error).toMatchObject(outside);
			expect(edit.body.error.message).toContain(says);
			const del = await screen(at(p.id, "/apply"), {
				commands: [
					{ type: "segment.delete", params: { segment_id: "seg_left" } },
				],
			});
			expect(del.status).toBe(200);
		},
		SLOW,
	);

	test(
		"a reference with its note (the other state asset.delete refuses) is refused before any swap: a reference takes no track",
		async () => {
			let dir = "";
			const p = await draftProject((d) => {
				dir = join(root, "projects", `p${n - 1}`);
				const { kind: _k, ...file } = pooledClip(dir, "asset_ref");
				return edited(d, [
					{
						type: "asset.add",
						params: {
							...file,
							kind: "reference",
							props: {
								duration_us: 1_000_000,
								width: 64,
								height: 36,
								has_audio: false,
							},
						},
					},
					{
						type: "note.add",
						params: {
							text: "가짜 레퍼런스",
							at_us: 0,
							reference_id: "asset_ref",
						},
					},
				]);
			});
			const r = await screen(at(p.id, "/apply"), {
				commands: [placePooled("asset_ref")],
			});
			expect(r.status).toBe(409);
			expect(r.body.error.code).toBe("draft_unsupported");
			expect(r.body.error.message).toContain(
				"asset asset_ref: kind reference has no CapCut entry Fishcut can make",
			);
		},
		SLOW,
	);

	test(
		"a job's result that fills a pool asset during a drag placing it: the commit seeds from the filled document",
		async () => {
			const PLACEHOLDER = "asset_job_pending";
			const p = await draftProject((doc) => ({
				...doc,
				assets: [
					...doc.assets,
					{
						id: PLACEHOLDER,
						kind: "placeholder",
						provenance: {
							provider: "fake-job",
							recipe_hash: "e".repeat(64),
							job_id: "job_fake",
						},
						props: { for_kind: "video", label: "fake job" },
					} as unknown as VideoDocument["assets"][number],
				],
			}));
			const project = daemon.projects.get(p.id);
			const gid = (await screen(at(p.id, "/gesture/begin"), { label: "놓기" }))
				.body.gesture_id;
			const u = await screen(at(p.id, "/gesture/update"), {
				gesture_id: gid,
				commands: placePooled(PLACEHOLDER),
			});
			expect(u.body.accepted).toBe(true);
			// the job finishes during the drag: the placeholder becomes a clip of the project
			const { id: _id, ...filled } = pooledClip(p.dir, "x");
			project.writeBack(PLACEHOLDER, { ...filled, id: PLACEHOLDER } as never);
			const c = await screen(at(p.id, "/gesture/commit"), { gesture_id: gid });
			expect(c.body.error).toBeUndefined();
			expect(c.status).toBe(200);
			await project.holdersLookedUp();
			expect(
				readBack(p.draft).assets.some(
					(a) => a.kind === "video" && a.name === "fake-new.mp4",
				),
			).toBe(true);
		},
		SLOW,
	);
});

describe("a dry run is only an answer (#1482)", () => {
	// #1482 (4bb91ee01): a writable native change plus optional Fishcut-only settings follows the same write rule.
	test(
		"previewing generated native edit batches leaves bytes and history untouched before the real write",
		async () => {
			for (let mask = 0; mask < 4; mask++) {
				const p = await draftProject();
				const video = segOf(p.doc, "video");
				const value = (mask + 1) / 10;
				const commands = [
					opacity(video, value),
					...(mask & 1 ? [blur(video, 0.2)] : []),
					...(mask & 2 ? [mute(trackOf(p.doc, "audio"), true)] : []),
				];
				const before = snapshot(p.draft);
				const history = (await screen(at(p.id))).body.project.undo;
				const preview = await screen(at(p.id, "/apply"), {
					dry_run: true,
					commands,
				});
				expect(preview.status).toBe(200);
				expect((await screen(at(p.id))).body.project.undo).toEqual(history);
				expect(snapshot(p.draft)).toBe(before);
				const real = await screen(at(p.id, "/apply"), { commands });
				expect(real.status).toBe(200);
				expect(
					readBack(p.draft)
						.tracks.flatMap((t) => t.segments)
						.find((s) => s.id === video)?.props.opacity,
				).toBeCloseTo(value);
			}
		},
		SLOW,
	);

	test(
		"a refused batch in a dry run answers 409 and tells the windows nothing",
		async () => {
			const p = await draftProject();
			const events: ProjectEvent[] = [];
			daemon.projects.get(p.id).subscribe((e) => events.push(e));
			const r = await screen(at(p.id, "/apply"), {
				dry_run: true,
				commands: [
					{
						type: "segment.insert",
						params: {
							to: "new_overlay",
							new_track_id: "trk_solid",
							id: "seg_solid",
							asset: { id: "asset_solid", kind: "solid", props: {} },
							at_us: 0,
							duration_us: 1_000_000,
						},
					},
				],
			});
			expect(r.status).toBe(409);
			expect(r.body.error.code).toBe("draft_unsupported");
			expect(events.map((e) => e.event)).not.toContain("draft_refused");
		},
		SLOW,
	);
});
