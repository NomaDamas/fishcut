// Writing a colour-look edit touches only the entries whose own core values changed; every other entry keeps its
// bytes (codec review H1-H3): an entry the reader cannot draw (a table outside User Data, a mask shape it has no name
// for), a disabled group, a mask value the import clamped, and the strength of a filter-track entry. Plainly fake drafts.
import { afterAll, describe, expect, test } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDefaultCommands } from "../commands/builtin.ts";
import { CommandRunner } from "../commands/index.ts";
import type { VideoDocument } from "../document/index.ts";
import { createDefaultKinds } from "../kinds/index.ts";
import { documentToDraft, draftToDocument } from "./document.ts";
import { readDraftFolder, writeDraftFolder } from "./draft/draft-folder.ts";
import { newAdjustEntry } from "./look.ts";
import { emptyNamespace, NAMESPACE_FILE } from "./namespace.ts";
import { SYNTHETIC_MEDIA, writeSyntheticDrafts } from "./synthetic-drafts.ts";

const kinds = createDefaultKinds();
const runner = new CommandRunner(kinds, createDefaultCommands());
const temp = mkdtempSync(join(tmpdir(), "capcut-look-write-test-"));
afterAll(() => rmSync(temp, { recursive: true, force: true }));
writeSyntheticDrafts(join(temp, "src"));
const media = (r: { path: string }) =>
	r.path.startsWith(`${SYNTHETIC_MEDIA}/`)
		? { rel: `media/${r.path.split("/").pop()}`, sha256: "a".repeat(64) }
		: undefined;
const SEG_A = "5EED0010-0000-4000-8000-000000000001";
// biome-ignore lint/suspicious/noExplicitAny: a draft's JSON, whatever shape the test makes
type Info = any;
let n = 0;
function variant(mut: (j: Info) => void): string {
	const dir = join(temp, `v-${n++}`);
	const src = join(temp, "src/synthetic-basic");
	for (const rel of [
		"draft_info.json",
		"Timelines/5EED0002-0000-4000-8000-000000000001/draft_info.json",
	]) {
		const j = JSON.parse(readFileSync(join(src, rel), "utf8"));
		mut(j);
		mkdirSync(join(dir, rel, ".."), { recursive: true });
		writeFileSync(join(dir, rel), JSON.stringify(j));
	}
	for (const rel of [
		"draft_meta_info.json",
		"draft_virtual_store.json",
		"key_value.json",
		"timeline_layout.json",
		"Timelines/project.json",
	]) {
		mkdirSync(join(dir, rel, ".."), { recursive: true });
		writeFileSync(join(dir, rel), readFileSync(join(src, rel)));
	}
	return dir;
}
const segOf = (j: Info, id: string) =>
	j.tracks.flatMap((t: Info) => t.segments).find((s: Info) => s.id === id);
function load(dir: string) {
	const { doc } = draftToDocument(readDraftFolder(dir), { media });
	return JSON.parse(JSON.stringify(doc)) as VideoDocument;
}
function edit(doc: VideoDocument, type: string, props: Info): VideoDocument {
	const r = runner.apply(
		doc,
		{ type, params: { segment_id: SEG_A, props } },
		{ actor: "human" },
	);
	if (!r.ok) throw new Error(JSON.stringify(r.errors));
	return r.doc;
}
let w = 0;
function write(doc: VideoDocument, dir: string): Info {
	const to = join(temp, `out-${w++}`);
	writeDraftFolder(documentToDraft(doc, readDraftFolder(dir)), to);
	return JSON.parse(readFileSync(join(to, "draft_info.json"), "utf8"));
}
const add = (j: Info, list: string, e: Info) => {
	segOf(j, SEG_A).extra_material_refs.push(e.id);
	j.materials[list] = [...(j.materials[list] ?? []), e];
};
const BRIGHT = {
	...newAdjustEntry("brightness", 0.3),
	id: "5EEDAA00-0000-4000-8000-000000000002",
};
const MASK_ID = "5EEDAA00-0000-4000-8000-000000000001";
const rect = (config: Info) => ({
	id: MASK_ID,
	type: "mask",
	resource_type: "rectangle",
	config: {
		width: 0.5,
		height: 0.5,
		centerX: 0,
		centerY: 0,
		rotation: 0,
		feather: 0,
		roundCorner: 0,
		invert: false,
		...config,
	},
});
const find = (j: Info, list: string, id: string) =>
	(j.materials[list] ?? []).find((e: Info) => e.id === id);

