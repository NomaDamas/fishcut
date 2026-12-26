// `capcut text|caption|sticker` commands on a synthetic draft (all values plainly fake). Tests that prove a
// feature-table row carry `[feature: <id>]` in their names (AC-4 reads the names).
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
import { entriesOf } from "@fishcut/core/capcut/entries";
import { syntheticDrafts } from "@fishcut/core/capcut/synthetic-drafts";
import { parseContent } from "@fishcut/core/capcut/text";
import { run } from "../src/cli.ts";

const temp = mkdtempSync(join(tmpdir(), "capcut-text-cli-test-"));
afterAll(() => rmSync(temp, { recursive: true, force: true }));
const src = join(temp, "src");
for (const [rel, text] of Object.entries(syntheticDrafts())) {
	const file = join(src, rel);
	mkdirSync(join(file, ".."), { recursive: true });
	writeFileSync(file, text, "utf8");
}
const basic = join(src, "synthetic-basic");
const sticker = join(temp, "fake-sticker.png");
// a 2x3 PNG header (signature + IHDR) is all the size reader needs; the pixels are plainly fake
writeFileSync(
	sticker,
	Buffer.concat([
		Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
		Buffer.from([0, 0, 0, 13]),
		Buffer.from("IHDR"),
		Buffer.from([0, 0, 0, 2, 0, 0, 0, 3, 8, 6, 0, 0, 0]),
		Buffer.from("fake pixels of a sticker image"),
	]),
);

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
const fresh = (l: string) => join(temp, `${l}-${n++}`);
interface Shown {
	tracks: {
		id: string;
		type: string;
		segments: {
			id: string;
			kind: string;
			at_us: number;
			duration_us: number;
			text?: string;
		}[];
	}[];
}
const show = async (d: string) =>
	JSON.parse((await cli(["show", d, "--json"])).out) as Shown;
const entries = (d: string, list: string) =>
	entriesOf(JSON.parse(readFileSync(join(d, "draft_info.json"), "utf8")), list);

async function withText(
	kind: "text" | "caption",
	extra: string[] = [],
): Promise<{ draft: string; segment: string }> {
	const out = fresh(kind);
	const r = await cli([
		`${kind}`,
		"add",
		basic,
		"--text",
		"Fake words",
		"--at",
		"1s",
		"--duration",
		"2s",
		...extra,
		"--out",
		out,
		"--json",
	]);
	expect(r.err).toBe("");
	const added = (await show(out)).tracks
		.flatMap((t) => t.segments)
		.find((s) => s.text === "Fake words");
	expect(added).toBeDefined();
	return { draft: out, segment: (added as { id: string }).id };
}

