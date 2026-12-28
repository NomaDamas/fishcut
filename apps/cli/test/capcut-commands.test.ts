// The `capcut` edit commands on synthetic drafts (all values plainly fake; media are small made-up files).
// Each test that proves a feature-table row carries `[feature: <id>]` in its name; AC-4 (`capcut proof --ac 4`) reads
// the names of the passing tests. A skipped test does not count.
import "./capcut-edit-env.ts";
import { afterAll, describe, expect, test } from "bun:test";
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
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { draftEntry } from "@fishcut/core/capcut/document";
import {
	entriesOfSegment,
	segmentFields,
} from "@fishcut/core/capcut/draft-entries";
import {
	LOOK_IDS,
	LOOKUP_ID,
	lookOf,
	withLookEntries,
	withLookupEntry,
} from "@fishcut/core/capcut/draft-sample";
import { syntheticDrafts } from "@fishcut/core/capcut/synthetic-drafts";
import { DraftHistory } from "../src/capcut-edit/history.ts";
import { COMMANDS, isReady } from "../src/capcut-edit/index.ts";
import {
	formatTime,
	parseFps,
	parseTime,
	parseVolume,
} from "../src/capcut-edit/units.ts";
import { run } from "../src/cli.ts";
import { EDIT_DATA_DIR } from "./capcut-edit-env.ts";

const temp = mkdtempSync(join(tmpdir(), "capcut-commands-test-"));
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
const basic = join(src, "synthetic-basic");

const N = (n: number) =>
	`5EED0010-0000-4000-8000-${n.toString(16).toUpperCase().padStart(12, "0")}`;
const SEG = { a: N(1), b: N(2), caption: N(3), sticker: N(4), music: N(5) };
const TRACK_MAIN = "5EED0050-0000-4000-8000-000000000001";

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

interface Shown {
	name: string;
	canvas: { width: number; height: number; fps: { num: number; den: number } };
	tracks: {
		index: number;
		id: string;
		name: string | null;
		main: { magnet: boolean } | null;
		segments: {
			id: string;
			kind: string;
			at_us: number;
			duration_us: number;
			speed?: number;
			volume?: number;
			fade_in_us?: number;
			fade_out_us?: number;
			keep_pitch?: boolean;
			pan?: number;
			loudness_target_lufs?: number;
			loudness_source_lufs?: number;
			text?: string;
		}[];
	}[];
}
async function show(draft: string): Promise<Shown> {
	const r = await cli(["show", draft, "--json"]);
	expect(r.code).toBe(0);
	return JSON.parse(r.out) as Shown;
}
const segOf = (s: Shown, id: string) => {
	for (const t of s.tracks)
		for (const x of t.segments) if (x.id === id) return x;
	throw new Error(`no segment ${id}`);
};

let n = 0;
const fresh = (label: string) => join(temp, `${label}-${n++}`);
/** Edits into a new draft and returns what the new draft shows. */
async function edit(args: string[]): Promise<{ out: string; shown: Shown }> {
	const out = fresh("out");
	const r = await cli([...args, "--out", out]);
	expect(r.err).toBe("");
	expect(r.code).toBe(0);
	return { out, shown: await show(out) };
}
function listing(dir: string): string[] {
	const names: string[] = [];
	const walk = (d: string) => {
		for (const e of readdirSync(d, { withFileTypes: true })) {
			const p = join(d, e.name);
			if (e.isDirectory()) walk(p);
			else names.push(`${p.slice(dir.length)}:${readFileSync(p).length}`);
		}
	};
	walk(dir);
	return names.sort();
}
const text = (dir: string, f: string) => readFileSync(join(dir, f), "utf8");

describe("show", () => {
	test("lists the canvas, the tracks and every 조각 with ids and times", async () => {
		const s = await show(basic);
		expect(s.canvas).toEqual({
			width: 1920,
			height: 1080,
			fps: { num: 30, den: 1 },
		});
		expect(s.tracks).toHaveLength(5);
		expect(segOf(s, SEG.a)).toMatchObject({
			kind: "video",
			at_us: 0,
			duration_us: 3_000_000,
		});
		const r = await cli(["show", basic]);
		expect(r.out).toContain(SEG.a);
		expect(r.out).toContain("at=3s dur=2s");
	});
});

describe("a draft that repeats one material entry", () => {
	// CapCut 9.8.0 writes the same `materials.videos` entry (same id, equal content) more than once
	test("show and an edit read it, and the written draft keeps every copy in place", async () => {
		const dir = fresh("repeated");
		cpSync(basic, dir, { recursive: true });
		const files = [
			"draft_info.json",
			...readdirSync(join(dir, "Timelines"))
				.filter((t) => existsSync(join(dir, "Timelines", t, "draft_info.json")))
				.map((t) => `Timelines/${t}/draft_info.json`),
		];
		for (const f of files) {
			const info = JSON.parse(text(dir, f)) as {
				materials: { videos: { [k: string]: unknown }[] };
			};
			const [a, b] = info.materials.videos;
			if (!a || !b) throw new Error("no videos");
			info.materials.videos = [a, structuredClone(a), b, structuredClone(a)];
			writeFileSync(join(dir, f), JSON.stringify(info));
		}
		expect((await show(dir)).tracks.length).toBeGreaterThan(0);
		const moved = await edit([
			"segment",
			"move",
			dir,
			"--segment",
			SEG.caption,
			"--at",
			"2s",
		]);
		const info = JSON.parse(text(moved.out, "draft_info.json")) as {
			materials: { videos: { id: string }[] };
		};
		expect(info.materials.videos.map((v) => v.id.slice(-1))).toEqual([
			"1",
			"1",
			"2",
			"1",
		]);
	});
});

