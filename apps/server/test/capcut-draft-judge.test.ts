// The daemon's judge of draft edits (#1534): `POST /api/projects/:id/draft/judge` answers, per case, what a real apply
// of those commands would answer for the draft, and writes nothing. Each verdict is compared with the real apply of
// the same commands on the same state: the edits of the screen's controls, a job's result waiting to be written, a
// keyframed 조각 just split, a 조각 outside the draft. All values plainly fake (the synthetic draft of
// packages/core/capcut/synthetic-drafts.ts).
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
import {
	DraftWriteUnsupported,
	draftToDocument,
} from "@fishcut/core/capcut/document";
import { readDraftFolder } from "@fishcut/core/capcut/draft-folder";
import {
	draftOfDocument,
	mediaByStat,
	segmentsOutsideDraft,
	startDraftProject,
	thisMacCache,
} from "@fishcut/core/capcut/draft-sync";
import { syntheticDrafts } from "@fishcut/core/capcut/synthetic-drafts";
import { CommandRunner, createDefaultCommands } from "@fishcut/core/commands";
import type { VideoDocument } from "@fishcut/core/document";
import { createDefaultKinds } from "@fishcut/core/kinds";
import { Daemon } from "../src/daemon.ts";
import { CODEC_NO_FIELDS, type ProjectEvent } from "../src/project.ts";

const SLOW = 60_000;

let root: string;
let src: string;
let daemon: Daemon;
let token = "";
/** `lsof` lookups the daemon made, by draft: a stand-in that answers "nobody has it open" and counts. */
const lookups = new Map<string, number>();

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
const runner = new CommandRunner(createDefaultKinds(), createDefaultCommands());
const C = (type: string, params: object): Cmd => ({ type, params });

function edited(doc: VideoDocument, commands: Cmd[]): VideoDocument {
	const r = runner.apply(doc, commands as never, { actor: "ai" });
	if (!r.ok) throw new Error(JSON.stringify(r.errors));
	return r.doc;
}

let n = 0;
async function draftProject(
	start: (doc: VideoDocument, dir: string) => VideoDocument = (d) => d,
): Promise<{ draft: string; dir: string; id: string; doc: VideoDocument }> {
	const draft = join(root, "drafts", `fishcut-test-judge-${n}`);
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
		doc: start({ ...plain, id: crypto.randomUUID() }, dir),
		documentId: plain.id,
	});
	const opened = await local("/api/projects/open", { path: dir });
	expect(opened.body.error).toBeUndefined();
	const id = opened.body.project.id as string;
	await daemon.projects.get(id).holdersLookedUp();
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
	return out.join("\n");
}

const segs = (doc: VideoDocument) => doc.tracks.flatMap((t) => t.segments);
const segOf = (doc: VideoDocument, kind: string) =>
	segs(doc).find((s) => s.kind === kind)?.id as string;
const trackOf = (doc: VideoDocument, type: string) =>
	doc.tracks.find((t) => t.type === type)?.id as string;

const PLACEHOLDER = "asset_pending_judge";

/**
 * A draft project whose job result came during a drag and waits to be written, and a 조각 at 0.6 the draft does not
 * have yet: the draft on disk lags behind the history. `v` is that 조각, `gid` the open drag.
 */
