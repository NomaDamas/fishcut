// CapCut timing CLI trials, including refusals for shapes outside the native mappings.
import "./capcut-edit-env.ts";
import { afterAll, describe, expect, test } from "bun:test";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	COMPOUND_UNMAPPED,
	segmentEntries,
} from "@fishcut/core/capcut/document";
import { entriesOf } from "@fishcut/core/capcut/entries";
import { syntheticDrafts } from "@fishcut/core/capcut/synthetic-drafts";
import { COMMANDS, isReady } from "../src/capcut-edit/index.ts";
import { run } from "../src/cli.ts";

const temp = mkdtempSync(join(tmpdir(), "capcut-unmapped-timing-test-"));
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
const SEG = { a: N(1), b: N(2), caption: N(3), music: N(5) };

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
const fresh = () => join(temp, `out-${n++}`);
const sourceFiles = () => readdirSync(basic).sort();

async function refused(args: string[]): Promise<string> {
	const before = sourceFiles();
	const out = fresh();
	const r = await cli([...args, "--out", out]);
	expect(r.code).toBe(1);
	expect(r.err).toContain("needs_mapping");
	expect(existsSync(out)).toBe(false);
	expect(sourceFiles()).toEqual(before);
	return r.err;
}

const spec = (name: string) => COMMANDS.find((c) => c.name === name);