describe("text", () => {
	test("add: a text 조각 on a new text track at the given time; the source draft is untouched [feature: text-basic]", async () => {
		const before = (await show(basic)).tracks.length;
		const out = fresh("add");
		const r = await cli([
			"text",
			"add",
			basic,
			"--text",
			"Fake words",
			"--at",
			"1s",
			"--duration",
			"2s",
			"--size",
			"12",
			"--color",
			"#FF0000",
			"--out",
			out,
			"--json",
		]);
		expect(r.err).toBe("");
		expect(JSON.parse(r.out)).toMatchObject({ verified: true, mode: "new" });
		const shown = await show(out);
		expect(shown.tracks.length).toBe(before + 1);
		const seg = shown.tracks
			.flatMap((t) => t.segments)
			.find((s) => s.text === "Fake words");
		expect(seg).toMatchObject({
			kind: "text",
			at_us: 1_000_000,
			duration_us: 2_000_000,
		});
		const mat = entries(out, "texts").find((m) =>
			(m.content as string).includes("Fake words"),
		);
		expect(mat?.font_size).toBe(12);
		expect(mat?.text_color).toBe("#ff0000");
		expect((await show(basic)).tracks.length).toBe(before);
	});

	test("add --y is CapCut's value (up is +): the draft holds it as given and show --json reads it back with y down (#1507) [feature: text-basic]", async () => {
		const out = fresh("add-y");
		const r = await cli([
			"text",
			"add",
			basic,
			"--text",
			"Fake words",
			"--at",
			"1s",
			"--duration",
			"2s",
			"--x",
			"0.25",
			"--y",
			"0.5",
			"--out",
			out,
			"--json",
		]);
		expect(r.err).toBe("");
		const raw = JSON.parse(
			readFileSync(join(out, "draft_info.json"), "utf8"),
		) as {
			tracks: {
				type: string;
				segments: { clip: { transform: { x: number; y: number } } }[];
			}[];
		};
		// CapCut's own field: the 조각 sits in the upper half, so y is positive
		const written = raw.tracks.filter((t) => t.type === "text").at(-1);
		expect(written?.segments[0]?.clip.transform).toEqual({ x: 0.25, y: 0.5 });
		// capcut show --json (and the change lines of a write) give the core's value, where down is +
		const shown = JSON.parse((await cli(["show", out, "--json"])).out) as {
			tracks: {
				segments: { text?: string; props?: { x: number; y: number } }[];
			}[];
		};
		const seg = shown.tracks
			.flatMap((t) => t.segments)
			.find((s) => s.text === "Fake words");
		expect(seg?.props).toMatchObject({ x: 0.25, y: -0.5 });
	});

	test("add --track: a free time goes on that text track; a busy one is refused with the 조각 it overlaps, and --track new makes a track (#1521) [feature: text-basic]", async () => {
		const tracks = (await show(basic)).tracks;
		const named = tracks.find((t) => t.segments.some((x) => x.kind === "text"));
		if (!named) throw new Error("the synthetic draft has a text track");
		const busy = named.segments[0] as {
			id: string;
			at_us: number;
			duration_us: number;
		};
		const end = Math.max(...named.segments.map((x) => x.at_us + x.duration_us));
		const add = async (atUs: number, label: string) => {
			const out = fresh(label);
			const r = await cli([
				"text",
				"add",
				basic,
				"--text",
				`Fake ${label}`,
				"--at",
				`${atUs}us`,
				"--duration",
				"1s",
				"--track",
				named.id,
				"--out",
				out,
				"--json",
			]);
			if (r.code !== 0) return r;
			expect(r.err).toBe("");
			// the new track draws where CapCut draws it: no Fishcut-only layer in fishcut.json (#1370)
			expect(
				(JSON.parse(r.out) as { warnings: string[] }).warnings.join(" "),
			).not.toContain("fishcut.json");
			return show(out);
		};
		// after the last 조각 of the track: it goes on the named track
		const free = (await add(end, "free")) as Shown;
		expect(free.tracks).toHaveLength(tracks.length);
		expect(
			free.tracks.find((t) => t.id === named.id)?.segments.map((x) => x.text),
		).toContain("Fake free");
		// on a 조각 of the track: the named track refuses and names the 조각 and the overlap (#1521); the track stays as it was
		const taken = await add(busy.at_us, "busy");
		expect("tracks" in taken).toBe(false);
		const refused = taken as { code: number; out: string; err: string };
		expect(refused.code).toBe(1);
		expect(refused.out + refused.err).toContain(busy.id);
		expect(refused.out + refused.err).toContain("overlaps");
	});

	test("style: size, colour, outline, box and shadow reach the draft and show on a re-import [feature: text-basic]", async () => {
		const { draft, segment } = await withText("text");
		const out = fresh("style");
		const r = await cli([
			"text",
			"style",
			draft,
			"--segment",
			segment,
			"--size",
			"20",
			"--color",
			"#00FF00",
			"--outline-color",
			"#000000",
			"--background",
			"#112233",
			"--shadow",
			"#000000",
			"--align",
			"left",
			"--out",
			out,
			"--json",
		]);
		expect(r.err).toBe("");
		expect(JSON.parse(r.out)).toMatchObject({ verified: true });
		const mat = entries(out, "texts").find((m) =>
			(m.content as string).includes("Fake words"),
		) as Record<string, unknown>;
		expect(mat.font_size).toBe(20);
		expect(mat.check_flag).toBe(7 + 8 + 16 + 32);
		expect(mat.alignment).toBe(0);
		const content = parseContent(mat.content) as unknown as {
			styles: { size: number; strokes: unknown[] }[];
		};
		expect(content.styles[0]?.size).toBe(20);
		expect(content.styles[0]?.strokes).toHaveLength(1);
	});

	test("style refuses a 조각 that is not a text and a call with no style flag [feature: text-basic]", async () => {
		const shown = await show(basic);
		const video = shown.tracks
			.flatMap((t) => t.segments)
			.find((s) => s.kind !== "text") as { id: string };
		const a = await cli([
			"text",
			"style",
			basic,
			"--segment",
			video.id,
			"--size",
			"9",
			"--out",
			fresh("no"),
		]);
		expect(a.code).not.toBe(0);
		const { draft, segment } = await withText("text");
		const b = await cli([
			"text",
			"style",
			draft,
			"--segment",
			segment,
			"--out",
			fresh("no"),
		]);
		expect(b.code).not.toBe(0);
		expect(b.err + b.out).toContain("at least one style flag");
	});

	test("font: the font path reaches the entry and every style range [feature: text-font]", async () => {
		const { draft, segment } = await withText("text");
		const out = fresh("font");
		const r = await cli([
			"text",
			"font",
			draft,
			"--segment",
			segment,
			"--font",
			"/fake/fonts/Fake-Black.otf",
			"--out",
			out,
			"--json",
		]);
		expect(r.err).toBe("");
		const mat = entries(out, "texts").find((m) =>
			(m.content as string).includes("Fake words"),
		) as Record<string, unknown>;
		expect(mat.font_path).toBe("/fake/fonts/Fake-Black.otf");
		expect(
			(
				parseContent(mat.content) as unknown as {
					styles: { font: { path: string } }[];
				}
			).styles[0]?.font.path,
		).toBe("/fake/fonts/Fake-Black.otf");
	});
});

