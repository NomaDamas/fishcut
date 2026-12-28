// The render bundle 4 `capcut` commands (keyframes) on the synthetic draft (all values plainly fake). Each test that
// proves a feature-table row carries `[feature: <id>]` in its name; AC-4 (`capcut proof --ac 4`) reads the names of
// the passing tests.
import "./capcut-edit-env.ts";
import { afterAll, describe, expect, test } from "bun:test";
import {
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	ANIMATION_LIST,
	draftEntry,
	segmentEntries,
} from "@fishcut/core/capcut/document";
import { syntheticDrafts } from "@fishcut/core/capcut/synthetic-drafts";
import { run } from "../src/cli.ts";

const temp = mkdtempSync(join(tmpdir(), "capcut-motion-test-"));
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
/** SEG.a: source start 1 s, 3 s long, PositionX keyframes at source 0 s (-2.04) and 1.5 s (1.5). */
const SEG = {
	a: "5EED0010-0000-4000-8000-000000000001",
	b: "5EED0010-0000-4000-8000-000000000002",
};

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

let n = 0;
const fresh = (label: string) => join(temp, `${label}-${n++}`);
async function edit(draft: string, args: string[]): Promise<string> {
	const [group, verb, ...rest] = args;
	const out = fresh("out");
	const r = await cli([
		group as string,
		verb as string,
		draft,
		...rest,
		"--out",
		out,
	]);
	expect(r.err).toBe("");
	expect(r.code).toBe(0);
	return out;
}

interface Key {
	id: string;
	curveType: string;
	time_offset: number;
	values: number[];
	left_control: { x: number; y: number };
	right_control: { x: number; y: number };
}
interface Entry {
	id: string;
	property_type: string;
	keyframe_list: Key[];
}
function keyframesOf(dir: string, id: string): Entry[] {
	const info = JSON.parse(
		readFileSync(join(dir, "draft_info.json"), "utf8"),
	) as {
		tracks: { segments: { id: string; common_keyframes: Entry[] }[] }[];
	};
	for (const t of info.tracks)
		for (const s of t.segments) if (s.id === id) return s.common_keyframes;
	throw new Error(`no segment ${id}`);
}
const entryOf = (dir: string, id: string, type: string) =>
	keyframesOf(dir, id).find((e) => e.property_type === type);
const points = (e: Entry | undefined) =>
	(e?.keyframe_list ?? []).map((k) => [k.time_offset, k.values[0]]);