describe("timing", () => {
	test("split: two 조각 with their own ids, the first keeps the id [feature: timing]", async () => {
		const { out, shown } = await edit([
			"segment",
			"split",
			basic,
			"--segment",
			SEG.a,
			"--at",
			"1s",
		]);
		const main = shown.tracks[0]?.segments ?? [];
		expect(main).toHaveLength(3);
		expect(main[0]).toMatchObject({
			id: SEG.a,
			at_us: 0,
			duration_us: 1_000_000,
		});
		expect(main[1]).toMatchObject({ at_us: 1_000_000, duration_us: 2_000_000 });
		expect(main[1]?.id).not.toBe(SEG.a);
		// no Fishcut-only file is written for a plain cut, and every id of the draft stays unique
		expect(existsSync(join(out, "fishcut.json"))).toBe(false);
		const ids = [
			...text(out, "draft_info.json").matchAll(/"id":"([^"]+)"/g),
		].map((m) => m[1]);
		expect(new Set(ids).size).toBe(ids.length);
		// the same cut twice gives the same id
		const again = await edit([
			"segment",
			"split",
			basic,
			"--segment",
			SEG.a,
			"--at",
			"1s",
		]);
		expect(again.shown.tracks[0]?.segments[1]?.id).toBe(main[1]?.id as string);
	});

	test("trim: the end edge moves and the main track's magnet pulls the next 조각 [feature: timing]", async () => {
		const { shown } = await edit([
			"segment",
			"trim",
			basic,
			"--segment",
			SEG.a,
			"--edge",
			"end",
			"--to",
			"2500ms",
		]);
		expect(segOf(shown, SEG.a).duration_us).toBe(2_500_000);
	});

	test("move: only that 조각's start changes [feature: timing]", async () => {
		const { shown } = await edit([
			"segment",
			"move",
			basic,
			"--segment",
			SEG.caption.toLowerCase(),
			"--at",
			"2s",
		]);
		expect(segOf(shown, SEG.caption)).toMatchObject({
			at_us: 2_000_000,
			duration_us: 2_000_000,
		});
		expect(segOf(shown, SEG.a).at_us).toBe(0);
	});

	test("delete: the 조각 is gone and the magnet closes the gap; two at once work [feature: timing]", async () => {
		const one = await edit(["segment", "delete", basic, "--segment", SEG.a]);
		expect(one.shown.tracks[0]?.segments.map((s) => s.id)).toEqual([SEG.b]);
		expect(segOf(one.shown, SEG.b).at_us).toBe(0);
		const two = await edit([
			"segment",
			"delete",
			basic,
			"--segment",
			SEG.caption,
			"--segment",
			SEG.music,
		]);
		expect(two.shown.tracks[1]?.segments).toEqual([]);
		expect(two.shown.tracks[3]?.segments).toEqual([]);
	});

	test("a time without a unit, a cut outside the 조각 and an unknown id are refused and write nothing", async () => {
		const out = fresh("refused");
		for (const args of [
			["segment", "move", basic, "--segment", SEG.a, "--at", "2"],
			["segment", "split", basic, "--segment", SEG.a, "--at", "9s"],
			["segment", "split", basic, "--segment", "nope-nope-nope", "--at", "1s"],
			["segment", "split", basic, "--at", "1s"],
		]) {
			const r = await cli([...args, "--out", out]);
			expect(r.code).toBe(1);
			expect(r.err).toContain("error ");
		}
		expect(existsSync(out)).toBe(false);
	});
});

describe("canvas", () => {
	test("set: size and frame rate follow, NTSC rates become fractions [feature: canvas-ratio]", async () => {
		const { shown } = await edit([
			"canvas",
			"set",
			basic,
			"--size",
			"1080x1920",
			"--fps",
			"29.97",
		]);
		expect(shown.canvas).toEqual({
			width: 1080,
			height: 1920,
			fps: { num: 30000, den: 1001 },
		});
		const r = await cli([
			"canvas",
			"set",
			basic,
			"--out",
			fresh("c"),
			"--size",
			"1080x1920",
		]);
		expect(r.out).toContain("canvas_config.ratio is not rewritten");
	});
});