test.each(["deleted-image", "5EED0020-0000-4000-8000-000000000001"])(
	"an unusable sidecar backdrop %s leaves its native video playable on import and re-export",
	(backdropAsset) => {
		const picture = "5EED0010-0000-4000-8000-000000000002";
		const dir = variant((info) => {
			const main = info.tracks[0];
			const clip = main.segments.pop();
			clip.future_native_field = { keep: true };
			info.tracks.push({
				...main,
				id: "5EED0050-0000-4000-8000-000000000099",
				flag: 1,
				segments: [clip],
			});
		});
		writeFileSync(
			join(dir, NAMESPACE_FILE),
			JSON.stringify({
				...emptyNamespace(),
				segments: {
					[picture]: {
						props: { backdrop: "image", backdrop_asset: backdropAsset },
					},
				},
			}),
		);
		const clipIn = (doc: VideoDocument) =>
			doc.tracks.flatMap((t) => t.segments).find((s) => s.id === picture);
		const doc = load(dir);
		const clip = clipIn(doc);
		expect(clip?.kind).toBe("video");
		expect(clip?.props.backdrop).toBe("image");
		expect(clip?.props).not.toHaveProperty("backdrop_asset");
		const donor = readDraftFolder(dir);
		const to = join(temp, `out-${w++}`);
		writeDraftFolder(documentToDraft(doc, donor), to);
		for (const name of ["draft_info.json", donor.timelinePath])
			expect(readFileSync(join(to, name))).toEqual(
				readFileSync(join(dir, name)),
			);
		expect(clipIn(load(to))).toEqual(clip);
		expect(
			JSON.parse(readFileSync(join(to, NAMESPACE_FILE), "utf8")).segments[
				picture
			].props,
		).not.toHaveProperty("backdrop_asset");
	},
);

// #1309 (f12c85560): editing one effect preserves unrelated mask fields, including values clamped on read.
test("brightness edits preserve every field of independently generated masks", () => {
	for (let i = 0; i < 12; i++) {
		const mask = rect({
			width: 10 ** -i,
			centerX: i / 20,
			future: { strength: i, enabled: i % 2 === 0 },
		});
		const dir = variant((j) => {
			add(j, "common_mask", mask);
			add(j, "effects", BRIGHT);
		});
		const brightness = (i - 6) / 10;
		const out = write(
			edit(load(dir), "segment.set_adjust", { brightness }),
			dir,
		);
		expect(find(out, "common_mask", MASK_ID)).toEqual(mask);
		expect(find(out, "effects", BRIGHT.id).value).toBeCloseTo(brightness);
	}
});