describe("render bundle 4 commands", () => {
	test("keyframe add writes the 조각's common_keyframes in source time; the y axis points up [feature: keyframe]", async () => {
		const out = await edit(basic, [
			"keyframe",
			"add",
			"--segment",
			SEG.b,
			"--prop",
			"y",
			"--at",
			"1s",
			"--value",
			"0.25",
		]);
		// SEG.b plays source 0..2 s: 1 s into it is source 1 s; Fishcut's y down 0.25 is CapCut's -0.25
		expect(points(entryOf(out, SEG.b, "KFTypePositionY"))).toEqual([
			[1_000_000, -0.25],
		]);
		const twice = await edit(out, [
			"keyframe",
			"add",
			"--segment",
			SEG.b,
			"--prop",
			"opacity",
			"--at",
			"0s",
			"--value",
			"40%",
		]);
		expect(points(entryOf(twice, SEG.b, "KFTypeAlpha"))).toEqual([[0, 0.4]]);
		// the first keyframe stays as it was written
		expect(entryOf(twice, SEG.b, "KFTypePositionY")).toEqual(
			entryOf(out, SEG.b, "KFTypePositionY") as Entry,
		);
	});

	test("keyframe add on the 조각 with keyframes before its start keeps what CapCut draws [feature: keyframe]", async () => {
		const out = await edit(basic, [
			"keyframe",
			"add",
			"--segment",
			SEG.a,
			"--prop",
			"x",
			"--at",
			"2s",
			"--value",
			"0.5",
		]);
		const x = points(entryOf(out, SEG.a, "KFTypePositionX"));
		// the move from source 0 s into the 조각 is cut at its start (source 1 s) with the value it had there
		expect(x.map((p) => p[0])).toEqual([1_000_000, 1_500_000, 3_000_000]);
		expect(x[0]?.[1]).toBeCloseTo(-2.04 + (1.5 + 2.04) / 1.5, 12);
		expect(x.slice(1)).toEqual([
			[1_500_000, 1.5],
			[3_000_000, 0.5],
		]);
	});

	test("keyframe add --prop scale keeps the ratio: one ScaleX entry, like CapCut's locked scale [feature: keyframe]", async () => {
		const one = await edit(basic, [
			"keyframe",
			"add",
			"--segment",
			SEG.b,
			"--prop",
			"scale",
			"--at",
			"0s",
			"--value",
			"1.2",
		]);
		const two = await edit(one, [
			"keyframe",
			"add",
			"--segment",
			SEG.b,
			"--prop",
			"scale",
			"--at",
			"1.5s",
			"--value",
			"2",
		]);
		expect(points(entryOf(two, SEG.b, "KFTypeScaleX"))).toEqual([
			[0, 1.2],
			[1_500_000, 2],
		]);
		expect(entryOf(two, SEG.b, "KFTypeScaleY")).toBeUndefined();
	});

	test("keyframe delete removes the keyframe; the last one takes its entry along [feature: keyframe]", async () => {
		const added = await edit(basic, [
			"keyframe",
			"add",
			"--segment",
			SEG.b,
			"--prop",
			"rotation",
			"--at",
			"0.5s",
			"--value",
			"45",
		]);
		expect(points(entryOf(added, SEG.b, "KFTypeRotation"))).toEqual([
			[500_000, 45],
		]);
		const gone = await edit(added, [
			"keyframe",
			"delete",
			"--segment",
			SEG.b,
			"--prop",
			"rotation",
			"--at",
			"0.5s",
		]);
		expect(entryOf(gone, SEG.b, "KFTypeRotation")).toBeUndefined();
	});

	test("keyframe ease writes the curve as CapCut handles in µs and value units [feature: keyframe-easing]", async () => {
		const a = await edit(basic, [
			"keyframe",
			"add",
			"--segment",
			SEG.b,
			"--prop",
			"x",
			"--at",
			"0s",
			"--value",
			"0",
		]);
		const b = await edit(a, [
			"keyframe",
			"add",
			"--segment",
			SEG.b,
			"--prop",
			"x",
			"--at",
			"1s",
			"--value",
			"0.8",
		]);
		const eased = await edit(b, [
			"keyframe",
			"ease",
			"--segment",
			SEG.b,
			"--prop",
			"x",
			"--at",
			"0s",
			"--ease",
			"ease_in_out",
		]);
		const [k0, k1] =
			entryOf(eased, SEG.b, "KFTypePositionX")?.keyframe_list ?? [];
		expect(k0?.curveType).toBe("FreeCurveInOut");
		expect(k1?.curveType).toBe("FreeCurveInOut");
		expect(k0?.right_control.x).toBeCloseTo(420_000, 6);
		expect(k0?.right_control.y).toBeCloseTo(0, 12);
		expect(k1?.left_control.x).toBeCloseTo(-420_000, 6);
		expect(k1?.left_control.y).toBeCloseTo(0, 12);
		const custom = await edit(eased, [
			"keyframe",
			"ease",
			"--segment",
			SEG.b,
			"--prop",
			"x",
			"--at",
			"0s",
			"--ease",
			"custom",
			"--bezier",
			"0.66,0,0.34,1",
		]);
		const [c0, c1] =
			entryOf(custom, SEG.b, "KFTypePositionX")?.keyframe_list ?? [];
		expect(c0?.right_control.x).toBeCloseTo(660_000, 6);
		expect(c1?.left_control.x).toBeCloseTo(-660_000, 6);
		// back to straight: the handles go
		const line = await edit(custom, [
			"keyframe",
			"ease",
			"--segment",
			SEG.b,
			"--prop",
			"x",
			"--at",
			"0s",
			"--ease",
			"linear",
		]);
		const [l0] = entryOf(line, SEG.b, "KFTypePositionX")?.keyframe_list ?? [];
		expect(l0?.curveType).toBe("Line");
		expect(l0?.right_control).toEqual({ x: 0, y: 0 });
	});

	test("a hold curve, an unknown prop and a keyframe on a cropped picture are refused and write nothing", async () => {
		for (const args of [
			["--prop", "x", "--at", "0s", "--ease", "hold"],
			["--prop", "volume", "--at", "0s", "--ease", "linear"],
		]) {
			const out = fresh("refused");
			const r = await cli([
				"keyframe",
				"ease",
				basic,
				"--segment",
				SEG.b,
				...args,
				"--out",
				out,
			]);
			expect(r.code).toBe(1);
			expect(existsSync(out)).toBe(false);
		}
		const cropped = await edit(basic, [
			"segment",
			"crop",
			"--segment",
			SEG.b,
			"--crop-left",
			"10%",
		]);
		const out = fresh("refused");
		const r = await cli([
			"keyframe",
			"add",
			cropped,
			"--segment",
			SEG.b,
			"--prop",
			"x",
			"--at",
			"0s",
			"--value",
			"0.1",
			"--out",
			out,
		]);
		expect(r.code).toBe(1);
		expect(r.err).toContain("cropped picture");
		expect(existsSync(out)).toBe(false);
	});
});