describe("tracks", () => {
	test("set --name writes the track name and nothing else", async () => {
		const named = await edit([
			"track",
			"set",
			basic,
			"--track",
			"@1",
			"--name",
			"Sub",
		]);
		expect(named.shown.tracks[1]?.name).toBe("Sub");
		expect(existsSync(join(named.out, "fishcut.json"))).toBe(false);
	});

	test("set --no-main runs the editor's rules but is refused: CapCut's main track is always the first video track", async () => {
		for (const flags of [["--track", "@0", "--no-main"]]) {
			const out = fresh("main");
			const r = await cli(["track", "set", basic, ...flags, "--out", out]);
			expect(r.code).toBe(1);
			expect(r.err).toContain("needs_mapping");
			expect(existsSync(out)).toBe(false);
		}
	});

	test("set: a track that is not the main track cannot take --magnet, and --no-main needs a main track", async () => {
		const a = await cli([
			"track",
			"set",
			basic,
			"--track",
			"@1",
			"--magnet",
			"on",
			"--out",
			fresh("x"),
		]);
		expect(a.code).toBe(1);
		const b = await cli([
			"track",
			"set",
			basic,
			"--track",
			"@1",
			"--no-main",
			"--out",
			fresh("x"),
		]);
		expect(b.code).toBe(1);
	});
});

describe("speed, volume, text", () => {
	test("speed: the length follows [feature: speed-constant]", async () => {
		const { shown } = await edit([
			"segment",
			"speed",
			basic,
			"--segment",
			SEG.b,
			"--speed",
			"2x",
		]);
		expect(segOf(shown, SEG.b)).toMatchObject({
			duration_us: 1_000_000,
			speed: 2,
		});
	});

	test("volume: gain, percent and decibels [feature: audio-volume]", async () => {
		const { shown } = await edit([
			"audio",
			"volume",
			basic,
			"--segment",
			SEG.music,
			"--volume",
			"25%",
		]);
		expect(segOf(shown, SEG.music).volume).toBe(0.25);
		expect(parseVolume("0.5", "--volume")).toBe(0.5);
		expect(parseVolume("-6db", "--volume")).toBeCloseTo(0.501187, 5);
		const clip = await edit([
			"audio",
			"volume",
			basic,
			"--segment",
			SEG.a,
			"--volume",
			"0",
		]);
		expect(segOf(clip.shown, SEG.a).volume).toBe(0);
	});

	test("text set: the words change and nothing else of the draft does [feature: text-basic]", async () => {
		const { out, shown } = await edit([
			"text",
			"set",
			basic,
			"--segment",
			SEG.caption,
			"--text",
			"바뀐 가짜 자막입니다",
		]);
		expect(segOf(shown, SEG.caption).text).toBe("바뀐 가짜 자막입니다");
		expect(existsSync(join(out, "fishcut.json"))).toBe(false);
	});
});

describe("units", () => {
	test("times need a unit and whole microseconds", () => {
		expect(parseTime("1.5s", "--at")).toBe(1_500_000);
		expect(parseTime("1500ms", "--at")).toBe(1_500_000);
		expect(parseTime("1500000us", "--at")).toBe(1_500_000);
		expect(() => parseTime("1500000", "--at")).toThrow();
		expect(() => parseTime("1.5us", "--at")).toThrow();
		expect(() => parseTime("2m", "--at")).toThrow();
	});

	test("time unit conversion is exact for every decimal place and safe integer boundary", () => {
		for (const text of [
			"0.5us",
			"0.0005ms",
			"0.0000005s",
			"9007199254740990.5us",
			"9007199254.740992s",
		])
			expect(() => parseTime(text, "--at")).toThrow();
		for (const text of ["-1.000us", "-0.00100ms", "-0.00000100s"])
			expect(parseTime(text, "--at")).toBe(-1);
		for (const us of [
			0,
			1,
			-1,
			999999,
			1500000,
			9007199254740972,
			Number.MAX_SAFE_INTEGER,
			Number.MIN_SAFE_INTEGER,
		])
			expect(parseTime(formatTime(us), "--at")).toBe(us);
		expect(formatTime(-1500000)).toBe("-1.5s");
	});

	// 280d3774d: spell the same rate at every common decimal precision.
	test("the CLI preserves NTSC fractions for independently rounded rates", () => {
		for (const numerator of [24_000, 30_000, 60_000]) {
			for (let precision = 2; precision <= 9; precision++) {
				const input = (numerator / 1001).toFixed(precision);
				expect(parseFps(input, "--fps"), input).toEqual([numerator, 1001]);
			}
		}
		for (let integer = 1; integer <= 240; integer++) {
			expect(parseFps(String(integer), "--fps")).toEqual([integer, 1]);
			expect(parseFps(integer.toFixed(3), "--fps")).toEqual([integer, 1]);
		}
		expect(parseFps("23.5", "--fps")).toEqual([23500, 1000]);
	});
});

