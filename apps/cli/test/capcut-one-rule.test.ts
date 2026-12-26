// One builder for new 조각 (#1482): the same file and the same text put into a draft by `./fishcut capcut` and by the
// screen's request bodies (apps/web features/edit/lib/commands.ts: the import, then `insertFiles` and `addText`) give
// the same draft apart from fresh ids. All values plainly fake; the clip is a small one made by the pinned ffmpeg.
import "./capcut-edit-env.ts";
import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readDraftFolder } from "@fishcut/core/capcut/draft-folder";
import { addedEntries } from "@fishcut/core/capcut/draft-sample";
import { READABLE_ROOTS_ENV } from "@fishcut/core/capcut/readable-media";
import { syntheticDrafts } from "@fishcut/core/capcut/synthetic-drafts";
import { FFMPEG, ffmpegMissing } from "@fishcut/core/ffmpeg";
import { DraftHistory } from "../src/capcut-edit/history.ts";
import { run } from "../src/cli.ts";

const maybe = ffmpegMissing() === undefined ? test : test.skip;
/** lsof and ffmpeg on a busy machine. */
const SLOW = 60_000;

const temp = realpathSync(mkdtempSync(join(tmpdir(), "capcut-one-rule-")));
afterAll(() => rmSync(temp, { recursive: true, force: true }));
const mediaDir = join(temp, "media-src");
mkdirSync(mediaDir);
for (const f of ["fake-clip-1.mp4", "fake-clip-2.mp4", "fake-music.mp3"])
	writeFileSync(join(mediaDir, f), `fake bytes of ${f}`);
const src = join(temp, "src");
for (const [rel, text] of Object.entries(syntheticDrafts())) {
	const file = join(src, rel);
	mkdirSync(join(file, ".."), { recursive: true });
	writeFileSync(file, text.replaceAll("/synthetic-media", mediaDir), "utf8");
}