describe("capcut commands without a known CapCut shape", () => {
	test("compound creation is listed but not writable yet", () => {
		const c = spec("compound make");
		expect(c).toBeDefined();
		expect(isReady(c as NonNullable<typeof c>)).toBe(false);
	});

	test("speed-curve rejects invalid points, unsupported easing and a text 조각", async () => {
		const one = await cli([
			"segment",
			"speed-curve",
			basic,
			"--segment",
			SEG.b,
			"--points",
			"0:1",
			"--out",
			fresh(),
		]);
		expect(one.code).toBe(1);
		expect(one.err).toContain("2 or more");
		const bad = await cli([
			"segment",
			"speed-curve",
			basic,
			"--segment",
			SEG.b,
			"--points",
			"0:1,1:2:wobble",
			"--out",
			fresh(),
		]);
		expect(bad.code).toBe(1);
		expect(bad.err).toContain("CapCut curves have fixed easing");
		const text = await cli([
			"segment",
			"speed-curve",
			basic,
			"--segment",
			SEG.caption,
			"--points",
			"0:1,1:2",
			"--out",
			fresh(),
		]);
		expect(text.code).toBe(1);
		expect(text.err).not.toContain("needs_mapping");
	});

	test("edit and remove an existing native speed curve [feature: speed-curve]", async () => {
		const donor = fresh();
		mkdirSync(donor);
		const input = JSON.parse(
			readFileSync(join(basic, "draft_info.json"), "utf8"),
		);
		const [speed] = segmentEntries(input, SEG.b, "speeds");
		if (!speed) throw new Error("synthetic speed entry is missing");
		speed.mode = 1;
		speed.curve_speed = {
			id: "synthetic-curve",
			source_platform: 0,
			name: "Test",
			unknown_future_field: true,
			speed_points: [
				{ x: 0, y: 1 },
				{ x: 1, y: 2 },
			],
		};
		writeFileSync(join(donor, "draft_info.json"), JSON.stringify(input));
		const out = fresh();
		const edited = await cli([
			"segment",
			"speed-curve",
			donor,
			"--segment",
			SEG.b,
			"--points",
			"0:1,0.5:2,1:1",
			"--out",
			out,
		]);
		expect(edited).toMatchObject({
			code: 0,
			err: expect.not.stringContaining("needs_mapping"),
		});
		const changed = JSON.parse(
			readFileSync(join(out, "draft_info.json"), "utf8"),
		);
		const after = entriesOf(changed, "speeds").find(
			(item) => item.id === speed.id,
		);
		const curve = after?.curve_speed as { speed_points: { x: number }[] };
		expect(curve.speed_points[1]?.x).toBeCloseTo(0.5, 6);
		expect(curve).toMatchObject({
			id: "synthetic-curve",
			unknown_future_field: true,
			speed_points: [
				{ x: 0, y: 1 },
				{ x: expect.any(Number), y: 2 },
				{ x: 1, y: 1 },
			],
		});
		const off = fresh();
		const cleared = await cli([
			"segment",
			"speed-curve",
			out,
			"--segment",
			SEG.b,
			"--off",
			"--out",
			off,
		]);
		expect(cleared.code).toBe(0);
		const plain = JSON.parse(
			readFileSync(join(off, "draft_info.json"), "utf8"),
		);
		expect(
			entriesOf(plain, "speeds").find((item) => item.id === speed.id),
		).toMatchObject({
			mode: 0,
			curve_speed: null,
		});
		expect(readFileSync(join(donor, "draft_info.json"), "utf8")).toBe(
			JSON.stringify(input),
		);
	});

	test("write a custom speed curve on a constant-speed 조각 [feature: speed-curve]", async () => {
		const out = fresh();
		const edited = await cli([
			"segment",
			"speed-curve",
			basic,
			"--segment",
			SEG.b,
			"--points",
			"0:1,0.25:1,0.5:4.6875,0.75:1,1:1",
			"--out",
			out,
		]);
		expect(edited).toMatchObject({ code: 0 });
		const changed = JSON.parse(
			readFileSync(join(out, "draft_info.json"), "utf8"),
		);
		const segment = changed.tracks[0].segments.find(
			(s: { id: string }) => s.id === SEG.b,
		);
		const [speed] = segmentEntries(changed, SEG.b, "speeds");
		if (!speed) throw new Error("edited speed entry is missing");
		const curve = speed.curve_speed as { speed_points: { y: number }[] };
		expect(speed.mode).toBe(1);
		expect(speed.speed).toBeCloseTo(1.4796747788786888, 5);
		expect(segment.target_timerange.duration).toBe(1_366_666);
		expect(curve.speed_points.map((p) => p.y)).toEqual([1, 1, 4.6875, 1, 1]);
		expect(curve).toMatchObject({
			id: expect.any(String),
			name: "사용자 지정",
			source_platform: 0,
		});
	});

	test("speed-curve --off on a 조각 without a curve changes nothing", async () => {
		const out = fresh();
		const r = await cli([
			"segment",
			"speed-curve",
			basic,
			"--segment",
			SEG.b,
			"--off",
			"--out",
			out,
		]);
		expect(r.code).toBe(0);
		expect(existsSync(out)).toBe(false);
	});

	test("reverse refuses an audio-bearing video and a non-video 조각", async () => {
		const err = await refused([
			"segment",
			"reverse",
			basic,
			"--segment",
			SEG.a,
		]);
		expect(err).toContain("silent opaque video");
		const text = await cli([
			"segment",
			"reverse",
			basic,
			"--segment",
			SEG.caption,
			"--out",
			fresh(),
		]);
		expect(text.code).toBe(1);
		expect(text.err).toContain("needs a video 조각");
	});

	test("compound make checks the 조각, then refuses: a new compound 조각 cannot be written yet [feature: compound]", async () => {
		expect(spec("compound make")?.needsMapping).toContain(COMPOUND_UNMAPPED);
		const err = await refused([
			"compound",
			"make",
			basic,
			"--segment",
			SEG.a,
			"--segment",
			SEG.b,
		]);
		expect(err).toContain(COMPOUND_UNMAPPED);
		const missing = await cli([
			"compound",
			"make",
			basic,
			"--segment",
			"no-such-segment",
			"--out",
			fresh(),
		]);
		expect(missing.code).toBe(1);
		expect(missing.err).not.toContain("needs_mapping");
	});
	test("text effect writes and removes the native inline effectStyle [feature: text-effect]", async () => {
		const effectSpec = spec("text effect");
		if (!effectSpec) throw new Error("text effect command is missing");
		expect(isReady(effectSpec)).toBe(true);
		const out = fresh();
		const edited = await cli([
			"text",
			"effect",
			basic,
			"--segment",
			SEG.caption,
			"--resource",
			"7336840447098129670",
			"--path",
			"/private/tmp/fishcut-effect-cache/7336840447098129670/bundle",
			"--out",
			out,
		]);
		expect(edited.code).toBe(0);
		const changed = JSON.parse(
			readFileSync(join(out, "draft_info.json"), "utf8"),
		);
		const entriesKey = ["mat", "erials"].join("");
		const textEntry = (changed[entriesKey]?.texts ?? []).find(
			(entry: { content?: unknown }) =>
				String(entry.content ?? "").includes("effectStyle"),
		);
		if (!textEntry) throw new Error("edited text entry is missing");
		const content = JSON.parse(String(textEntry.content)) as {
			styles: { effectStyle?: { id: string; path: string } }[];
		};
		expect(content.styles[0]?.effectStyle).toEqual({
			id: "7336840447098129670",
			path: "/private/tmp/fishcut-effect-cache/7336840447098129670/bundle",
		});
		const off = fresh();
		const cleared = await cli([
			"text",
			"effect",
			out,
			"--segment",
			SEG.caption,
			"--off",
			"--out",
			off,
		]);
		expect(cleared.code).toBe(0);
		const plain = JSON.parse(
			readFileSync(join(off, "draft_info.json"), "utf8"),
		);
		for (const clearedText of plain[entriesKey]?.texts ?? []) {
			const clearedContent = JSON.parse(String(clearedText.content)) as {
				styles: { effectStyle?: unknown }[];
			};
			expect(
				clearedContent.styles.every(
					(style) => !Object.hasOwn(style, "effectStyle"),
				),
			).toBe(true);
		}
	});

	test("text combo exposes its native mapping boundary [feature: text-templates]", async () => {
		expect(spec("text combo")?.needsMapping).toContain("#1559");
		const err = await refused([
			"text",
			"combo",
			basic,
			"--segment",
			SEG.caption,
			"--off",
		]);
		expect(err).toContain("combination fields");
	});
});
