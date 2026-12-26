// Keyframes and animations of a text 조각 on the synthetic draft (all values plainly fake). A text has no source
// range: its keyframe times are 조각 times. Tests that prove a feature-table row carry `[feature: <id>]`.
import "./capcut-edit-env.ts";
import { afterAll, describe, expect, test } from "bun:test";
import {
	cpSync,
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
import { ANIMATION_LIST } from "@fishcut/core/capcut/document";
import { attachEntry, entriesOf } from "@fishcut/core/capcut/entries";
import { syntheticDrafts } from "@fishcut/core/capcut/synthetic-drafts";
import { run } from "../src/cli.ts";

const temp = mkdtempSync(join(tmpdir(), "capcut-text-motion-test-"));
afterAll(() => rmSync(temp, { recursive: true, force: true }));
const src = join(temp, "src");
for (const [rel, text] of Object.entries(syntheticDrafts())) {
	const file = join(src, rel);
	mkdirSync(join(file, ".."), { recursive: true });
	writeFileSync(
		file,
		text.replaceAll("/synthetic-media", join(temp, "m")),
		"utf8",
	);
}
const basic = join(src, "synthetic-basic");
const ANIM_ENTRY = "5EED0090-0000-4000-8000-0000000000A1";
const TEXT_SEG = "5EED0010-0000-4000-8000-000000000003";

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
async function edit(draft: string, args: string[]): Promise<string> {
	const out = join(temp, `out-${n++}`);
	const [group, verb, ...rest] = args;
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
const segmentOf = (dir: string) => {
	const j = JSON.parse(readFileSync(join(dir, "draft_info.json"), "utf8"));
	for (const t of j.tracks)
		for (const s of t.segments) if (s.id === TEXT_SEG) return s;
	throw new Error("no text segment");
};

describe("text keyframes", () => {
	test("keyframe add on a text writes common_keyframes in 조각 time, and a second one keeps the first [feature: keyframe]", async () => {
		const out = await edit(basic, [
			"keyframe",
			"add",
			"--segment",
			TEXT_SEG,
			"--prop",
			"x",
			"--at",
			"500ms",
			"--value",
			"0.2",
		]);
		const seg = segmentOf(out);
		expect(seg.source_timerange).toBeNull();
		const x = seg.common_keyframes.find(
			(e: { property_type: string }) => e.property_type === "KFTypePositionX",
		);
		expect(
			x.keyframe_list.map((k: { time_offset: number; values: number[] }) => [
				k.time_offset,
				k.values[0],
			]),
		).toEqual([[500000, 0.2]]);
		const twice = await edit(out, [
			"keyframe",
			"add",
			"--segment",
			TEXT_SEG,
			"--prop",
			"opacity",
			"--at",
			"1s",
			"--value",
			"50%",
		]);
		const seg2 = segmentOf(twice);
		expect(
			seg2.common_keyframes
				.map((e: { property_type: string }) => e.property_type)
				.sort(),
		).toEqual(["KFTypeAlpha", "KFTypePositionX"]);
		// the first keyframe entry stays as it was written
		expect(
			seg2.common_keyframes.find(
				(e: { property_type: string }) => e.property_type === "KFTypePositionX",
			),
		).toEqual(x);
		// the text entry and the rest of the segment are untouched
		const j = JSON.parse(readFileSync(join(twice, "draft_info.json"), "utf8"));
		const base = JSON.parse(
			readFileSync(join(basic, "draft_info.json"), "utf8"),
		);
		expect(entriesOf(j, "texts")).toEqual(entriesOf(base, "texts"));
	});

	test("a text with keyframes comes back unchanged through import and write [feature: keyframe]", async () => {
		const withKf = await edit(basic, [
			"keyframe",
			"add",
			"--segment",
			TEXT_SEG,
			"--prop",
			"scale",
			"--at",
			"1s",
			"--value",
			"1.5",
		]);
		const project = join(temp, `p-${n++}`);
		const r = await cli(["import", withKf, "--out", project]);
		expect(r.err).toBe("");
		const doc = JSON.parse(
			readFileSync(join(project, "document.json"), "utf8"),
		);
		const seg = doc.tracks
			.flatMap(
				(t: {
					segments: {
						id: string;
						keyframes?: Record<string, { at_us: number; value: number }[]>;
					}[];
				}) => t.segments,
			)
			.find((s: { id: string }) => s.id === TEXT_SEG);
		expect(
			seg.keyframes.scale_x.map((k: { at_us: number; value: number }) => [
				k.at_us,
				k.value,
			]),
		).toEqual([[1000000, 1.5]]);
		const out = join(temp, `w-${n++}`, "fishcut-test-text-motion");
		await cli(["write", project, "--out", out]);
		expect(segmentOf(out)).toEqual(segmentOf(withKf));
	});
});

describe("text animations", () => {
	/** The basic draft with the text 조각 owning a CapCut fade-in entry and one of an id the core does not draw. */
	function withAnimation(animations: object[]): string {
		const dir = join(temp, `anim-${n++}`);
		cpSync(basic, dir, { recursive: true });
		const files = ["draft_info.json"];
		for (const d of existsSync(join(dir, "Timelines"))
			? readdirSync(join(dir, "Timelines"))
			: []) {
			const f = join("Timelines", d, "draft_info.json");
			if (existsSync(join(dir, f))) files.push(f);
		}
		for (const rel of files) {
			const p = join(dir, rel);
			const j = JSON.parse(readFileSync(p, "utf8"));
			attachEntry(j, TEXT_SEG, ANIMATION_LIST, {
				id: ANIM_ENTRY,
				type: "sticker_animation",
				animations,
			});
			writeFileSync(p, JSON.stringify(j), "utf8");
		}
		return dir;
	}
	// a fake CapCut cache with an empty bundle folder: an animation is drawn only from a bundle there
	const cacheRoot = join(temp, "fake-cache", "User Data");
	const bundle = join(
		cacheRoot,
		"Cache/effect/6798320778182922760/fake-bundle-folder",
	);
	mkdirSync(bundle, { recursive: true });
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
	const fade = {
		path: bundle,
		id: "5EED0090-0000-4000-8000-0000000000A2",
		type: "in",
		name: "fake fade",
		resource_id: "6798320778182922760",
		start: 0,
		duration: 400000,
	};
	const unknown = {
		id: "5EED0090-0000-4000-8000-0000000000A3",
		type: "loop",
		name: "fake loop",
		resource_id: "fake-text-loop",
		start: 0,
		duration: 1000000,
	};

	test("a text's fade-in is read as the core animation and the draft comes back unchanged [feature: animation-in]", async () => {
		const draft = withAnimation([fade, unknown]);
		const project = join(temp, `p-${n++}`);
		const r = await withCache(() => cli(["import", draft, "--out", project]));
		expect(r.err).toBe("");
		const doc = JSON.parse(
			readFileSync(join(project, "document.json"), "utf8"),
		);
		const seg = doc.tracks
			.flatMap(
				(t: { segments: { id: string; props: Record<string, unknown> }[] }) =>
					t.segments,
			)
			.find((x: { id: string }) => x.id === TEXT_SEG);
		expect(seg.props.animation_in).toBe("fade_linear");
		expect(seg.props.animation_in_us).toBe(400000);
		const out = join(temp, `w-${n++}`, "fishcut-test-text-anim");
		await withCache(() => cli(["write", project, "--out", out]));
		expect(segmentOf(out)).toEqual(segmentOf(draft));
		const j = JSON.parse(readFileSync(join(out, "draft_info.json"), "utf8"));
		const entry = entriesOf(j, ANIMATION_LIST).find(
			(e) => e.id === ANIM_ENTRY,
		) as { animations: { resource_id: string }[] };
		expect(
			entry.animations.map((a: { resource_id: string }) => a.resource_id),
		).toEqual(["6798320778182922760", "fake-text-loop"]);
	});

	test("a text animation CapCut cannot make is refused and writes nothing: the fade-out's CapCut name is not known (#1441 writes only named, cached ones)", async () => {
		const draft = withAnimation([fade]);
		const out = join(temp, `out-${n++}`);
		const r = await withCache(() =>
			cli([
				"animation",
				"set",
				draft,
				"--segment",
				TEXT_SEG,
				"--slot",
				"out",
				"--preset",
				"fade_linear",
				"--out",
				out,
			]),
		);
		expect(r.code).not.toBe(0);
		expect(r.err).toContain("is not known, so it is not made new");
		expect(existsSync(out)).toBe(false);
	});
});