/** A 1 s clip made by the pinned ffmpeg under `dir`. */
function clipIn(dir: string): string {
	mkdirSync(dir, { recursive: true });
	const clip = join(dir, "fake-new.mp4");
	const r = spawnSync(FFMPEG, [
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
	if (r.status !== 0) throw new Error(String(r.stderr));
	return clip;
}

let n = 0;
function draftCopy(label: string): string {
	const draft = join(temp, `fishcut-test-${label}-${n++}`);
	cpSync(join(src, "synthetic-basic"), draft, { recursive: true });
	return draft;
}

async function cli(args: string[]) {
	const out: string[] = [];
	const err: string[] = [];
	const code = await run(["capcut", ...args], {
		out: (t) => out.push(t),
		err: (t) => err.push(t),
		stdin: async () => "",
		cwd: temp,
	});
	return { code, out: out.join("\n"), err: err.join("\n") };
}

async function mainTrack(draft: string): Promise<string> {
	const r = await cli(["show", draft, "--json"]);
	const shown = JSON.parse(r.out) as {
		tracks: { id: string; main: unknown }[];
	};
	return shown.tracks.find((t) => t.main !== null)?.id as string;
}

/** The screen on a draft project: the daemon the CLI uses, its own requests. */
async function screenOn(draft: string) {
	const history = await DraftHistory.open(draft, readDraftFolder(draft), {});
	const at = `/api/projects/${encodeURIComponent(history.projectId)}`;
	const ok = (a: unknown) => {
		const answer = a as { ok: boolean; error?: unknown };
		if (!answer.ok) throw new Error(JSON.stringify(answer.error));
		return answer as unknown as { [k: string]: unknown };
	};
	return {
		history,
		import: async (file: string) =>
			ok(
				await history.client.upload(
					`${at}/import?name=${encodeURIComponent("fake-new.mp4")}`,
					file,
				),
			),
		apply: async (body: unknown) =>
			ok(await history.client.request("POST", `${at}/apply`, body)),
		doc: async () =>
			ok(await history.client.request("GET", at)).doc as {
				tracks: { id: string; main?: unknown }[];
			},
	};
}

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
/** The ids the screen's bodies give (the screen makes its own, `newAssetId`). */
const SCREEN_IDS = /\b(asset|seg|trk)_screen_[a-z]+\b/g;

/**
 * The draft's CapCut JSON and fishcut.json with every id replaced in order of first appearance, and without time
 * stamps: what is left is the shape the builder gave. Ids are the UUIDs, the screen's own ids, an entry's
 * `unique_id` (a hash of its id) and fishcut.json's `ids` (the CapCut id each of the screen's ids is written as).
 * `file`: a path the draft names, shown as `<the file>`.
 */
function shapeOf(draft: string, file?: string): string {
	const names = new Map<string, string>();
	const name = (raw: string) => {
		const k = raw.toLowerCase();
		if (!names.has(k)) names.set(k, `<id ${names.size}>`);
		return names.get(k) as string;
	};
	const files = ["draft_info.json", "fishcut.json"];
	return files
		.map((f) => {
			let text: string;
			try {
				text = readFileSync(join(draft, f), "utf8");
			} catch {
				return `${f}: none`;
			}
			const walk = (v: unknown): unknown => {
				if (v === file) return "<the file>";
				if (typeof v === "string")
					return v.replace(UUID, name).replace(SCREEN_IDS, name);
				if (Array.isArray(v)) return v.map((x) => walk(x));
				if (v && typeof v === "object")
					return Object.fromEntries(
						Object.entries(v)
							.filter(([k]) => !/(^|_)time$/.test(k) && k !== "ids")
							.map(([k, x]) => [
								k.replace(UUID, name).replace(SCREEN_IDS, name),
								k === "unique_id" && typeof x === "string" ? name(x) : walk(x),
							]),
					);
				return v;
			};
			const shape = walk(JSON.parse(text)) as { [k: string]: unknown };
			// a fishcut.json that held only ids holds nothing else
			const empty = Object.keys(shape).every(
				(k) => k === "schema" || k === "version",
			);
			return empty ? `${f}: none` : `${f}: ${JSON.stringify(shape, null, 1)}`;
		})
		.join("\n");
}

describe("the same new 조각 from the CLI and from the screen (#1482)", () => {
	maybe(
		"a file outside the folders CapCut reads: the same draft apart from fresh ids",
		async () => {
			const prev = process.env[READABLE_ROOTS_ENV];
			process.env[READABLE_ROOTS_ENV] = join(temp, "not-a-folder");
			try {
				const clip = clipIn(join(temp, "outside"));
				const viaCli = draftCopy("cli");
				const r = await cli([
					"asset",
					"add",
					viaCli,
					"--video",
					clip,
					"--at",
					"0s",
					"--duration",
					"1s",
					"--track",
					await mainTrack(viaCli),
				]);
				expect(r.err).toBe("");
				const viaScreen = draftCopy("screen");
				const screen = await screenOn(viaScreen);
				const media = (await screen.import(clip)) as { asset: object };
				await screen.apply({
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
				expect(shapeOf(viaScreen)).toBe(shapeOf(viaCli));
			} finally {
				if (prev === undefined) delete process.env[READABLE_ROOTS_ENV];
				else process.env[READABLE_ROOTS_ENV] = prev;
			}
		},
		SLOW,
	);

	maybe(
		"a file CapCut reads where it lies: the CLI names it there, the screen copies it in; only the path differs",
		async () => {
			const prev = process.env[READABLE_ROOTS_ENV];
			process.env[READABLE_ROOTS_ENV] = join(temp, "readable");
			try {
				const clip = clipIn(join(temp, "readable"));
				const viaCli = draftCopy("cli-readable");
				const r = await cli([
					"asset",
					"add",
					viaCli,
					"--video",
					clip,
					"--at",
					"0s",
					"--duration",
					"1s",
					"--track",
					await mainTrack(viaCli),
				]);
				expect(r.err).toBe("");
				const viaScreen = draftCopy("screen-readable");
				const screen = await screenOn(viaScreen);
				const media = (await screen.import(clip)) as { asset: object };
				await screen.apply({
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
				const pathIn = (draft: string) =>
					addedEntries(
						readFileSync(join(draft, "draft_info.json"), "utf8"),
					).videos.find((v) => String(v.path).includes("fake-new"))?.path as
						| string
						| undefined;
				expect(pathIn(viaCli)).toBe(clip);
				expect(pathIn(viaScreen)).toMatch(
					/_##\/Resources\/fishcut-media\/fake-new-[0-9a-f]{8}\.mp4$/,
				);
				expect(shapeOf(viaScreen, pathIn(viaScreen))).toBe(
					shapeOf(viaCli, clip),
				);
			} finally {
				if (prev === undefined) delete process.env[READABLE_ROOTS_ENV];
				else process.env[READABLE_ROOTS_ENV] = prev;
			}
		},
		SLOW,
	);

	// 61cf23b7b: the two entry points build the same native text seed and placement.
	test.each([
		["기본 글자", 0, 3],
		["Chapter one", 1, 2],
		["복숭아 & plum", 2, 1],
	] as const)(
		"the screen and capcut text add write the same draft for %s",
		async (text, at, duration) => {
			const viaCli = draftCopy("cli-text");
			const r = await cli([
				"text",
				"add",
				viaCli,
				"--text",
				text,
				"--at",
				`${at}s`,
				"--duration",
				`${duration}s`,
			]);
			expect(r.err).toBe("");
			const viaScreen = draftCopy("screen-text");
			const screen = await screenOn(viaScreen);
			await screen.apply({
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
								props: { text },
							},
							at_us: at * 1_000_000,
							duration_us: duration * 1_000_000,
							props: {},
						},
					},
					{
						type: "track.set",
						params: { track_id: "trk_screen_text", name: "글자" },
					},
				],
			});
			// the screen names the track it makes (its second command, not the builder's); the CLI leaves it unnamed
			expect(shapeOf(viaScreen).replace('"name": "글자"', '"name": ""')).toBe(
				shapeOf(viaCli),
			);
		},
		SLOW,
	);
});

describe("the same verdict from the CLI and from the screen (#1482)", () => {
	test(
		"a setting CapCut cannot read is refused with the daemon's words, with --dry-run too; a leftover turned off is written",
		async () => {
			// the screen: a readable change with a Fishcut-only one, written with its warning
			const viaScreen = draftCopy("screen-verdict");
			const screen = await screenOn(viaScreen);
			const doc = (await screen.doc()) as unknown as {
				tracks: {
					id: string;
					main?: unknown;
					segments: { id: string; kind: string }[];
				}[];
			};
			const main = doc.tracks.find((t) => t.main !== undefined)?.id as string;
			const video = doc.tracks
				.flatMap((t) => t.segments)
				.find((s) => s.kind === "video")?.id as string;
			const refused = await screen.history.client.request(
				"POST",
				`/api/projects/${encodeURIComponent(screen.history.projectId)}/apply`,
				{
					commands: [{ type: "track.set_main", params: { track_id: null } }],
				},
			);
			expect(refused.ok).toBe(false);
			const daemonSays = (refused as { error: { message: string } }).error
				.message;
			expect(daemonSays).toContain("the edit would change only fishcut.json");
			// the CLI on its own copy of the same draft: the same words, written or previewed
			for (const dry of [false, true]) {
				const viaCli = draftCopy("cli-verdict");
				const r = await cli([
					"track",
					"set",
					viaCli,
					"--track",
					main,
					"--no-main",
					...(dry ? ["--dry-run"] : []),
				]);
				expect(r.code).not.toBe(0);
				expect(r.err).toContain("needs_mapping");
				expect(r.err).toContain(daemonSays);
			}
			// a leftover from the screen (a curve beside an opacity); the CLI turning it off is written
			const curve = {
				type: "segment.set_curves",
				params: {
					segment_id: video,
					props: { curve_y: "0,0 0.3,0.4 0.7,0.8 1,1" },
				},
			};
			const partly = (await screen.apply({
				commands: [
					{
						type: "segment.set_transform",
						params: { segment_id: video, props: { opacity: 0.5 } },
					},
					curve,
				],
			})) as { draft: { warnings: string[] } };
			const curvesIn = () => {
				const f = join(viaScreen, "fishcut.json");
				const ns = existsSync(f)
					? (JSON.parse(readFileSync(f, "utf8")) as {
							segments?: { [id: string]: { props?: object } };
						})
					: {};
				return Object.keys(ns.segments?.[video]?.props ?? {}).filter((k) =>
					k.startsWith("curve"),
				);
			};
			// a curve CapCut cannot read yet stays in fishcut.json with a warning (none once the curve is mapped)
			expect(curvesIn().length > 0).toBe(partly.draft.warnings.length > 0);
			const off = await cli([
				"adjust",
				"curves",
				viaScreen,
				"--segment",
				video,
				"--off",
			]);
			expect(off.err).toBe("");
			expect(off.code).toBe(0);
			expect(curvesIn()).toEqual([]);
		},
		SLOW,
	);
});