describe("a look edit leaves the entries it did not change as they were", () => {
	test("H1: a filter outside User Data and a mask shape the reader cannot draw stay when a 조정 changes", () => {
		const FILTER = {
			id: "5EEDAA00-0000-4000-8000-000000000003",
			type: "filter",
			name: "builtin",
			value: 0.8,
			path: "/Applications/CapCut.app/Contents/Resources/filter/abc",
		};
		const brush = {
			id: MASK_ID,
			type: "mask",
			resource_type: "brush",
			config: { width: 0.5, height: 0.5, centerX: 0, centerY: 0 },
		};
		const dir = variant((j) => {
			add(j, "effects", BRIGHT);
			add(j, "effects", FILTER);
			add(j, "common_mask", brush);
		});
		const out = write(
			edit(load(dir), "segment.set_adjust", { brightness: 0.5 }),
			dir,
		);
		expect(segOf(out, SEG_A).extra_material_refs).toEqual(
			expect.arrayContaining([FILTER.id, MASK_ID]),
		);
		expect(find(out, "effects", FILTER.id)).toEqual(FILTER);
		expect(find(out, "common_mask", MASK_ID)).toEqual(brush);
		expect(find(out, "effects", BRIGHT.id).value).toBe(0.5);
	});

	test("H2: a disabled 조정 keeps its stored value and a disabled HSL keeps its sliders", () => {
		const HSL = {
			id: "5EEDAA00-0000-4000-8000-00000000000A",
			type: "hsl",
			hsl_color_type: 1,
			hue: 40,
			saturation: -20,
			lightness: 10,
			path: "/fake/User Data/Cache/effect/1/2",
		};
		const adjustOff = variant((j) => {
			add(j, "effects", BRIGHT);
			add(j, "common_mask", rect({}));
			segOf(j, SEG_A).enable_adjust = false;
		});
		const a = write(
			edit(load(adjustOff), "segment.set_mask", { mask_feather: 0.3 }),
			adjustOff,
		);
		expect(find(a, "effects", BRIGHT.id).value).toBe(0.3);
		expect(segOf(a, SEG_A).enable_adjust).toBe(false);
		expect(find(a, "common_mask", MASK_ID).config.feather).toBe(0.3);
		const hslOff = variant((j) => {
			add(j, "effects", BRIGHT);
			add(j, "hsl", HSL);
			segOf(j, SEG_A).enable_hsl = false;
		});
		const h = write(
			edit(load(hslOff), "segment.set_adjust", { brightness: 0.5 }),
			hslOff,
		);
		expect(find(h, "hsl", HSL.id)).toEqual(HSL);
		expect(segOf(h, SEG_A).enable_hsl).toBe(false);
	});

	test("H2: a mask value the import clamped is not moved by an edit of another group, and only the changed config field is written", () => {
		const dir = variant((j) => {
			add(j, "effects", BRIGHT);
			add(j, "common_mask", rect({ centerX: 0.7, width: 0.00001 }));
		});
		const doc = load(dir);
		const other = write(
			edit(doc, "segment.set_adjust", { brightness: 0.5 }),
			dir,
		);
		expect(find(other, "common_mask", MASK_ID).config.centerX).toBe(0.7);
		expect(find(other, "common_mask", MASK_ID).config.width).toBe(0.00001);
		const own = write(
			edit(doc, "segment.set_mask", { mask_feather: 0.4 }),
			dir,
		);
		const cfg = find(own, "common_mask", MASK_ID).config;
		expect(cfg.feather).toBe(0.4);
		expect(cfg.centerX).toBe(0.7);
		expect(cfg.width).toBe(0.00001);
	});

	test("H2: switching a 조정 on makes the other stored values match the core, which shows only what it holds", () => {
		const CONTRAST = {
			...newAdjustEntry("contrast", 0.4),
			id: "5EEDAA00-0000-4000-8000-00000000000B",
		};
		const dir = variant((j) => {
			add(j, "effects", BRIGHT);
			add(j, "effects", CONTRAST);
			segOf(j, SEG_A).enable_adjust = false;
		});
		const out = write(
			edit(load(dir), "segment.set_adjust", { brightness: 0.6 }),
			dir,
		);
		expect(segOf(out, SEG_A).enable_adjust).toBe(true);
		expect(find(out, "effects", BRIGHT.id).value).toBe(0.6);
		expect(find(out, "effects", CONTRAST.id).value).toBe(0);
	});

	test("H3: a filter-track entry whose table the reader cannot find keeps its strength on an unchanged write", () => {
		const dir = variant((j) => {
			j.materials.effects.find((e: Info) => e.type === "filter").value = 0.8;
		});
		const doc = load(dir);
		const same = write(doc, dir);
		expect(
			same.materials.effects.find((e: Info) => e.type === "filter").value,
		).toBe(0.8);
		expect(JSON.stringify(same)).toBe(
			readFileSync(join(dir, "draft_info.json"), "utf8"),
		);
	});
});
