// `capcut filter-track add` (an adjustment layer) on a synthetic draft, with a made-up filter folder standing in for
// CapCut's effect cache (nothing of CapCut's is read or copied). The written draft is shown again, planned (the layer
// must come out as an adjustment draw op over everything under it) and round-tripped. Tests that prove a feature-table
// row carry `[feature: <id>]` (AC-4 reads the names).
import "./capcut-edit-env.ts";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { draftToDocument } from "@fishcut/core/capcut/document";
import { readDraftFolder } from "@fishcut/core/capcut/draft-folder";
import { drawOrderOf } from "@fishcut/core/capcut/draft-sample";
import { syntheticDrafts } from "@fishcut/core/capcut/synthetic-drafts";
import { layoutBlock, Planner, type TextLayouter } from "@fishcut/core/planner";
import { roundTripAll } from "../src/capcut-roundtrip.ts";
import { run } from "../src/cli.ts";

const temp = mkdtempSync(join(tmpdir(), "capcut-filter-track-test-"));
let priorCacheRoots: string | undefined;
afterAll(() => {
	if (priorCacheRoots === undefined)
		delete process.env.FISHCUT_CAPCUT_CACHE_ROOTS;
	else process.env.FISHCUT_CAPCUT_CACHE_ROOTS = priorCacheRoots;
	rmSync(temp, { recursive: true, force: true });
});

const src = join(temp, "src");
for (const [rel, text] of Object.entries(syntheticDrafts())) {
	const file = join(src, rel);
	mkdirSync(join(file, ".."), { recursive: true });
	writeFileSync(file, text, "utf8");
}
const basic = join(src, "synthetic-basic");
// a made-up cache: <root>/Cache/effect/<id>/<bundle>/
const cacheRoot = join(temp, "Movies/CapCut/User Data");
mkdirSync(join(cacheRoot, "Cache/effect/1234567890/0123abcd"), {
	recursive: true,
});
beforeAll(() => {
	priorCacheRoots = process.env.FISHCUT_CAPCUT_CACHE_ROOTS;
	process.env.FISHCUT_CAPCUT_CACHE_ROOTS = cacheRoot;
});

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
/** Every glyph `size` px wide: the synthetic draft has a caption, and this test is not about text. */
const mono: TextLayouter = (r) =>
	layoutBlock(r, (t) => r.size * Array.from(t).length, {
		ascent: r.size * 0.95,
		descent: r.size * 0.24,
	});
const media = () => ({ rel: "media/x", sha256: "0".repeat(64) });

describe("filter-track add", () => {
	test("puts a filter over everything under it on a new filter track; the draft re-imports and plans it [feature: adjustment-layer]", async () => {
		const out = fresh("layer");
		const r = await cli([
			"filter-track",
			"add",
			basic,
			"--resource",
			"1234567890",
			"--at",
			"1s",
			"--duration",
			"2s",
			"--intensity",
			"60%",
			"--name",
			"Fake filter",
			"--out",
			out,
			"--json",
		]);
		expect(r.err).toBe("");
		expect(JSON.parse(r.out)).toMatchObject({ verified: true, mode: "new" });
		const { doc } = draftToDocument(readDraftFolder(out), { media });
		const track = doc.tracks.at(-1);
		expect(track?.segments).toHaveLength(1);
		const seg = track?.segments[0];
		expect(seg).toMatchObject({
			kind: "adjustment",
			at_us: 1_000_000,
			duration_us: 2_000_000,
		});
		expect(seg?.props).toMatchObject({
			lut: "Cache/effect/1234567890/0123abcd",
			lut_intensity: 0.6,
		});
		// it draws above every picture of the draft, and only while it lasts
		const planner = new Planner(doc, { text: mono });
		const at = (us: number) => planner.frame(Math.round((us / 1e6) * 30)).ops;
		const during = at(1_500_000);
		const layer = during.find((op) => op.kind === "adjust-layer");
		expect(layer).toMatchObject({ kind: "adjust-layer" });
		if (layer?.kind === "adjust-layer")
			expect(layer.adjust).toEqual({
				lut: { path: "Cache/effect/1234567890/0123abcd", intensity: 0.6 },
			});
		expect(during.at(-1)?.kind).toBe("adjust-layer");
		expect(at(500_000).some((op) => op.kind === "adjust-layer")).toBe(false);
		expect(at(3_500_000).some((op) => op.kind === "adjust-layer")).toBe(false);
		// the draft: a filter track last, the entry of CapCut's filter shape
		const listed = drawOrderOf(
			readFileSync(join(out, "draft_info.json"), "utf8"),
		);
		expect(listed.at(-1)?.type).toBe("filter");
		// 10002: the synthetic draft has a filter track already
		expect(listed.at(-1)?.renderIndex).toEqual([10002]);
		// round trip of the written draft
		const dir = fresh("rt");
		mkdirSync(dir);
		symlinkSync(out, join(dir, "d"));
		expect(roundTripAll(dir, "core")).toMatchObject({
			drafts: 1,
			changed: 0,
			lostFields: 0,
			errors: 0,
		});
		// two layers: the second one draws over the first
		const two = fresh("two");
		await cli([
			"filter-track",
			"add",
			out,
			"--resource",
			"1234567890",
			"--at",
			"0s",
			"--duration",
			"5s",
			"--out",
			two,
		]);
		const both = draftToDocument(readDraftFolder(two), { media }).doc;
		const ops = new Planner(both, { text: mono })
			.frame(45)
			.ops.filter((o) => o.kind === "adjust-layer");
		expect(ops).toHaveLength(2);
	});

	test("a filter that is not in the cache, a missing flag and a bad intensity are refused", async () => {
		const t = (flags: string[]) =>
			cli(["filter-track", "add", basic, ...flags, "--out", fresh("bad")]);
		expect(
			(await t(["--resource", "999", "--at", "0s", "--duration", "1s"])).err,
		).toContain("not in this Mac's CapCut effect cache");
		expect((await t(["--at", "0s", "--duration", "1s"])).err).toContain(
			"--resource",
		);
		expect((await t(["--resource", "1234567890", "--at", "0s"])).err).toContain(
			"--duration",
		);
		expect(
			(await t(["--resource", "../x", "--at", "0s", "--duration", "1s"])).err,
		).toContain("not in this Mac's");
	});
});