// ---- animations ------------------------------------------------------------------------------------------
/** A fake CapCut cache with one empty bundle folder per resource id (no CapCut files). */
const cacheRoot = join(temp, "fake-cache", "User Data");
for (const rid of ["6798320778182922760", "6798320902548230669"])
	mkdirSync(join(cacheRoot, "Cache/effect", rid, "fake-bundle-folder"), {
		recursive: true,
	});

/** The animation entry SEG.a owns in the synthetic draft. */
const SEG_A_ANIMATIONS = "5EED0090-0000-4000-8000-000000000001";

/** The basic draft with SEG.a's animation entry holding one CapCut animation. */
function draftWithAnimation(label: string, animation: object): string {
	const dir = fresh(label);
	cpSync(basic, dir, { recursive: true });
	for (const rel of [
		"draft_info.json",
		"Timelines/5EED0002-0000-4000-8000-000000000001/draft_info.json",
	]) {
		const file = join(dir, rel);
		const info = JSON.parse(readFileSync(file, "utf8"));
		const entry = draftEntry(info, ANIMATION_LIST, SEG_A_ANIMATIONS);
		if (entry) entry.animations = [animation as never];
		writeFileSync(file, JSON.stringify(info));
	}
	return dir;
}
const fakeOut = (start: number, duration: number) => ({
	id: "6798320902548230669",
	type: "out",
	start,
	duration,
	// a draft written on another Mac: CapCut's own path, looked up under this Mac's cache roots
	path: "/fake-other-mac/Movies/CapCut/User Data/Cache/effect/6798320902548230669/fake-bundle-folder",
	resource_id: "6798320902548230669",
	name: "fake out",
});

interface Anim {
	type: string;
	resource_id: string;
	start: number;
	duration: number;
	path: string;
	name: string;
}
function animationsOfSeg(dir: string, id: string): Anim[] {
	const info = JSON.parse(readFileSync(join(dir, "draft_info.json"), "utf8"));
	return segmentEntries(info, id, ANIMATION_LIST).flatMap(
		(e) => e.animations as unknown as Anim[],
	);
}

async function withCache<T>(f: () => Promise<T>): Promise<T> {
	const before = process.env.FISHCUT_CAPCUT_CACHE_ROOTS;
	process.env.FISHCUT_CAPCUT_CACHE_ROOTS = cacheRoot;
	try {
		return await f();
	} finally {
		if (before === undefined) delete process.env.FISHCUT_CAPCUT_CACHE_ROOTS;
		else process.env.FISHCUT_CAPCUT_CACHE_ROOTS = before;
	}
}

const editWithCache = (draft: string, args: string[]) =>
	withCache(() => edit(draft, args));

