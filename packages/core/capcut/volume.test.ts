// A loud 조각 is drawn, not dropped (#1309): CapCut's volume goes past +12 dB.
import { afterAll, expect, test } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { VideoDocument } from "../document/index.ts";
import { VOLUME_MAX } from "../kinds/builtin.ts";
import { documentToDraft, draftToDocument } from "./document.ts";
import { readDraftFolder, writeDraftFolder } from "./draft/draft-folder.ts";
import { SYNTHETIC_MEDIA, writeSyntheticDrafts } from "./synthetic-drafts.ts";

const temp = mkdtempSync(join(tmpdir(), "capcut-volume-"));
afterAll(() => rmSync(temp, { recursive: true, force: true }));
writeSyntheticDrafts(join(temp, "src"));
const media = (r: { path: string }) =>
	r.path.startsWith(`${SYNTHETIC_MEDIA}/`)
		? { rel: `media/${r.path.split("/").pop()}`, sha256: "a".repeat(64) }
		: undefined;
const SEG_A = "5EED0010-0000-4000-8000-000000000001";
// biome-ignore lint/suspicious/noExplicitAny: a draft's JSON is untyped in a test
type Info = any;

function loud(volume: number): string {
	const dir = join(temp, `v-${volume}`);
	const src = join(temp, "src/synthetic-basic");
	for (const rel of [
		"draft_info.json",
		"Timelines/5EED0002-0000-4000-8000-000000000001/draft_info.json",
		"draft_meta_info.json",
		"draft_virtual_store.json",
		"key_value.json",
		"timeline_layout.json",
		"Timelines/project.json",
	]) {
		mkdirSync(join(dir, rel, ".."), { recursive: true });
		const raw = readFileSync(join(src, rel));
		if (rel.endsWith("draft_info.json")) {
			const j: Info = JSON.parse(raw.toString("utf8"));
			for (const t of j.tracks)
				for (const s of t.segments) if (s.id === SEG_A) s.volume = volume;
			writeFileSync(join(dir, rel), JSON.stringify(j));
		} else writeFileSync(join(dir, rel), raw);
	}
	return dir;
}
const segOf = (doc: VideoDocument) =>
	doc.tracks.flatMap((t) => t.segments).find((s) => s.id === SEG_A);

// #1309 (68e7b098f): a loud gain remains drawable, and clipping for preview never erases the saved value.
test("a generated volume ramp displays up to the supported gain while preserving original bytes", () => {
	for (let i = 1; i <= 24; i++) {
		const gain = (VOLUME_MAX * i) / 16;
		const draft = readDraftFolder(loud(gain));
		const { doc } = draftToDocument(draft, { media });
		expect(segOf(doc)?.kind).toBe("video");
		expect(segOf(doc)?.props.volume).toBe(Math.min(gain, VOLUME_MAX));
		expect(documentToDraft(doc, draft).files).toEqual(draft.files);
	}
});

test("+14 dB (5.01) is inside the range: the 조각 keeps its kind and its volume, and writes back unchanged", () => {
	const dir = loud(5.011872291564941);
	const { doc } = draftToDocument(readDraftFolder(dir), { media });
	const s = segOf(doc);
	expect(s?.kind).toBe("video");
	expect(s?.props.volume).toBe(5.011872291564941);
	const to = join(temp, "out-a");
	writeDraftFolder(documentToDraft(doc, readDraftFolder(dir)), to);
	expect(readFileSync(join(to, "draft_info.json"), "utf8")).toBe(
		readFileSync(join(dir, "draft_info.json"), "utf8"),
	);
});

test("a volume past the range is cut to it with a note, the 조각 is still drawn, and an unchanged write keeps the draft's value", () => {
	const dir = loud(9);
	const { doc, report } = draftToDocument(readDraftFolder(dir), { media });
	const s = segOf(doc);
	expect(s?.kind).toBe("video");
	expect(s?.props.volume).toBe(VOLUME_MAX);
	expect(
		report.undrawn.some((u) => u.id === SEG_A && u.what.includes("volume 9")),
	).toBe(true);
	const to = join(temp, "out-b");
	writeDraftFolder(documentToDraft(doc, readDraftFolder(dir)), to);
	expect(readFileSync(join(to, "draft_info.json"), "utf8")).toBe(
		readFileSync(join(dir, "draft_info.json"), "utf8"),
	);
});
