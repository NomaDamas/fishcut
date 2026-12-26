// resultPlaceRefusal against the codec (#1554): `resultPlaceRefusal` is a hand-written copy of the codec's rule (an
// entry's list matches its track's type, `withNewEntries`). For every track of the synthetic draft and every result
// kind a job's placeholder holds, the placeholder is filled with its seeded result (as History.writeBack does) and the
// codec writes the document. Where the copy allows the pair, the codec must write it with the document's layers;
// where it refuses, the table says what stops it, so a change that makes a refusal needless shows up. Synthetic
// draft, fake media, no CapCut cache read (`thisMacCache([])`, no cache roots).
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
	CommandRunner,
	createDefaultCommands,
	fillPlaceholder,
} from "../commands/index.ts";
import {
	type Asset,
	type VideoDocument,
	validateDocument,
} from "../document/index.ts";
import { createDefaultKinds } from "../kinds/index.ts";
import { draftToDocument } from "./document.ts";
import { seededResult } from "./draft/draft-batch.ts";
import { type DraftFolder, readDraftFolder } from "./draft/draft-folder.ts";
import {
	draftOfDocument,
	mediaByStat,
	thisMacCache,
} from "./draft/draft-sync.ts";
import { DraftWriteUnsupported } from "./from-document.ts";
import { NAMESPACE_FILE } from "./namespace.ts";
import { resultPlaceRefusal } from "./seed-for.ts";
import { SYNTHETIC_MEDIA, syntheticDrafts } from "./synthetic-drafts.ts";

const temp = mkdtempSync(join(tmpdir(), "capcut-result-place-drift-"));
afterAll(() => rmSync(temp, { recursive: true, force: true }));
const media = join(temp, "media");
mkdirSync(media);
for (const f of ["fake-clip-1.mp4", "fake-clip-2.mp4", "fake-music.mp3"])
	writeFileSync(join(media, f), `fake bytes of ${f}`);
for (const [rel, text] of Object.entries(syntheticDrafts())) {
	const file = join(temp, "src", rel);
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, text.replaceAll(SYNTHETIC_MEDIA, media), "utf8");
}
const kinds = createDefaultKinds();
const runner = new CommandRunner(kinds, createDefaultCommands());
const donor = readDraftFolder(join(temp, "src", "synthetic-basic"));
const read = (folder: DraftFolder): VideoDocument =>
	draftToDocument(folder, { media: mediaByStat, cache: thisMacCache([]) })
		.doc as VideoDocument;
const imported = JSON.parse(JSON.stringify(read(donor))) as VideoDocument;

/** Each track of one type as its layer and the times of its 조각 (what layersHold compares, for sound too). */
const layers = (d: VideoDocument, type: string): string[] =>
	d.tracks
		.filter((t) => t.type === type)
		.map(
			(t) =>
				`${t.layer}:${t.segments.map((s) => `${s.at_us}+${s.duration_us}`).join(",")}`,
		)
		.sort();

const SHA = "d".repeat(64);
/** A job's finished asset of each kind, as the jobs hand it to writeBack (all values fake). */
const results: Record<string, Omit<Asset, "id">> = {
	audio: {
		kind: "audio",
		name: "fake-voice",
		source: { root: "project", path: "media/speech/fake.wav", sha256: SHA },
		props: { duration_us: 1_000_000, sample_rate: 44_100, channels: 1 },
	} as Omit<Asset, "id">,
	video: {
		kind: "video",
		name: "fake-render",
		source: { root: "project", path: "media/fake-render.mp4", sha256: SHA },
		props: {
			duration_us: 1_000_000,
			width: 64,
			height: 36,
			has_audio: false,
			has_alpha: false,
		},
	} as Omit<Asset, "id">,
	image: {
		kind: "image",
		name: "fake-still",
		source: { root: "project", path: "media/fake-still.png", sha256: SHA },
		props: { width: 64, height: 36, has_alpha: false },
	} as Omit<Asset, "id">,
	text: {
		kind: "text",
		name: "fake-text",
		props: { text: "가짜 글자" },
	} as Omit<Asset, "id">,
};

/** The tracks: the imported draft's by CapCut type, and one picture and one sound track made in Fishcut. */
const TRACKS = [
	"video",
	"text",
	"sticker",
	"filter",
	"audio",
	"fishcut-visual",
	"fishcut-audio",
] as const;

const CORE = "core refuses the placeholder";
const NO_SEED = "no seed";
const CODEC = "codec refuses";
const SAME = "written as the document";
const OTHER = "written, other layers";