describe("render bundle 4 commands: animations", () => {
	test("animation set --slot in writes a CapCut in animation from this Mac's cache and changes its length [feature: animation-in]", async () => {
		const out = await withCache(() =>
			edit(basic, [
				"animation",
				"set",
				"--segment",
				SEG.b,
				"--slot",
				"in",
				"--preset",
				"fade_linear",
				"--duration",
				"0.3s",
			]),
		);
		const [a] = animationsOfSeg(out, SEG.b);
		expect(a).toMatchObject({
			type: "in",
			resource_id: "6798320778182922760",
			start: 0,
			duration: 300_000,
			path: join(
				cacheRoot,
				"Cache/effect/6798320778182922760/fake-bundle-folder",
			),
		});
		const longer = await edit(out, [
			"animation",
			"set",
			"--segment",
			SEG.b,
			"--slot",
			"in",
			"--duration",
			"0.5s",
		]);
		expect(
			animationsOfSeg(longer, SEG.b).map((x) => [x.start, x.duration]),
		).toEqual([[0, 500_000]]);
	});

	test("animation set --slot out keeps an out animation's end on the 조각's end; none takes it off [feature: animation-out]", async () => {
		// SEG.a is 3 s long; CapCut saved its 0.4 s out animation at 2.6 s
		const draft = draftWithAnimation("anim-out", fakeOut(2_600_000, 400_000));
		const out = await editWithCache(draft, [
			"animation",
			"set",
			"--segment",
			SEG.a,
			"--slot",
			"out",
			"--duration",
			"1s",
		]);
		expect(
			animationsOfSeg(out, SEG.a).map((x) => [x.type, x.start, x.duration]),
		).toEqual([["out", 2_000_000, 1_000_000]]);
		// a shorter 조각: the out animation moves with its end
		const trimmed = await editWithCache(out, [
			"segment",
			"trim",
			"--segment",
			SEG.a,
			"--edge",
			"end",
			"--to",
			"2.5s",
		]);
		expect(
			animationsOfSeg(trimmed, SEG.a).map((x) => [x.start, x.duration]),
		).toEqual([[1_500_000, 1_000_000]]);
		const off = await editWithCache(trimmed, [
			"animation",
			"set",
			"--segment",
			SEG.a,
			"--slot",
			"out",
			"--preset",
			"none",
		]);
		expect(animationsOfSeg(off, SEG.a)).toEqual([]);
	});

	test("an out animation whose bundle is not in this Mac's cache keeps its bytes and is not drawn [feature: animation-out]", async () => {
		const draft = draftWithAnimation("anim-gone", fakeOut(2_600_000, 400_000));
		const before = process.env.FISHCUT_CAPCUT_CACHE_ROOTS;
		process.env.FISHCUT_CAPCUT_CACHE_ROOTS = join(
			temp,
			"empty-cache",
			"User Data",
		);
		try {
			// the import draws no out animation, so there is none to lengthen
			const r = await cli([
				"animation",
				"set",
				draft,
				"--segment",
				SEG.a,
				"--slot",
				"out",
				"--duration",
				"1s",
				"--out",
				fresh("refused"),
			]);
			expect(r.code).toBe(1);
			expect(r.err).toContain("no out animation");
			// an edit of the 조각 length leaves the animation as CapCut saved it
			const trimmed = await edit(draft, [
				"segment",
				"trim",
				"--segment",
				SEG.a,
				"--edge",
				"end",
				"--to",
				"2.5s",
			]);
			expect(animationsOfSeg(trimmed, SEG.a)).toEqual(
				animationsOfSeg(draft, SEG.a),
			);
		} finally {
			if (before === undefined) delete process.env.FISHCUT_CAPCUT_CACHE_ROOTS;
			else process.env.FISHCUT_CAPCUT_CACHE_ROOTS = before;
		}
	});

	test("an animation Fishcut cannot draw stays in the draft; one outside the cache or without a CapCut twin is refused [feature: animation-combo]", async () => {
		// the synthetic draft's own animation is not one Fishcut draws: an unrelated edit keeps it byte for byte
		const kept = await edit(basic, [
			"keyframe",
			"add",
			"--segment",
			SEG.a,
			"--prop",
			"opacity",
			"--at",
			"0s",
			"--value",
			"1",
		]);
		expect(animationsOfSeg(kept, SEG.a)).toEqual(animationsOfSeg(basic, SEG.a));
		for (const [flags, why] of [
			[["--slot", "combo", "--preset", "sway"], "has no CapCut animation"],
			[["--slot", "in", "--preset", "zoom_linear"], "is not known"],
			[
				["--slot", "in", "--preset", "fade_linear"],
				"not in this Mac's CapCut cache",
			],
		] as const) {
			const out = fresh("refused");
			const before = process.env.FISHCUT_CAPCUT_CACHE_ROOTS;
			process.env.FISHCUT_CAPCUT_CACHE_ROOTS = join(temp, "no-cache");
			const r = await cli([
				"animation",
				"set",
				basic,
				"--segment",
				SEG.b,
				...flags,
				"--out",
				out,
			]);
			if (before === undefined) delete process.env.FISHCUT_CAPCUT_CACHE_ROOTS;
			else process.env.FISHCUT_CAPCUT_CACHE_ROOTS = before;
			expect(r.code).toBe(1);
			expect(r.err).toContain(why);
			expect(existsSync(out)).toBe(false);
		}
	});
});