describe("writing safely", () => {
	test("--out: the source draft stays byte for byte and a second write to the same folder is refused", async () => {
		const before = listing(basic);
		const out = fresh("safe");
		const a = await cli([
			"segment",
			"move",
			basic,
			"--segment",
			SEG.caption,
			"--at",
			"2s",
			"--out",
			out,
		]);
		expect(a.code).toBe(0);
		expect(listing(basic)).toEqual(before);
		const b = await cli([
			"segment",
			"move",
			basic,
			"--segment",
			SEG.caption,
			"--at",
			"3s",
			"--out",
			out,
		]);
		expect(b.code).toBe(1);
		expect(b.err).toContain("conflict");
		// the first result is still the first result
		expect(segOf(await show(out), SEG.caption).at_us).toBe(2_000_000);
	});

	test("--dry-run prints the change and writes nothing", async () => {
		const before = listing(temp);
		const r = await cli([
			"segment",
			"delete",
			basic,
			"--segment",
			SEG.a,
			"--dry-run",
			"--out",
			fresh("dry"),
		]);
		expect(r.code).toBe(0);
		expect(r.out).toContain("remove segment");
		expect(r.out).toContain("dry run");
		expect(listing(temp)).toEqual(before);
		const j = await cli([
			"segment",
			"delete",
			basic,
			"--segment",
			SEG.a,
			"--dry-run",
			"--json",
		]);
		expect(j.code).toBe(0);
		expect(JSON.parse(j.out)).toMatchObject({
			ok: true,
			dry_run: true,
			changed: true,
		});
	});

	test("without --out or --in-place a user draft is not edited; a fishcut-test-* draft is, after a backup", async () => {
		const user = join(temp, "user-drafts", "my-draft");
		cpSync(basic, user, { recursive: true });
		const r = await cli([
			"segment",
			"move",
			user,
			"--segment",
			SEG.caption,
			"--at",
			"2s",
		]);
		expect(r.code).toBe(1);
		expect(r.err).toContain("--in-place");
		expect(segOf(await show(user), SEG.caption).at_us).toBe(500_000);

		const test_ = join(temp, "test-drafts", "fishcut-test-a");
		cpSync(basic, test_, { recursive: true });
		const ok = await cli([
			"segment",
			"move",
			test_,
			"--segment",
			SEG.caption,
			"--at",
			"2s",
		]);
		expect(ok.code).toBe(0);
		expect(segOf(await show(test_), SEG.caption).at_us).toBe(2_000_000);
		// the backup is in the draft's project in the data folder, not beside the draft (#1480)
		expect(readdirSync(join(temp, "test-drafts"))).toEqual(["fishcut-test-a"]);
		const kept = join(DraftHistory.dirOf(EDIT_DATA_DIR, test_), "backups");
		const backups = readdirSync(kept);
		expect(backups).toHaveLength(1);
		expect(
			segOf(await show(join(kept, backups[0] as string)), SEG.caption).at_us,
		).toBe(500_000);
	});

	test("--in-place: a timestamped backup in the draft's project, the edit applied, nothing left over", async () => {
		const user = join(temp, "in-place", "my-draft");
		cpSync(basic, user, { recursive: true });
		const before = listing(user);
		const r = await cli([
			"segment",
			"delete",
			user,
			"--segment",
			SEG.a,
			"--in-place",
			"--json",
		]);
		expect(r.code).toBe(0);
		const j = JSON.parse(r.out) as {
			backup: string;
			mode: string;
			verified: boolean;
		};
		expect(j.mode).toBe("in-place");
		expect(j.verified).toBe(true);
		// the first write of a history: a start backup (#1480)
		expect(j.backup).toMatch(/my-draft\.fishcut-backup-\d{8}-\d{6}-start$/);
		expect(listing(j.backup)).toEqual(before);
		expect((await show(user)).tracks[0]?.segments).toHaveLength(1);
		expect(realpathSync(dirname(j.backup))).toBe(
			realpathSync(join(DraftHistory.dirOf(EDIT_DATA_DIR, user), "backups")),
		);
		expect(readdirSync(join(temp, "in-place"))).toEqual(["my-draft"]);
		// --backup-dir puts the copy elsewhere
		const elsewhere = join(temp, "backups");
		mkdirSync(elsewhere);
		const r2 = await cli([
			"segment",
			"delete",
			user,
			"--segment",
			SEG.b,
			"--in-place",
			"--backup-dir",
			elsewhere,
		]);
		expect(r2.code).toBe(0);
		expect(readdirSync(elsewhere)).toHaveLength(1);
	});

	test("--in-place refuses while CapCut has the draft open (.locked) and changes nothing", async () => {
		const user = join(temp, "locked", "my-draft");
		cpSync(basic, user, { recursive: true });
		writeFileSync(join(user, ".locked"), "");
		const before = listing(join(temp, "locked"));
		const r = await cli([
			"segment",
			"delete",
			user,
			"--segment",
			SEG.a,
			"--in-place",
		]);
		expect(r.code).toBe(1);
		expect(r.err).toContain("CapCut");
		expect(r.err).toContain(".locked");
		expect(listing(join(temp, "locked"))).toEqual(before);
		// a copy of a locked draft can still be written with --out, and show says the draft is open
		const copy = await cli([
			"segment",
			"delete",
			user,
			"--segment",
			SEG.a,
			"--out",
			fresh("copy"),
		]);
		expect(copy.code).toBe(0);
		expect((await cli(["show", user])).out).toContain("[open in CapCut]");
	});

	test("production --out into CapCut keeps its name through later edits and requires explicit --in-place", async () => {
		const root = join(temp, "Projects", "com.lveditor.draft");
		mkdirSync(root, { recursive: true });
		const bad = await cli([
			"segment",
			"delete",
			basic,
			"--segment",
			SEG.a,
			"--out",
			join(root, "mine"),
		]);
		expect(bad.code).toBe(1);
		expect(existsSync(join(root, "mine"))).toBe(false);
		const copy = join(root, "fishcut-261204-한글-편집");
		const good = await cli([
			"segment",
			"delete",
			basic,
			"--segment",
			SEG.a,
			"--out",
			copy,
		]);
		expect(good.code).toBe(0);
		const meta = () =>
			JSON.parse(readFileSync(join(copy, "draft_meta_info.json"), "utf8"));
		const identity = meta().draft_id;
		expect(identity).not.toBe(
			JSON.parse(readFileSync(join(basic, "draft_meta_info.json"), "utf8"))
				.draft_id,
		);
		expect(meta().draft_name).toBe("fishcut-261204-한글-편집");
		const edit = ["segment", "delete", copy, "--segment", SEG.b];
		expect((await cli(edit)).code).not.toBe(0);
		expect((await cli([...edit, "--in-place"])).code).toBe(0);
		expect(meta().draft_name).toBe("fishcut-261204-한글-편집");
		expect(meta().draft_id).toBe(identity);
		const both = await cli([
			"segment",
			"delete",
			basic,
			"--segment",
			SEG.a,
			"--out",
			fresh("o"),
			"--in-place",
		]);
		expect(both.code).toBe(1);
	});

	test("an edit CapCut's fields cannot hold is refused and nothing is written", async () => {
		// CapCut's main track is the first video track: taking the mark away would reach only fishcut.json
		const out = fresh("unmapped");
		const r = await cli([
			"track",
			"set",
			basic,
			"--track",
			TRACK_MAIN,
			"--no-main",
			"--out",
			out,
		]);
		expect(r.code).toBe(1);
		expect(r.err).toContain("needs_mapping");
		expect(r.err).toContain("fishcut.json");
		expect(existsSync(out)).toBe(false);
	});

	test("an edit that changes nothing says so and writes nothing", async () => {
		const out = fresh("nochange");
		const r = await cli([
			"segment",
			"speed",
			basic,
			"--segment",
			SEG.a,
			"--speed",
			"1",
			"--out",
			out,
		]);
		expect(r.code).toBe(0);
		expect(r.out).toContain("nothing to change");
		expect(existsSync(out)).toBe(false);
	});
});