describe("caption", () => {
	test("add: a caption 조각 with the caption box, low on the picture [feature: caption]", async () => {
		const { draft } = await withText("caption");
		const mat = entries(draft, "texts").find((m) =>
			(m.content as string).includes("Fake words"),
		) as Record<string, unknown>;
		expect(mat).toMatchObject({
			type: "subtitle",
			check_flag: 23,
			background_style: 1,
		});
		const raw = JSON.parse(
			readFileSync(join(draft, "draft_info.json"), "utf8"),
		) as {
			tracks: {
				type: string;
				segments: { clip: { transform: { y: number } } }[];
			}[];
		};
		const t = raw.tracks.filter((x) => x.type === "text").at(-1);
		expect(t?.segments[0]?.clip.transform.y).toBeCloseTo(-0.73, 9);
	});

	test("style: the caption's box and size change like a text's [feature: caption]", async () => {
		const { draft, segment } = await withText("caption");
		const out = fresh("capstyle");
		const r = await cli([
			"caption",
			"style",
			draft,
			"--segment",
			segment,
			"--size",
			"8",
			"--background",
			"none",
			"--out",
			out,
		]);
		expect(r.err).toBe("");
		const mat = entries(out, "texts").find((m) =>
			(m.content as string).includes("Fake words"),
		) as Record<string, unknown>;
		expect(mat.font_size).toBe(8);
		expect(mat.background_style).toBe(0);
		expect(mat.check_flag).toBe(7);
	});
});

describe("sticker", () => {
	test("add: a sticker 조각 whose image is copied into the draft [feature: sticker]", async () => {
		const out = fresh("sticker");
		const r = await cli([
			"sticker",
			"add",
			basic,
			"--image",
			sticker,
			"--at",
			"0s",
			"--duration",
			"2s",
			"--out",
			out,
			"--json",
		]);
		expect(r.err).toBe("");
		expect(JSON.parse(r.out)).toMatchObject({ mode: "new" });
		const entry = entries(out, "stickers").find((m) =>
			String(m.path).includes("fishcut-stickers"),
		) as Record<string, unknown>;
		const copied = readdirSync(join(out, "Resources/fishcut-stickers"));
		expect(copied).toHaveLength(1);
		expect(entry.path).toBe(
			join(out, "Resources/fishcut-stickers", copied[0] as string),
		);
		expect(existsSync(entry.path as string)).toBe(true);
		expect((await show(basic)).tracks.some((t) => t.type === "sticker")).toBe(
			false,
		);
	});

	test("add --y is CapCut's value (up is +), like text add (#1507) [feature: sticker]", async () => {
		const out = fresh("sticker-y");
		const r = await cli([
			"sticker",
			"add",
			basic,
			"--image",
			sticker,
			"--at",
			"0s",
			"--duration",
			"2s",
			"--y",
			"0.5",
			"--out",
			out,
			"--json",
		]);
		expect(r.err).toBe("");
		const raw = JSON.parse(
			readFileSync(join(out, "draft_info.json"), "utf8"),
		) as {
			tracks: {
				type: string;
				segments: { clip: { transform: { y: number } } }[];
			}[];
		};
		const written = raw.tracks.filter((t) => t.type === "sticker").at(-1);
		expect(written?.segments[0]?.clip.transform.y).toBe(0.5);
	});

	test("add refuses a missing file, a bad extension and a missing time [feature: sticker]", async () => {
		const bad = join(temp, "x.txt");
		writeFileSync(bad, "x");
		for (const args of [
			["--image", join(temp, "nope.png"), "--at", "0s", "--duration", "1s"],
			["--image", bad, "--at", "0s", "--duration", "1s"],
			["--image", sticker, "--duration", "1s"],
		]) {
			const r = await cli([
				"sticker",
				"add",
				basic,
				...args,
				"--out",
				fresh("no"),
			]);
			expect(r.code).not.toBe(0);
		}
	});
});
