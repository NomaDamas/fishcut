// A draft CapCut 9.9.0 saved (`new_version` 195.0.0, #1881): show, resources and an edit with `--out`. The draft is the
// synthetic basic one with the 9.9.0 version fields, the entry 9.9.0 writes for every sticker (enabled, no trackers) and a
// field of a later CapCut; every value is plainly fake.
import "./capcut-edit-env.ts";
import { afterAll, describe, expect, test } from "bun:test";
import {
	cpSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { draftToDocument } from "@fishcut/core/capcut/document";
import { readDraftFolder } from "@fishcut/core/capcut/draft-folder";
import {
	SAVED_BY_990,
	savedBy990,
	syntheticDrafts,
} from "@fishcut/core/capcut/synthetic-drafts";
import { proofMedia } from "../src/capcut-roundtrip.ts";
import { run } from "../src/cli.ts";

const temp = mkdtempSync(join(tmpdir(), "capcut-draft-195-test-"));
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

const STICKER = "5EED0010-0000-4000-8000-000000000004";
const CAPTION = "5EED0010-0000-4000-8000-000000000003";
const {
	trackingId: TRACKING_ID,
	tracking: TRACKING,
	unknown: UNKNOWN,
} = SAVED_BY_990;

/** The synthetic basic draft as CapCut 9.9.0 would have saved it: the root copy and the timeline stay byte copies. */
function draftSavedBy990(dir: string): string {
	cpSync(join(src, "synthetic-basic"), dir, { recursive: true });
	const files = [
		"draft_info.json",
		...readdirSync(join(dir, "Timelines"))
			.filter((t) => t !== "project.json")
			.map((t) => `Timelines/${t}/draft_info.json`),
	];
	for (const f of files)
		writeFileSync(
			join(dir, f),
			savedBy990(readFileSync(join(dir, f), "utf8"), STICKER),
			"utf8",
		);
	return dir;
}
const draft195 = draftSavedBy990(join(temp, "saved-by-9.9.0"));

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
interface Info {
	tracks: {
		segments: { id: string; target_timerange: { start: number } }[];
	}[];
}
const timelineOf = (dir: string) =>
	readdirSync(join(dir, "Timelines")).find((t) => t !== "project.json") ?? "";
const read = (dir: string, rel: string) => readFileSync(join(dir, rel), "utf8");

describe("a draft saved by CapCut 9.9.0 (new_version 195.0.0)", () => {
	test("show reads it instead of refusing it for its version", async () => {
		const r = await cli(["show", draft195, "--json"]);
		expect(r.err).toBe("");
		expect(r.code).toBe(0);
		const shown = JSON.parse(r.out) as {
			tracks: { segments: { id: string }[] }[];
		};
		const ids = shown.tracks.flatMap((t) => t.segments.map((s) => s.id));
		expect(ids).toContain(STICKER);
		expect(ids).toContain(CAPTION);
	});

	test("resources: the sticker's enabled entry with no tracker is nothing to draw, not a motion tracking the render misses", async () => {
		const r = await cli(["resources", draft195, "--json"]);
		expect(r.err).toBe("");
		expect(r.code).toBe(0);
		const { records } = JSON.parse(r.out) as {
			records: { id: string; class: string; feature: string; reason: string }[];
		};
		const tracking = records.filter((x) => x.feature === "motion-tracking");
		expect(tracking).toHaveLength(1);
		expect(tracking[0]).toMatchObject({
			id: TRACKING_ID,
			class: "rendered",
			reason: "no tracker: nothing to draw",
		});
	});

	test("import reads it and reports no motion tracking as undrawn for the sticker", () => {
		const { report } = draftToDocument(readDraftFolder(draft195), {
			media: proofMedia,
		});
		expect(report.segments).toBeGreaterThan(0);
		expect(report.undrawn.filter((u) => u.what.includes("tracking"))).toEqual(
			[],
		);
	});

	test("an edit with --out keeps new_version, the entry and the unknown field byte for byte, and changes only what was edited", async () => {
		const before = {
			root: read(draft195, "draft_info.json"),
			timeline: read(
				draft195,
				`Timelines/${timelineOf(draft195)}/draft_info.json`,
			),
		};
		const out = join(temp, "edited");
		const r = await cli([
			"segment",
			"move",
			draft195,
			"--segment",
			STICKER,
			"--at",
			"2s",
			"--out",
			out,
		]);
		expect(r.err).toBe("");
		expect(r.code).toBe(0);
		// the source stays as it was
		expect(read(draft195, "draft_info.json")).toBe(before.root);
		const after = read(out, "draft_info.json");
		expect(read(out, `Timelines/${timelineOf(out)}/draft_info.json`)).toBe(
			after,
		);
		expect(after).toContain('"new_version":"195.0.0"');
		expect(after).toContain(UNKNOWN);
		expect(after).toContain(TRACKING);
		// the sticker's `target_timerange.start` is the one value that differs
		const was = JSON.parse(before.root) as Info;
		const now = JSON.parse(after) as Info;
		const sticker = (info: Info) => {
			const seg = info.tracks
				.flatMap((t) => t.segments)
				.find((x) => x.id === STICKER);
			if (!seg) throw new Error("no sticker segment");
			return seg;
		};
		expect(sticker(now).target_timerange.start).toBe(2_000_000);
		sticker(now).target_timerange.start = sticker(was).target_timerange.start;
		expect(now).toEqual(was);
	});
});