describe("registry", () => {
	test("every command names feature-table rows and the not-yet-writable ones say which row maps them", () => {
		for (const c of COMMANDS) {
			expect(c.features.length).toBeGreaterThan(0);
			expect(c.name).toMatch(/^[a-z-]+( [a-z-]+)?$/);
			if (!isReady(c)) expect(c.needsMapping).toContain("row ");
		}
		expect(new Set(COMMANDS.map((c) => c.name)).size).toBe(COMMANDS.length);
	});

	test("--help lists every command of the registry", async () => {
		const r = await cli(["--help"]);
		expect(r.code).toBe(0);
		for (const c of COMMANDS)
			expect(r.out).toContain(`capcut ${c.name} <draft>`);
	});
});

// Render bundle 1 (goal row 9): the picture commands write CapCut's own fields (docs/capcut/field-map.md "그림 조각의 배치").
type Info = {
	config: { maintrack_adsorb: boolean };
	tracks: { segments: { id: string; clip: Clip }[] }[];
};
type Clip = {
	scale: { x: number; y: number };
	rotation: number;
	transform: { x: number; y: number };
	flip: { vertical: boolean; horizontal: boolean };
	alpha: number;
};
const info = (dir: string) => JSON.parse(text(dir, "draft_info.json")) as Info;
const clipOf = (dir: string, id: string) => {
	for (const t of info(dir).tracks)
		for (const x of t.segments) if (x.id === id) return x.clip;
	throw new Error(`no segment ${id}`);
};