async function pendingResult(): Promise<{
	p: { draft: string; dir: string; id: string };
	v: string;
	gid: string;
}> {
	let v = "";
	const p = await draftProject((d) => {
		v = segOf(d, "video");
		return {
			...d,
			assets: [
				...d.assets,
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
			tracks: d.tracks.map((t) => ({
				...t,
				segments: t.segments.map((s) =>
					s.id === v ? { ...s, props: { ...s.props, opacity: 0.6 } } : s,
				),
			})),
		} as VideoDocument;
	});
	const project = daemon.projects.get(p.id);
	const gid = (await screen(at(p.id, "/gesture/begin"), { label: "drag" })).body
		.gesture_id as string;
	const sound = project.doc.assets.find((a) => a.kind === "audio");
	if (!sound) throw new Error("the synthetic draft has no sound");
	const { capcut: _capcut, ...plain } = sound;
	project.writeBack(PLACEHOLDER, { ...plain, id: PLACEHOLDER });
	return { p, v, gid };
}

/** The edits of the screen's controls as their builders send them (the cases of the #1534 probe). */
function screenCases(doc: VideoDocument): [string, Cmd[]][] {
	const v = segOf(doc, "video");
	const a = segOf(doc, "audio");
	const t = segOf(doc, "text");
	const visual = trackOf(doc, "visual");
	const main = doc.tracks.find((x) => x.main)?.id as string;
	const second = doc.tracks.filter((x) => x.type === "visual")[1]?.id;
	return [
		[
			"track muted",
			[C("track.set", { track_id: trackOf(doc, "audio"), muted: true })],
		],
		["track hidden", [C("track.set", { track_id: visual, hidden: true })]],
		["track locked", [C("track.set", { track_id: visual, locked: true })]],
		["main track off", [C("track.set_main", { track_id: null })]],
		["magnet off", [C("track.set_main", { track_id: main, magnet: false })]],
		[
			"layer up",
			[
				C("track.set_layer", { track_id: visual, layer: 1 }),
				C("track.set_layer", { track_id: second, layer: 0 }),
			],
		],
		[
			"segment off",
			[C("segment.set_disabled", { segment_id: v, disabled: true })],
		],
		[
			"mirror",
			[C("segment.set_transform", { segment_id: v, props: { flip_x: true } })],
		],
		[
			"opacity",
			[C("segment.set_transform", { segment_id: v, props: { opacity: 0.5 } })],
		],
		[
			"motion blur",
			[
				C("segment.set_motion_blur", {
					segment_id: v,
					props: { motion_blur: 0.5 },
				}),
			],
		],
		[
			"motion blur 0.9",
			[
				C("segment.set_motion_blur", {
					segment_id: v,
					props: { motion_blur: 0.9 },
				}),
			],
		],
		[
			"chroma",
			[
				C("segment.set_chroma_key", {
					segment_id: v,
					props: { chroma_color: "#00FF00" },
				}),
			],
		],
		[
			"mask",
			[C("segment.set_mask", { segment_id: v, props: { mask: "circle" } })],
		],
		[
			"backdrop",
			[
				C("segment.set_backdrop", {
					segment_id: v,
					props: { backdrop: "blur", backdrop_blur: 0.5 },
				}),
			],
		],
		[
			"blend",
			[C("segment.set_blend", { segment_id: v, props: { blend: "screen" } })],
		],
		[
			"brightness",
			[C("segment.set_adjust", { segment_id: v, props: { brightness: 0.3 } })],
		],
		[
			"exposure",
			[C("segment.set_adjust", { segment_id: v, props: { exposure: 0.3 } })],
		],
		[
			"exposure -0.8",
			[C("segment.set_adjust", { segment_id: v, props: { exposure: -0.8 } })],
		],
		[
			"vignette",
			[C("segment.set_adjust", { segment_id: v, props: { vignette: 0.3 } })],
		],
		[
			"grain",
			[C("segment.set_adjust", { segment_id: v, props: { grain: 0.3 } })],
		],
		["speed", [C("segment.set_speed", { segment_id: v, speed: 2 })]],
		[
			"speed curve",
			[
				C("segment.set_speed_curve", {
					segment_id: v,
					points: [
						{ x: 0, speed: 1 },
						{ x: 1, speed: 2 },
					],
				}),
			],
		],
		[
			"animation in",
			[C("segment.animate", { segment_id: v, slot: "in", preset: "fade" })],
		],
		[
			"repeat grid",
			[
				C("segment.set_repeat", {
					segment_id: t,
					props: { repeat_mode: "grid" },
				}),
			],
		],
		["pan", [C("segment.set_audio", { segment_id: a, props: { pan: -0.5 } })]],
		[
			"volume",
			[C("segment.set_audio", { segment_id: a, props: { volume: 1.995262 } })],
		],
		[
			"fade in",
			[
				C("segment.set_audio", {
					segment_id: a,
					props: { fade_in_us: 500_000 },
				}),
			],
		],
		[
			"volume keyframe",
			[
				C("keyframe.set", {
					segment_id: a,
					prop: "volume",
					at_us: 0,
					value: 0.5,
				}),
			],
		],
		[
			"opacity keyframe",
			[
				C("keyframe.set", {
					segment_id: v,
					prop: "opacity",
					at_us: 0,
					value: 0.5,
				}),
			],
		],
		[
			"unknown 조각",
			[
				C("segment.set_transform", {
					segment_id: "seg_none",
					props: { opacity: 0.5 },
				}),
			],
		],
	];
}

/** What the real apply answered, in the verdict's terms. */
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

/** The verdict without what the real apply cannot show (`fields`). */
function comparable(v: {
	refused?: { fields?: unknown };
	warnings: string[];
}): object {
	if (v.refused === undefined) return v;
	const { fields: _fields, ...refused } = v.refused;
	return { ...v, refused };
}

/**
 * Judges every case in one request (as the screen asks), then, per case, judges it alone and applies it for real on
 * that same state, undone again when written. `judged` is the one request; each pair holds the verdict asked just
 * before the real apply and that apply's answer. A written last case is not undone (its undo may be refused).
 */
async function judgedAndApplied(
	id: string,
	cases: [string, Cmd[]][],
): Promise<{
	judged: Answer;
	pairs: { key: string; verdict: object; real: object }[];
}> {
	const judged = await screen(at(id, "/draft/judge"), {
		cases: Object.fromEntries(cases),
	});
	expect(judged.status).toBe(200);
	const pairs = [];
	for (const [i, [key, commands]] of cases.entries()) {
		const alone = await screen(at(id, "/draft/judge"), {
			cases: { [key]: commands },
		});
		expect(alone.status).toBe(200);
		const r = await screen(at(id, "/apply"), { commands, label: key });
		// an invariant the pairs cannot see (both sides call the same code): nothing the codec just wrote is named as
		// outside the draft (the codec writes nothing while one is there)
		if (r.status === 200 && r.body.draft?.written === true)
			expect(segmentsOutsideDraft(daemon.projects.get(id).doc)).toEqual([]);
		pairs.push({
			key,
			verdict: comparable(alone.body.verdicts[key]),
			real: asVerdict(r),
		});
		if (r.status === 200 && r.body.entry !== null && i < cases.length - 1)
			expect((await screen(at(id, "/undo"), {})).status).toBe(200);
	}
	return { judged, pairs };
}

beforeAll(() => {
	root = realpathSync(mkdtempSync(join("/tmp", "fc-draft-judge.")));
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
	daemon = new Daemon({
		dataDir: join(root, "data"),
		socket: join(root, "d.sock"),
		gitSha: "test",
		draftHolders: async (draft) => {
			lookups.set(draft, (lookups.get(draft) ?? 0) + 1);
			return [];
		},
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

describe("draft/judge answers what the real apply answers (#1534)", () => {
	test(
		"every edit of the screen's controls: refused, rejected or written alike, and the summary says draft_project",
		async () => {
			const p = await draftProject();
			expect((await screen(at(p.id))).body.project.draft_project).toBe(true);
			const { judged, pairs } = await judgedAndApplied(
				p.id,
				screenCases(p.doc),
			);
			for (const pair of pairs)
				expect({ key: pair.key, ...pair.verdict }).toEqual({
					key: pair.key,
					...pair.real,
				});
			// undo puts this draft back byte for byte, so the one request judged every case on the same state
			for (const pair of pairs)
				expect({
					key: pair.key,
					...comparable(judged.body.verdicts[pair.key]),
				}).toEqual({ key: pair.key, ...pair.verdict });
			// the table holds every kind of answer, so the comparison covers each
			const kinds = new Set(
				(
					Object.values(judged.body.verdicts) as {
						refused?: object;
						error?: object;
					}[]
				).map((v) => (v.refused ? "refused" : v.error ? "error" : "written")),
			);
			expect([...kinds].sort()).toEqual(["error", "refused", "written"]);
		},
		SLOW,
	);

	test(
		"a refusal of the judgement names its settings by node in fields; the CLI's message stays",
		async () => {
			const p = await draftProject();
			const v = segOf(p.doc, "video");
			const a = segOf(p.doc, "audio");
			const visual = trackOf(p.doc, "visual");
			const r = await screen(at(p.id, "/draft/judge"), {
				cases: {
					blur: [
						C("segment.set_motion_blur", {
							segment_id: v,
							props: { motion_blur: 0.5 },
						}),
					],
					hidden: [C("track.set", { track_id: visual, hidden: true })],
					keyframe: [
						C("keyframe.set", {
							segment_id: a,
							prop: "volume",
							at_us: 0,
							value: 0.5,
						}),
					],
				},
			});
			expect(r.body.verdicts.blur.refused).toMatchObject({
				code: "draft_unsupported",
				fields: [{ owner: "segment", id: v, field: "motion_blur" }],
			});
			expect(r.body.verdicts.blur.refused.message).toContain(
				"Fishcut-only values CapCut ignores",
			);
			expect(r.body.verdicts.hidden.refused.fields).toEqual([
				{ owner: "track", id: visual, field: "hidden" },
			]);
			expect(r.body.verdicts.keyframe.refused.fields).toEqual([
				{ owner: "segment", id: a, field: "volume", keyframes: true },
			]);
		},
		SLOW,
	);

	test(
		"one of several volume keyframes kept only in fishcut.json: deleting it is refused with the way out, deleting all is written",
		async () => {
			const p = await draftProject();
			const audio = segOf(p.doc, "audio");
			// the keyframes reach the draft's fishcut.json with an edit that changes CapCut's own files too
			const keyed = await screen(at(p.id, "/apply"), {
				commands: [
					C("keyframe.set", {
						segment_id: audio,
						prop: "volume",
						at_us: 0,
						value: 0.5,
					}),
					C("keyframe.set", {
						segment_id: audio,
						prop: "volume",
						at_us: 500_000,
						value: 0.8,
					}),
					C("segment.set_transform", {
						segment_id: segOf(p.doc, "video"),
						props: { opacity: 0.5 },
					}),
				],
			});
			expect(keyed.status).toBe(200);
			const del = (at_us: number) =>
				C("keyframe.remove", { segment_id: audio, prop: "volume", at_us });
			const { pairs } = await judgedAndApplied(p.id, [
				["one", [del(0)]],
				["all", [del(0), del(500_000)]],
			]);
			for (const pair of pairs) expect(pair.verdict).toEqual(pair.real);
			const [one, all] = pairs;
			expect(JSON.stringify(one?.verdict)).toContain(
				"delete all volume keyframes of that 조각 instead (a removal is always written)",
			);
			expect(all?.real).toEqual({ warnings: [] });
		},
		SLOW,
	);

	test(
		"while a job's result waits to be written, the judge looks at the edit's own change, as the write that carries it",
		async () => {
			const cases = (v: string): [string, Cmd[]][] => [
				[
					"blur",
					[
						C("segment.set_motion_blur", {
							segment_id: v,
							props: { motion_blur: 0.5 },
						}),
					],
				],
				[
					"opacity",
					[
						C("segment.set_transform", {
							segment_id: v,
							props: { opacity: 0.3 },
						}),
					],
				],
			];
			for (const [key] of cases("")) {
				const { p, v, gid } = await pendingResult();
				const commands = cases(v).find(([k]) => k === key)?.[1] as Cmd[];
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
				// judged against the draft on disk instead, the lagging opacity would make the blur a CapCut change
				if (key === "blur")
					expect(judged.body.verdicts.blur.refused?.code).toBe(
						"draft_unsupported",
					);
				else expect(real.status).toBe(200);
			}
		},
		SLOW,
	);

	test(
		"right after a keyframed 조각 is split, verdicts and real applies agree on both halves",
		async () => {
			const p = await draftProject();
			const v = segOf(p.doc, "video");
			const keyed = await screen(at(p.id, "/apply"), {
				commands: [
					C("keyframe.set", {
						segment_id: v,
						prop: "opacity",
						at_us: 0,
						value: 0.2,
					}),
					C("keyframe.set", {
						segment_id: v,
						prop: "opacity",
						at_us: 1_000_000,
						value: 0.9,
					}),
				],
			});
			expect(keyed.status).toBe(200);
			const seg = segs((await screen(at(p.id))).body.doc).find(
				(s) => s.id === v,
			);
			const split = await screen(at(p.id, "/apply"), {
				commands: [
					C("segment.split", {
						segment_id: v,
						at_us: (seg?.at_us ?? 0) + 500_000,
						new_id: "seg_half",
					}),
				],
			});
			expect(split.status).toBe(200);
			const halves = [v, "seg_half"];
			const { pairs } = await judgedAndApplied(
				p.id,
				halves.flatMap((h): [string, Cmd[]][] => [
					[
						`${h} opacity`,
						[
							C("segment.set_transform", {
								segment_id: h,
								props: { opacity: 0.4 },
							}),
						],
					],
					[
						`${h} blur`,
						[
							C("segment.set_motion_blur", {
								segment_id: h,
								props: { motion_blur: 0.5 },
							}),
						],
					],
					[
						`${h} keyframe`,
						[
							C("keyframe.set", {
								segment_id: h,
								prop: "opacity",
								at_us: 100_000,
								value: 0.7,
							}),
						],
					],
				]),
			);
			for (const pair of pairs)
				expect({ key: pair.key, ...pair.verdict }).toEqual({
					key: pair.key,
					...pair.real,
				});
		},
		SLOW,
	);
});

describe("a 조각 outside the draft (#1561)", () => {
	/** A project an older build left: a pool asset and a 조각 on it without CapCut fields. */
	const leftover = (count = 1) =>
		draftProject((d, dir) => {
			mkdirSync(join(dir, "media", "imported"), { recursive: true });
			writeFileSync(join(dir, "media", "imported", "fake-new.png"), "png");
			return edited(d, [
				C("asset.add", {
					id: "asset_pool",
					kind: "image",
					name: "fake-new.png",
					source: {
						root: "project",
						path: "media/imported/fake-new.png",
						sha256: "ab".repeat(32),
					},
					props: { width: 64, height: 36, has_alpha: false },
				}),
				...Array.from({ length: count }, (_, i) =>
					C("segment.insert", {
						id: i === 0 ? "seg_left" : `seg_left_${i + 1}`,
						asset_id: "asset_pool",
						to: "new_overlay",
						new_track_id: i === 0 ? "trk_left" : `trk_left_${i + 1}`,
						at_us: i * 2_000_000,
						duration_us: i === 0 ? 1_000_000 : 500_000,
					}),
				),
			]);
		});
	const place = C("segment.insert", {
		id: "seg_placed",
		asset_id: "asset_pool",
		to: "new_overlay",
		new_track_id: "trk_placed",
		at_us: 0,
		duration_us: 1_000_000,
	});

	test(
		"any edit and placing its asset get one answer with the 조각's id; deleting it is written; the judge agrees",
		async () => {
			const p = await leftover();
			const v = segOf(p.doc, "video");
			const { pairs } = await judgedAndApplied(p.id, [
				["place", [place]],
				[
					"opacity",
					[
						C("segment.set_transform", {
							segment_id: v,
							props: { opacity: 0.5 },
						}),
					],
				],
				["delete", [C("segment.delete", { segment_id: "seg_left" })]],
			]);
			for (const pair of pairs)
				expect({ key: pair.key, ...pair.verdict }).toEqual({
					key: pair.key,
					...pair.real,
				});
			const [placed, opacity, deleted] = pairs.map((x) => x.real) as {
				refused?: { code: string; message: string; details: unknown };
				warnings?: string[];
			}[];
			for (const r of [placed, opacity]) {
				expect(r?.refused).toMatchObject({
					code: "draft_unsupported",
					details: {
						segments: ["seg_left"],
						reimport: `/api/projects/${p.id}/draft/reimport`,
					},
				});
				expect(r?.refused?.message).toContain(
					"a 조각 of this project is not in CapCut's draft: seg_left (track",
				);
				expect(r?.refused?.message).toContain("0s-1s");
			}
			expect(deleted).toEqual({ warnings: expect.any(Array) });
		},
		SLOW,
	);

	test(
		"the 조각's answer for its asset only when the swap's own delete fails (a batch that takes the 조각 away is written)",
		async () => {
			const one = async (commands: Cmd[]) => {
				const p = await leftover();
				const { pairs } = await judgedAndApplied(p.id, [["case", commands]]);
				const [pair] = pairs;
				expect(pair?.verdict).toEqual(pair?.real as object);
				return pair?.real as {
					refused?: { code: string; message: string; details?: unknown };
					error?: { code: string; message: string };
					warnings?: string[];
				};
			};
			const del = C("segment.delete", { segment_id: "seg_left" });
			const dropAsset = C("asset.delete", { asset_id: "asset_pool" });
			// (a) the 조각 and its asset in one batch: written
			expect(await one([del, dropAsset])).toEqual({
				warnings: expect.any(Array),
			});
			// (c) the asset alone while the 조각 uses it: the commands refuse it (the 422 of any project)
			const alone = await one([dropAsset]);
			expect(alone.refused).toBeUndefined();
			expect(alone.error?.code).toBe("batch_rejected");
			// (d) the 조각 deleted, then its asset placed again: the swap's delete finds no user, written
			expect(await one([del, place])).toEqual({ warnings: expect.any(Array) });
			// a batch whose swap would go through but whose later command the document rejects: that rejection (422),
			// not the 조각's message
			const later = await one([
				del,
				place,
				C("segment.delete", { segment_id: "seg_not_there" }),
			]);
			expect(later.refused).toBeUndefined();
			expect(later.error?.code).toBe("batch_rejected");
		},
		SLOW,
	);

	/**
	 * A fresh draft project where the screen placed what it places today, each written: a text and an image made on
	 * the screen, then an image from the bin (an asset in the pool first, placed by id: the draft batch swaps it).
	 */
	const placedToday = async (duration = 1_000_000) => {
		const p = await draftProject();
		mkdirSync(join(p.dir, "media", "imported"), { recursive: true });
		for (const f of ["fake-placed.png", "fake-bin.png"])
			writeFileSync(join(p.dir, "media", "imported", f), "png");
		const image = (id: string, name: string, sha: string) => ({
			id,
			kind: "image",
			name,
			source: { root: "project", path: `media/imported/${name}`, sha256: sha },
			props: { width: 64, height: 36, has_alpha: false },
		});
		const steps: Cmd[][] = [
			[
				C("segment.insert", {
					id: "seg_new_text",
					to: "new_overlay",
					new_track_id: "trk_new_text",
					asset: {
						id: "asset_new_text",
						kind: "text",
						name: "글자",
						props: { text: "새 글자" },
					},
					at_us: 0,
					duration_us: duration,
					props: {},
				}),
				C("segment.insert", {
					id: "seg_new_image",
					to: "new_overlay",
					new_track_id: "trk_new_image",
					asset: image("asset_new_image", "fake-placed.png", "cd".repeat(32)),
					at_us: 0,
					duration_us: duration,
				}),
			],
			[C("asset.add", image("asset_bin", "fake-bin.png", "ef".repeat(32)))],
			[
				C("segment.insert", {
					id: "seg_from_bin",
					asset_id: "asset_bin",
					to: "new_overlay",
					new_track_id: "trk_from_bin",
					at_us: 0,
					duration_us: duration,
				}),
			],
		];
		for (const commands of steps) {
			const r = await screen(at(p.id, "/apply"), { commands });
			expect(r.status).toBe(200);
			expect(r.body.draft?.written).toBe(true);
			// nothing the codec just wrote is named as outside the draft
			expect(segmentsOutsideDraft(daemon.projects.get(p.id).doc)).toEqual([]);
		}
		return p;
	};

	// #1534 (2d3365564, c70b929cb, 01133a532): the verdict should identify precisely the legacy clips
	// and allow a single batch to remove every reference before removing the asset.
	test(
		"judgment and apply agree for generated counts of legacy clips sharing one asset",
		async () => {
			for (let count = 1; count <= 4; count++) {
				const p = await leftover(count);
				const ids = Array.from({ length: count }, (_, i) =>
					i === 0 ? "seg_left" : `seg_left_${i + 1}`,
				);
				const cases = ids.map((id) => C("segment.delete", { segment_id: id }));
				const change = C("segment.set_transform", {
					segment_id: segOf(p.doc, "video"),
					props: { opacity: 0.8 },
				});
				const before = snapshot(p.draft);
				const judged = await screen(at(p.id, "/draft/judge"), {
					cases: {
						change: [change],
						remove: [...cases, C("asset.delete", { asset_id: "asset_pool" })],
					},
				});
				expect(judged.status).toBe(200);
				expect(judged.body.verdicts.change.refused.details.segments).toEqual(
					ids,
				);
				expect(judged.body.verdicts.remove.refused).toBeUndefined();
				expect(snapshot(p.draft)).toBe(before);
				const refused = await screen(at(p.id, "/apply"), {
					commands: [change],
				});
				expect(refused.body.error.details.segments).toEqual(ids);
				expect(snapshot(p.draft)).toBe(before);
				// #1482 (a082a6674): a failed rewrite at drag commit cannot leak a preview-only segment.
				const begin = await screen(at(p.id, "/gesture/begin"), {
					label: "synthetic placement",
				});
				const gesture_id = begin.body.gesture_id;
				const update = await screen(at(p.id, "/gesture/update"), {
					gesture_id,
					commands: [place],
				});
				expect(update.body.accepted).toBe(true);
				const rollback = await screen(at(p.id, "/gesture/commit"), {
					gesture_id,
				});
				expect(rollback.status).toBe(409);
				expect(rollback.body.error.details.segments).toEqual(ids);
				expect(snapshot(p.draft)).toBe(before);
				expect(daemon.projects.get(p.id).doc).toEqual(p.doc);
				const written = await screen(at(p.id, "/apply"), {
					commands: [...cases, C("asset.delete", { asset_id: "asset_pool" })],
				});
				expect(written.status).toBe(200);
				const current = daemon.projects.get(p.id).doc;
				expect(current.assets.some((a) => a.id === "asset_pool")).toBe(false);
				expect(segmentsOutsideDraft(current)).toEqual([]);
			}
		},
		SLOW,
	);

	// #1534 (2d3365564): freshly inserted text, inline media and pool assets stay writable at varied lengths.
	test(
		"every generated screen insert remains inside the draft and later edits keep writing",
		async () => {
			for (const duration of [333_333, 777_777, 2_000_000]) {
				const p = await placedToday(duration);
				const before = daemon.projects.get(p.id).doc;
				expect(segmentsOutsideDraft(before)).toEqual([]);
				const edit = await screen(at(p.id, "/apply"), {
					commands: [
						C("segment.set_transform", {
							segment_id: "seg_new_image",
							props: { opacity: 0.3 },
						}),
					],
				});
				expect(edit.status).toBe(200);
				expect(edit.body.draft.written).toBe(true);
				expect(segmentsOutsideDraft(daemon.projects.get(p.id).doc)).toEqual([]);
			}
		},
		SLOW,
	);

	test(
		"what the screen places today is no 조각 outside the draft: later refusals answer as on main",
		async () => {
			const p = await placedToday();
			const doc = daemon.projects.get(p.id).doc;
			const audio = trackOf(doc, "audio");
			const { pairs } = await judgedAndApplied(p.id, [
				[
					"max_width",
					[
						C("text.set_style", {
							segment_id: "seg_new_text",
							props: { max_width: 0.5 },
						}),
					],
				],
				[
					"font_file",
					[
						C("text.set_style", {
							segment_id: "seg_new_text",
							props: { font_file: null },
						}),
					],
				],
				["muted", [C("track.set", { track_id: audio, muted: true })]],
			]);
			for (const pair of pairs)
				expect({ key: pair.key, ...pair.verdict }).toEqual({
					key: pair.key,
					...pair.real,
				});
			// the answers origin/main (21192cd80) gives in the same state, taken by running its daemon on a temp data dir
			const main = [
				"CapCut's draft cannot take this edit yet: asset_new_text: the text prop max_width cannot be written to CapCut's fields",
				"CapCut's draft cannot take this edit yet: asset_new_text: font_file can change to another font file (an absolute path), not be removed",
				`the edit would change only fishcut.json (Fishcut-only values CapCut ignores: track ${audio} muted), not CapCut's own files. Nothing was written`,
			];
			for (const [i, pair] of pairs.entries()) {
				const real = pair.real as {
					refused?: { code: string; message: string; details?: unknown };
				};
				expect(real.refused?.code).toBe("draft_unsupported");
				expect(real.refused?.message).toBe(main[i] as string);
				expect(real.refused?.details).toBeUndefined();
			}
		},
		SLOW,
	);

	test(
		"two of them: deleting one is refused naming both, deleting both is written",
		async () => {
			const p = await leftover(2);
			const del = (id: string) => C("segment.delete", { segment_id: id });
			const { pairs } = await judgedAndApplied(p.id, [
				["one", [del("seg_left")]],
				["both", [del("seg_left"), del("seg_left_2")]],
			]);
			for (const pair of pairs)
				expect({ key: pair.key, ...pair.verdict }).toEqual({
					key: pair.key,
					...pair.real,
				});
			const [one, both] = pairs.map((x) => x.real) as {
				refused?: { message: string; details: unknown };
				warnings?: string[];
			}[];
			expect(one?.refused?.details).toEqual({
				segments: ["seg_left", "seg_left_2"],
				reimport: `/api/projects/${p.id}/draft/reimport`,
			});
			expect(one?.refused?.message).toContain(
				"2 조각 of this project are not in CapCut's draft: seg_left (track",
			);
			expect(both?.refused).toBeUndefined();
		},
		SLOW,
	);

	test(
		"the codec refuses exactly the 조각 segmentsOutsideDraft names (the two tests of one rule stay together)",
		async () => {
			// across kinds and the order of the codec's two checks, on top of what the screen placed today (a text, an
			// image made on the screen, an image from the bin: the codec writes them): an image without CapCut fields on
			// a pool asset, a text without them (the codec gives it CapCut's default text), a placeholder (a kind the
			// codec does not write: its own cause)
			const p = await placedToday();
			writeFileSync(join(p.dir, "media", "imported", "fake-new.png"), "png");
			const doc = edited(daemon.projects.get(p.id).doc, [
				C("asset.add", {
					id: "asset_pool",
					kind: "image",
					name: "fake-new.png",
					source: {
						root: "project",
						path: "media/imported/fake-new.png",
						sha256: "ab".repeat(32),
					},
					props: { width: 64, height: 36, has_alpha: false },
				}),
				C("segment.insert", {
					id: "seg_left",
					asset_id: "asset_pool",
					to: "new_overlay",
					new_track_id: "trk_left",
					at_us: 0,
					duration_us: 1_000_000,
				}),
				C("segment.insert", {
					id: "seg_left_text",
					to: "new_overlay",
					new_track_id: "trk_left_text",
					asset: {
						id: "asset_left_text",
						kind: "text",
						name: "글자",
						props: { text: "남은 글자" },
					},
					at_us: 0,
					duration_us: 1_000_000,
					props: {},
				}),
				C("segment.insert", {
					id: "seg_left_placeholder",
					to: "new_overlay",
					new_track_id: "trk_left_placeholder",
					asset: {
						id: "asset_left_placeholder",
						kind: "placeholder",
						provenance: {
							provider: "fake-job",
							recipe_hash: "f".repeat(64),
							job_id: "job_left",
						},
						props: { for_kind: "image", label: "fake job" },
					},
					at_us: 0,
					duration_us: 1_000_000,
				}),
			]);
			const named = segmentsOutsideDraft(doc).map((s) => s.id);
			expect(named).toEqual(["seg_left"]);
			// the codec itself, not planDraftWrite (which may change the document it hands the codec)
			let causes: readonly string[] = [];
			try {
				draftOfDocument(doc, readDraftFolder(p.draft));
			} catch (e) {
				if (!(e instanceof DraftWriteUnsupported)) throw e;
				causes = e.causes;
			}
			// the codec's wording the daemon matches (CODEC_NO_FIELDS): a change of it fails here
			expect(
				causes
					.filter((c) => c.includes(CODEC_NO_FIELDS))
					.map((c) => c.split(":")[0]),
			).toEqual(named);
			expect(causes).toContainEqual(
				expect.stringContaining("seg_left_placeholder: kind placeholder"),
			);
		},
		SLOW,
	);

	test(
		"undoing that delete brings back a 조각 the committed document does not hold: the codec's own message",
		async () => {
			const p = await leftover();
			expect(
				(
					await screen(at(p.id, "/apply"), {
						commands: [C("segment.delete", { segment_id: "seg_left" })],
					})
				).status,
			).toBe(200);
			const undo = await screen(at(p.id, "/undo"), {});
			expect(undo.status).toBe(409);
			expect(undo.body.error.code).toBe("draft_unsupported");
			expect(undo.body.error.message).toContain(
				"seg_left: a 조각 without CapCut fields",
			);
			expect(undo.body.error.details).toBeUndefined();
		},
		SLOW,
	);
});

describe("draft/judge writes nothing and answers states of the whole request", () => {
	test(
		"the draft and the project folder stay byte for byte, no event, no lsof, no lock",
		async () => {
			const p = await draftProject();
			const events: ProjectEvent[] = [];
			daemon.projects.get(p.id).subscribe((e) => events.push(e));
			const asked = lookups.get(p.draft) ?? 0;
			const draft = snapshot(p.draft);
			const project = snapshot(p.dir);
			const r = await screen(at(p.id, "/draft/judge"), {
				cases: Object.fromEntries(screenCases(p.doc)),
			});
			expect(r.status).toBe(200);
			expect(r.body.revision).toBe(0);
			expect(snapshot(p.draft)).toBe(draft);
			expect(snapshot(p.dir)).toBe(project);
			expect(existsSync(join(p.dir, "edit.lock"))).toBe(false);
			expect(events).toEqual([]);
			expect(lookups.get(p.draft) ?? 0).toBe(asked);
		},
		SLOW,
	);

	test(
		"not a draft project, a changed draft, a bad case, too many cases",
		async () => {
			const plain = await local("/api/projects/open", {
				path: join(root, "projects", "plain"),
				create: true,
			});
			const plainId = plain.body.project.id as string;
			expect(plain.body.project.draft_project).toBe(false);
			const none = await screen(at(plainId, "/draft/judge"), { cases: {} });
			expect(none.status).toBe(409);
			expect(none.body.error.code).toBe("not_a_draft_project");

			const p = await draftProject();
			const bad = await screen(at(p.id, "/draft/judge"), {
				cases: { a: [], b: { type: "track.set" } },
			});
			expect(bad.status).toBe(400);
			const many = await screen(at(p.id, "/draft/judge"), {
				cases: Object.fromEntries(
					Array.from({ length: 65 }, (_, i) => [`c${i}`, []]),
				),
			});
			expect(many.status).toBe(400);
			const max = await screen(at(p.id, "/draft/judge"), {
				cases: Object.fromEntries(
					Array.from({ length: 64 }, (_, i) => [`c${i}`, []]),
				),
			});
			expect(max.status).toBe(200);
			expect(Object.keys(max.body.verdicts)).toHaveLength(64);
			// a key is a key, "__proto__" too (JSON.parse makes it an own key; an object literal would not)
			const proto = await screen(
				at(p.id, "/draft/judge"),
				JSON.parse('{"cases": {"__proto__": [], "b": []}}'),
			);
			expect(proto.status).toBe(200);
			expect(Object.keys(proto.body.verdicts).toSorted()).toEqual([
				"__proto__",
				"b",
			]);

			// CapCut saved the draft (both timeline files change): one answer for the request, with the way out
			const main = JSON.parse(
				readFileSync(join(p.draft, "Timelines/project.json"), "utf8"),
			).main_timeline_id as string;
			for (const info of [
				join(p.draft, "draft_info.json"),
				join(p.draft, "Timelines", main, "draft_info.json"),
			]) {
				const json = JSON.parse(readFileSync(info, "utf8"));
				writeFileSync(info, JSON.stringify({ ...json, fake_saved: 1 }));
			}
			const changed = await screen(at(p.id, "/draft/judge"), {
				cases: { a: [] },
			});
			expect(changed.status).toBe(409);
			expect(changed.body.error.code).toBe("draft_changed");
			expect(changed.body.error.details).toEqual({
				reimport: `/api/projects/${p.id}/draft/reimport`,
			});
		},
		SLOW,
	);

	test(
		"an edit committed while the cases are judged ends the request with revision_changed",
		async () => {
			const p = await draftProject();
			const project = daemon.projects.get(p.id);
			const v = segOf(p.doc, "video");
			const opacity = (x: number) => [
				C("segment.set_transform", { segment_id: v, props: { opacity: x } }),
			];
			// the call returns at its first turn; the commit comes before any case is judged
			const judging = project.judgeDraft(
				[
					["a", opacity(0.4)],
					["b", opacity(0.5)],
				] as never,
				"human",
			);
			project.apply({
				commands: opacity(0.3) as never,
				actor: "human",
				label: "edit",
			});
			expect(project.revision).toBe(1);
			const error = await judging.then(
				() => undefined,
				(e) => e,
			);
			expect(error?.body).toMatchObject({ code: "revision_changed" });
		},
		SLOW,
	);
	// #1534 (01133a532): a committed draft write invalidates the batch even without a revision change.
	for (const count of [1, 3, 7])
		test(
			`writing a deferred job result invalidates a pending judgment of ${count} cases`,
			async () => {
				const { p, v, gid } = await pendingResult();
				const project = daemon.projects.get(p.id);
				const before = readFileSync(join(p.draft, "draft_info.json"), "utf8");
				const cases = Array.from({ length: count }, (_, i) => [
					`opacity-${i}`,
					[
						C("segment.set_transform", {
							segment_id: v,
							props: { opacity: (i + 1) / 10 },
						}),
					],
				]);
				const judging = project.judgeDraft(cases as never, "human");
				const revision = project.revision;
				// the cancel writes the waiting result into the draft, with no commit
				project.cancelGesture(gid);
				expect(project.revision).toBe(revision);
				expect(readFileSync(join(p.draft, "draft_info.json"), "utf8")).not.toBe(
					before,
				);
				const error = await judging.then(
					() => undefined,
					(e) => e,
				);
				expect(error?.body).toMatchObject({ code: "revision_changed" });
			},
			SLOW,
		);
});