/** What the copy says of a placeholder of `kind` on `where`, and what happens when its result comes and is written. */
function outcome(
	where: (typeof TRACKS)[number],
	kind: string,
): { copy: string; codec: string } {
	let doc = imported;
	let trackId: string;
	if (where === "fishcut-visual" || where === "fishcut-audio") {
		trackId = `trk_${where}`;
		const r = runner.apply(
			doc,
			[
				{
					type: "track.add",
					params: { id: trackId, type: where.slice(8), name: "mine" },
				},
			],
			{ actor: "ai" },
		);
		if (!r.ok) throw new Error(JSON.stringify(r.errors));
		doc = r.doc;
	} else {
		const t = doc.tracks.find((x) => x.capcut?.type === where);
		if (!t) throw new Error(`no ${where} track in the synthetic draft`);
		trackId = t.id;
	}
	const track = doc.tracks.find((t) => t.id === trackId);
	if (!track) throw new Error(`no track ${trackId}`);
	const copy =
		resultPlaceRefusal(track, kind) === undefined ? "allows" : "refuses";
	const start = runner.apply(
		doc,
		[
			{
				type: "segment.add",
				params: {
					track_id: trackId,
					id: "seg_fake_result",
					asset: {
						id: "asset_fake_placeholder",
						kind: "placeholder",
						name: "fake",
						provenance: { provider: "fake-job", recipe_hash: "e".repeat(64) },
						props: { for_kind: kind, label: "fake" },
					},
					at_us: 20_000_000,
					duration_us: 1_000_000,
				},
			},
		],
		{ actor: "system" },
	);
	if (!start.ok) return { copy, codec: CORE };
	const seeded = seededResult(
		{ id: "asset_fake_result", ...results[kind] } as Asset,
		doc.canvas,
	);
	if (seeded === undefined || "refused" in seeded)
		return { copy, codec: NO_SEED };
	const filled = fillPlaceholder(
		start.doc,
		kinds,
		"asset_fake_placeholder",
		seeded.asset,
		{ props: seeded.segment },
	);
	if (!filled || validateDocument(filled, kinds).length > 0)
		return { copy, codec: CORE };
	let written: DraftFolder;
	try {
		written = draftOfDocument(filled, donor, []);
	} catch (e) {
		if (!(e instanceof DraftWriteUnsupported)) throw e;
		return { copy, codec: CODEC };
	}
	// as CapCut reads it: without fishcut.json
	const back = read({
		...written,
		files: written.files.filter((f) => f.path !== NAMESPACE_FILE),
	});
	const same =
		JSON.stringify(layers(back, "visual")) ===
			JSON.stringify(layers(filled, "visual")) &&
		JSON.stringify(layers(back, "audio")) ===
			JSON.stringify(layers(filled, "audio"));
	return { copy, codec: same ? SAME : OTHER };
}

/**
 * The table: the copy's answer and what happens. An allowed pair the codec does not write as the document is the
 * copy's bug. A refused pair is kept with what stops it, so a change that makes a refusal needless (the codec writing
 * it as the document) fails here, and the copy can then allow it.
 * - the core refuses a placeholder for a sound on a picture track and the other way round (`wrong_track`);
 * - the codec refuses a picture on CapCut's text, sticker and filter tracks;
 * - a picture on a track made in Fishcut is written, with layers other than the document's (#1576).
 */
const EXPECTED: Record<string, { copy: string; codec: string }> = {
	"video/audio": { copy: "refuses", codec: CORE },
	"video/video": { copy: "allows", codec: SAME },
	"video/image": { copy: "allows", codec: SAME },
	"text/audio": { copy: "refuses", codec: CORE },
	"text/video": { copy: "refuses", codec: CODEC },
	"text/image": { copy: "refuses", codec: CODEC },
	"sticker/audio": { copy: "refuses", codec: CORE },
	"sticker/video": { copy: "refuses", codec: CODEC },
	"sticker/image": { copy: "refuses", codec: CODEC },
	"filter/audio": { copy: "refuses", codec: CORE },
	"filter/video": { copy: "refuses", codec: CODEC },
	"filter/image": { copy: "refuses", codec: CODEC },
	"audio/audio": { copy: "allows", codec: SAME },
	"audio/video": { copy: "refuses", codec: CORE },
	"audio/image": { copy: "refuses", codec: CORE },
	"fishcut-visual/audio": { copy: "refuses", codec: CORE },
	"fishcut-visual/video": { copy: "refuses", codec: OTHER },
	"fishcut-visual/image": { copy: "refuses", codec: OTHER },
	"fishcut-audio/audio": { copy: "allows", codec: SAME },
	"fishcut-audio/video": { copy: "refuses", codec: CORE },
	"fishcut-audio/image": { copy: "refuses", codec: CORE },
};

describe("resultPlaceRefusal against the codec (#1554)", () => {
	for (const where of TRACKS)
		for (const kind of ["audio", "video", "image"])
			test(`${kind} on ${where}`, () => {
				const got = outcome(where, kind);
				if (got.copy === "allows") expect(got.codec).toBe(SAME);
				expect(got).toEqual(EXPECTED[`${where}/${kind}`] as never);
			});

	test("no job's placeholder holds a text result: the core refuses one on every track", () => {
		for (const where of TRACKS) expect(outcome(where, "text").codec).toBe(CORE);
	});
});