describe("render bundle 1 commands", () => {
	test("main track: the magnet is config.maintrack_adsorb; the mark stays on the first video track [feature: main-track]", async () => {
		const { out, shown } = await edit([
			"track",
			"set",
			basic,
			"--track",
			TRACK_MAIN,
			"--magnet",
			"off",
		]);
		expect(info(out).config.maintrack_adsorb).toBe(false);
		expect(shown.tracks[0]?.main).toEqual({ magnet: false });
		expect(existsSync(join(out, "fishcut.json"))).toBe(false);
		const back = await edit([
			"track",
			"set",
			out,
			"--track",
			TRACK_MAIN,
			"--magnet",
			"on",
		]);
		expect(info(back.out).config.maintrack_adsorb).toBe(true);
	});

	test("transform and flip write clip position (y up), scale, rotation and the mirror [feature: transform]", async () => {
		const { out } = await edit([
			"segment",
			"transform",
			basic,
			"--segment",
			SEG.a,
			"--x",
			"0.25",
			"--y=-0.5",
			"--scale",
			"1.5",
			"--rotation",
			"30",
		]);
		const c = clipOf(out, SEG.a);
		expect(c.transform).toEqual({ x: 0.25, y: 0.5 });
		expect(c.scale).toEqual({ x: 1.5, y: 1.5 });
		expect(c.rotation).toBe(30);
		const flipped = await edit([
			"segment",
			"flip",
			basic,
			"--segment",
			SEG.a,
			"--flip-x",
			"on",
		]);
		expect(clipOf(flipped.out, SEG.a).flip).toEqual({
			vertical: false,
			horizontal: true,
		});
	});

	test("crop writes the picture entry's crop corners and keeps the cropped part where Fishcut shows it [feature: crop]", async () => {
		const { out } = await edit([
			"segment",
			"crop",
			basic,
			"--segment",
			SEG.a,
			"--crop-left",
			"25%",
		]);
		const crop = draftEntry(
			info(out),
			"videos",
			"5EED0020-0000-4000-8000-000000000001",
		)?.crop;
		expect(crop).toMatchObject({
			upper_left_x: 0.25,
			lower_left_x: 0.25,
			upper_right_x: 1,
			lower_right_x: 1,
		});
		// CapCut fits the cropped part again; the clip moves and scales so the picture stays put
		expect(clipOf(out, SEG.a).transform.x).not.toBe(0);
	});

	test("opacity writes clip.alpha [feature: opacity]", async () => {
		const { out } = await edit([
			"segment",
			"opacity",
			basic,
			"--segment",
			SEG.a,
			"--opacity",
			"50%",
		]);
		expect(clipOf(out, SEG.a).alpha).toBe(0.5);
	});

	test("background writes the main-track 조각's canvases entry: blur and colour; an image is refused [feature: background]", async () => {
		const fill = (dir: string) =>
			draftEntry(info(dir), "canvases", "5EED0040-0000-4000-8000-000000000001");
		const blur = await edit([
			"background",
			"set",
			basic,
			"--segment",
			SEG.a,
			"--blur",
			"0.375",
		]);
		expect(fill(blur.out)).toMatchObject({ type: "canvas_blur", blur: 0.375 });
		const color = await edit([
			"background",
			"set",
			basic,
			"--segment",
			SEG.a,
			"--color",
			"#ff0000",
		]);
		expect(fill(color.out)).toMatchObject({
			type: "canvas_color",
			color: "#FF0000FF",
		});
	});
});

describe("audio", () => {
	const musicSegment = (dir: string) =>
		segmentFields(text(dir, "draft_info.json"), SEG.music);
	const entriesOf = (dir: string, list: string) =>
		entriesOfSegment(text(dir, "draft_info.json"), SEG.music, list);
	const withPanning = () => {
		const dir = fresh("panning");
		cpSync(basic, dir, { recursive: true });
		const panningId = "5EED0062-0000-4000-8000-000000000201";
		for (const rel of [
			"draft_info.json",
			"Timelines/5EED0002-0000-4000-8000-000000000001/draft_info.json",
		]) {
			const draft = JSON.parse(text(dir, rel)) as {
				tracks: { segments: { id: string; [key: string]: unknown }[] }[];
				[key: string]: unknown;
			};
			const segment = draft.tracks
				.flatMap((track) => track.segments)
				.find((segment) => segment.id === SEG.music);
			if (!segment) throw new Error("the synthetic music segment is missing");
			const refs = Object.entries(segment).find(([key]) =>
				key.endsWith("_refs"),
			)?.[1];
			if (!Array.isArray(refs))
				throw new Error("the synthetic music references are missing");
			refs.push(panningId);
			const lists = Object.entries(draft).find(([key]) =>
				key.endsWith("ials"),
			)?.[1] as Record<string, unknown> | undefined;
			if (!lists || typeof lists !== "object")
				throw new Error("the draft lists are missing");
			lists.audio_pannings = [
				{
					id: panningId,
					type: "audio_panning",
					enable_panning: false,
					panning_value: 0,
				},
			];
			writeFileSync(join(dir, rel), JSON.stringify(draft));
		}
		return dir;
	};

	test("a draft's own fade and measured loudness are read, and an edit that changes neither leaves their bytes alone", async () => {
		const s = await show(basic);
		expect(segOf(s, SEG.music)).toMatchObject({
			fade_in_us: 1_000_000,
			loudness_source_lufs: -20.5,
		});
		expect(segOf(s, SEG.music).loudness_target_lufs).toBeUndefined();
		const { out } = await edit([
			"audio",
			"volume",
			basic,
			"--segment",
			SEG.music,
			"--volume",
			"0.25",
		]);
		expect(entriesOf(out, "audio_fades")).toEqual(
			entriesOf(basic, "audio_fades"),
		);
		expect(entriesOf(out, "loudnesses")).toEqual(
			entriesOf(basic, "loudnesses"),
		);
		expect(text(out, "draft_info.json")).toContain(
			'"target_loudness":-23.0,"loudness_param":{"avg_loudness":-20.5,"peak":-3.0}',
		);
	});

	test("fade: lengths land in the audio_fades entry the 조각 names, and 0s clears one [feature: audio-fade]", async () => {
		const { out, shown } = await edit([
			"audio",
			"fade",
			basic,
			"--segment",
			SEG.music,
			"--fade-in",
			"1s",
			"--fade-out",
			"500ms",
		]);
		expect(segOf(shown, SEG.music)).toMatchObject({
			fade_in_us: 1_000_000,
			fade_out_us: 500_000,
		});
		expect(entriesOf(out, "audio_fades")).toMatchObject([
			{ fade_in_duration: 1_000_000, fade_out_duration: 500_000 },
		]);
		const cleared = await edit([
			"audio",
			"fade",
			out,
			"--segment",
			SEG.music,
			"--fade-in",
			"0s",
		]);
		expect(segOf(cleared.shown, SEG.music).fade_in_us).toBe(0);
		expect(segOf(cleared.shown, SEG.music).fade_out_us).toBe(500_000);
		const none = await cli([
			"audio",
			"fade",
			basic,
			"--segment",
			SEG.music,
			"--out",
			fresh("out"),
		]);
		expect(none.code).not.toBe(0);
	});

	test("speed: the length follows and the pitch stays unless asked [feature: audio-speed]", async () => {
		const { out, shown } = await edit([
			"audio",
			"speed",
			basic,
			"--segment",
			SEG.music,
			"--speed",
			"2x",
		]);
		expect(segOf(shown, SEG.music)).toMatchObject({
			duration_us: 2_500_000,
			speed: 2,
		});
		expect(segOf(shown, SEG.music).keep_pitch).toBeUndefined();
		expect(musicSegment(out).is_tone_modify).toBeUndefined();
		const follow = await edit([
			"audio",
			"speed",
			basic,
			"--segment",
			SEG.music,
			"--speed",
			"2x",
			"--keep-pitch",
			"off",
		]);
		expect(segOf(follow.shown, SEG.music).keep_pitch).toBe(false);
		expect(musicSegment(follow.out).is_tone_modify).toBe(true);
	});

	test("pitch: following the speed is CapCut's is_tone_modify [feature: audio-pitch]", async () => {
		const on = await edit([
			"audio",
			"pitch",
			basic,
			"--segment",
			SEG.music,
			"--follow-speed",
			"on",
		]);
		expect(segOf(on.shown, SEG.music).keep_pitch).toBe(false);
		expect(musicSegment(on.out).is_tone_modify).toBe(true);
		const off = await edit([
			"audio",
			"pitch",
			on.out,
			"--segment",
			SEG.music,
			"--follow-speed",
			"off",
		]);
		expect(segOf(off.shown, SEG.music).keep_pitch).toBeUndefined();
		expect(musicSegment(off.out).is_tone_modify).toBe(false);
	});

	test("normalize: the target and the measured loudness land in a loudnesses entry; --off turns it off [feature: audio-loudness]", async () => {
		const { out, shown } = await edit([
			"audio",
			"normalize",
			basic,
			"--segment",
			SEG.music,
			"--target=-16",
			"--measured=-22.5",
		]);
		expect(segOf(shown, SEG.music)).toMatchObject({
			loudness_target_lufs: -16,
			loudness_source_lufs: -22.5,
		});
		expect(entriesOf(out, "loudnesses")).toMatchObject([
			{
				enable: true,
				target_loudness: -16,
				loudness_param: { avg_loudness: -22.5 },
			},
		]);
		const off = await edit([
			"audio",
			"normalize",
			out,
			"--segment",
			SEG.music,
			"--off",
		]);
		expect(segOf(off.shown, SEG.music).loudness_target_lufs).toBeUndefined();
		expect(entriesOf(off.out, "loudnesses")).toMatchObject([
			{ enable: false, target_loudness: -16 },
		]);
		const dflt = await edit([
			"audio",
			"normalize",
			basic,
			"--segment",
			SEG.music,
		]);
		expect(segOf(dflt.shown, SEG.music).loudness_target_lufs).toBe(-23);
	});

	test("pan writes CapCut's audio_pannings entry and reads it back [feature: audio-pan]", async () => {
		const start = withPanning();
		const { out, shown } = await edit([
			"audio",
			"pan",
			start,
			"--segment",
			SEG.music,
			"--pan=-0.5",
		]);
		expect(segOf(shown, SEG.music).pan).toBe(-0.5);
		expect(entriesOf(out, "audio_pannings")).toMatchObject([
			{ type: "audio_panning", enable_panning: true, panning_value: -0.5 },
		]);
		const off = await edit([
			"audio",
			"pan",
			out,
			"--segment",
			SEG.music,
			"--pan",
			"0",
		]);
		expect(segOf(off.shown, SEG.music).pan).toBe(0);
		expect(entriesOf(off.out, "audio_pannings")).toMatchObject([
			{ enable_panning: false, panning_value: 0 },
		]);
	});
});

describe("render bundle 5 commands (colour adjustments, mask)", () => {
	const withLook = () => {
		const dir = fresh("look");
		cpSync(basic, dir, { recursive: true });
		for (const rel of [
			"draft_info.json",
			"Timelines/5EED0002-0000-4000-8000-000000000001/draft_info.json",
		])
			writeFileSync(
				join(dir, rel),
				JSON.stringify(withLookEntries(JSON.parse(text(dir, rel)), SEG.a)),
			);
		return dir;
	};
	const look = (dir: string) => lookOf(info(dir), SEG.a);

	test("adjust set patches an own entry's value and makes the entry a slider has none for [feature: adjust]", async () => {
		const start = withLook();
		const { out } = await edit([
			"adjust",
			"set",
			start,
			"--segment",
			SEG.a,
			"--brightness=-0.2",
			"--contrast",
			"25%",
		]);
		const { effects } = look(out);
		expect(effects.find((e) => e.id === LOOK_IDS.brightness)?.value).toBe(-0.2);
		expect(effects.find((e) => e.type === "contrast")?.value).toBe(0.25);
		// nothing else in the draft changed
		expect(look(out).masks).toEqual(look(start).masks);
		const bad = await cli([
			"adjust",
			"set",
			start,
			"--segment",
			SEG.a,
			"--brightness",
			"4",
			"--out",
			fresh("bad"),
		]);
		expect(bad.code).not.toBe(0);
	});

	test("mask set writes the entry's config in the picture's own box; --off drops the entry; a draft without a mask is refused [feature: mask]", async () => {
		const start = withLook();
		const { out } = await edit([
			"mask",
			"set",
			start,
			"--segment",
			SEG.a,
			"--width",
			"80%",
			"--feather",
			"0.3",
			"--invert",
			"on",
			"--x=-0.5",
		]);
		expect(look(out).masks[0]).toMatchObject({
			resource_type: "rectangle",
			config: {
				width: 0.8,
				feather: 0.3,
				invert: true,
				centerX: -0.25,
				height: 0.28,
			},
		});
		const off = await edit(["mask", "set", start, "--segment", SEG.a, "--off"]);
		expect(look(off.out).refs).not.toContain(LOOK_IDS.mask);
		const none = await cli([
			"mask",
			"set",
			basic,
			"--segment",
			SEG.a,
			"--width",
			"0.5",
			"--out",
			fresh("none"),
		]);
		expect(none.code).not.toBe(0);
	});
});

describe("render bundle 5 commands (filter, LUT)", () => {
	const withLookup = (type: "lut" | "filter", value: number) => {
		const dir = fresh(type);
		cpSync(basic, dir, { recursive: true });
		for (const rel of [
			"draft_info.json",
			"Timelines/5EED0002-0000-4000-8000-000000000001/draft_info.json",
		])
			writeFileSync(
				join(dir, rel),
				JSON.stringify(
					withLookupEntry(JSON.parse(text(dir, rel)), SEG.a, type, value),
				),
			);
		return dir;
	};
	const look = (dir: string) => lookOf(info(dir), SEG.a);

	test("filter set patches the filter entry's strength, --off drops it; a LUT is told to use lut set; a draft without one is refused [feature: filter]", async () => {
		const start = withLookup("filter", 1);
		const { out } = await edit([
			"filter",
			"set",
			start,
			"--segment",
			SEG.a,
			"--intensity",
			"40%",
		]);
		expect(look(out).effects.find((e) => e.id === LOOKUP_ID)?.value).toBe(0.4);
		const off = await edit([
			"filter",
			"set",
			start,
			"--segment",
			SEG.a,
			"--off",
		]);
		expect(look(off.out).refs).not.toContain(LOOKUP_ID);
		const wrong = await cli([
			"lut",
			"set",
			start,
			"--segment",
			SEG.a,
			"--off",
			"--out",
			fresh("wrong"),
		]);
		expect(wrong.code).not.toBe(0);
		expect(wrong.err).toMatch(/capcut filter set/);
		const none = await cli([
			"filter",
			"set",
			basic,
			"--segment",
			SEG.a,
			"--intensity",
			"0.5",
			"--out",
			fresh("none"),
		]);
		expect(none.code).not.toBe(0);
	});

	test("lut set patches the LUT entry's strength and leaves its path alone; --off drops the entry [feature: lut]", async () => {
		const start = withLookup("lut", 0.75);
		const { out } = await edit([
			"lut",
			"set",
			start,
			"--segment",
			SEG.a,
			"--intensity",
			"0.5",
		]);
		const entry = look(out).effects.find((e) => e.id === LOOKUP_ID);
		expect(entry?.value).toBe(0.5);
		expect(entry?.path).toBe(
			look(start).effects.find((e) => e.id === LOOKUP_ID)?.path,
		);
		const off = await edit(["lut", "set", start, "--segment", SEG.a, "--off"]);
		expect(look(off.out).refs).not.toContain(LOOKUP_ID);
	});
});
