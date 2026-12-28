// What the core does not read, draw or write yet (goal capcut-render row 45, #1309): a speed curve, 거꾸로 재생 and a
// left-right balance; and a compound 조각, which is read since #1368 (a broken inner draft still says why). The
// classifier, the import and the writer must say the same thing (unmapped.ts). No CapCut sample of a curve or a
// reversed 조각 exists, so the entries below are plainly made up: they only trip the test in unmapped.ts (`mode` other
// than 0, a reversed flag, a `drafts` entry with an empty inner draft) and claim no CapCut shape.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CommandRunner, createDefaultCommands } from "../commands/index.ts";
import { SLOP_US } from "../compositor/webcodecs-source.ts";
import { createDefaultKinds } from "../kinds/index.ts";
import { sourceTimeExact } from "../planner/speed.ts";
import { readDraftFolder } from "./draft/draft-folder.ts";
import { DraftWriteUnsupported, documentToDraft } from "./from-document.ts";
import { classifyDraft } from "./resources.ts";
import { SYNTHETIC_MEDIA, writeSyntheticDrafts } from "./synthetic-drafts.ts";
import { draftToDocument } from "./to-document.ts";
import {
	AUDIO_PAN_NOT_READ,
	COMPOUND_NOT_READ,
	isPanSet,
	isSpeedCurve,
	REVERSE_NOT_DRAWN,
	SPEED_CURVE_KEPT,
	SPEED_CURVE_NOT_READ,
} from "./unmapped.ts";

const temp = mkdtempSync(join(tmpdir(), "capcut-unmapped-core-test-"));
afterAll(() => rmSync(temp, { recursive: true, force: true }));

const SEG_B = "5EED0010-0000-4000-8000-000000000002";
const SEG_MUSIC = "5EED0010-0000-4000-8000-000000000005";
const CHANNELS = "5EED00C1-0000-4000-8000-000000000001";
const BALANCE = "5EED00C2-0000-4000-8000-000000000001";
const SPEED_B = "5EED0030-0000-4000-8000-000000000002";
const COMPOUND = "5EED00C0-0000-4000-8000-000000000001";
const TIMELINE =
	"Timelines/5EED0002-0000-4000-8000-000000000001/draft_info.json";

type Info = {
	materials: { [list: string]: { [k: string]: unknown }[] };
	tracks: { segments: { [k: string]: unknown }[] }[];
};

let n = 0;
/** synthetic-basic with `change` applied to both timeline files. */
function draftWith(change: (info: Info) => void): string {
	const root = join(temp, `src-${n++}`);
	writeSyntheticDrafts(root);
	const dir = join(root, "synthetic-basic");
	for (const rel of ["draft_info.json", TIMELINE]) {
		const file = join(dir, rel);
		const info = JSON.parse(readFileSync(file, "utf8")) as Info;
		change(info);
		writeFileSync(file, JSON.stringify(info));
	}
	return dir;
}
const media = (r: { path: string }) =>
	r.path.startsWith(SYNTHETIC_MEDIA)
		? { rel: `media/${r.path.split("/").pop()}`, sha256: "a".repeat(64) }
		: undefined;
const open = (dir: string) => {
	const draft = readDraftFolder(dir);
	return { draft, ...draftToDocument(draft, { media } as never) };
};

/** Made up: a mode CapCut has not been seen to write, with a placeholder that is not a curve shape. */
const curved = (info: Info) => {
	const e = info.materials.speeds?.find((x) => x.id === SPEED_B);
	if (!e) throw new Error("no speeds entry");
	e.mode = 1;
	e.curve_speed = { made_up_placeholder: true };
};
const reversed = (info: Info) => {
	const s = info.tracks[0]?.segments[1];
	if (!s) throw new Error("no 조각");
	s.reverse = true;
	const v = info.materials.videos?.find((x) => x.id === s.material_id);
	if (v) v.reverse_path = "/fake-folder/fake-reversed.mp4";
};
const compound = (info: Info) => {
	info.materials.drafts = [
		{
			id: COMPOUND,
			type: "combination",
			draft: { materials: {}, tracks: [] },
			draft_file_path: `##_draftpath_placeholder_FAKE_##/subdraft/${COMPOUND}/draft_content.json`,
		},
	];
	const s = info.tracks[0]?.segments[1];
	if (!s) throw new Error("no 조각");
	(s.extra_material_refs as string[]).unshift(COMPOUND);
};

/** CapCut's default channel entry (as in every draft seen), and, with `balanced`, a made-up balance entry. */
const channels = (balanced: boolean) => (info: Info) => {
	info.materials.sound_channel_mappings = [
		{ id: CHANNELS, type: "none", audio_channel_mapping: 0 },
	];
	const s = info.tracks[3]?.segments[0];
	if (!s) throw new Error("no 조각");
	const refs = s.extra_material_refs as string[];
	refs.push(CHANNELS);
	if (balanced) {
		info.materials.audio_balances = [
			{ id: BALANCE, type: "made_up_placeholder" },
		];
		refs.push(BALANCE);
	}
};

describe("isPanSet", () => {
	test("CapCut's default channel mapping is not a balance; any balance entry is", () => {
		expect(
			isPanSet("sound_channel_mappings", { audio_channel_mapping: 0 }),
		).toBe(false);
		expect(
			isPanSet("sound_channel_mappings", { audio_channel_mapping: 1 }),
		).toBe(true);
		expect(isPanSet("audio_balances", {})).toBe(true);
		expect(isPanSet("audio_pannings", {})).toBe(true);
	});
});

describe("isSpeedCurve", () => {
	test("only a mode other than 0 or a curve_speed with content is a curve", () => {
		expect(isSpeedCurve({ mode: 0, curve_speed: null })).toBe(false);
		expect(isSpeedCurve({ mode: 0, curve_speed: {} })).toBe(false);
		expect(isSpeedCurve({ mode: 1, curve_speed: null })).toBe(true);
		expect(isSpeedCurve({ mode: 0, curve_speed: { x: 1 } })).toBe(true);
		expect(isSpeedCurve({ mode: 0, curve_speed: [1] })).toBe(true);
		expect(isSpeedCurve(null)).toBe(false);
	});
});

test("a CapCut 9.8 speed curve reads onto the target clock and round-trips", () => {
	const opened = open(
		draftWith((info) => {
			const speed = info.materials.speeds?.find((x) => x.id === SPEED_B);
			const seg = info.tracks[0]?.segments[1];
			if (!speed || !seg) throw new Error("no synthetic 조각");
			speed.mode = 1;
			speed.speed = 1.453425;
			speed.curve_speed = {
				id: "test-curve",
				source_platform: 0,
				name: "Synthetic",
				speed_points: [
					[0, 0.9],
					[0.1, 0.9],
					[0.5, 6.8],
					[0.65, 0.3],
					[0.8, 1],
					[1, 1],
				].map(([x, y]) => ({ x, y })),
			};
			seg.speed = speed.speed;
			seg.source_timerange = { start: 0, duration: 3_000_000 };
			seg.target_timerange = { start: 4_000_000, duration: 2_066_666 };
		}),
	);
	const seg = opened.doc.tracks
		.flatMap((track) => track.segments)
		.find((s) => s.id === SEG_B);
	expect(seg?.keyframes?.speed?.map((k) => k.at_us)).toEqual([
		0, 333_749, 645_827, 772_745, 1_465_917, 2_066_666,
	]);
	if (!seg) throw new Error("no imported 조각");
	expect(
		[0, 8, 15, 22, 30, 37, 45, 53].map((f) =>
			Math.floor(
				((sourceTimeExact(seg, (f * 1_000_000) / 30) + SLOP_US) * 30) /
					1_000_000,
			),
		),
	).toEqual([0, 7, 19, 57, 61, 65, 73, 81]);
	expect(documentToDraft(opened.doc, opened.draft).files).toEqual(
		opened.draft.files,
	);
});

describe("the classifier counts them not-supported", () => {
	const classify = (change: (info: Info) => void) => {
		const dir = draftWith(change);
		return classifyDraft(
			JSON.parse(readFileSync(join(dir, "draft_info.json"), "utf8")),
			{ cacheRoots: [], exists: () => false },
		).records;
	};

	test("a constant speed is rendered, a curve is not-supported with the import's reason", () => {
		const plain = classify(() => {}).filter((r) => r.kind === "speeds");
		expect(plain.every((r) => r.class === "rendered")).toBe(true);
		const r = classify(curved).find((x) => x.id === SPEED_B);
		expect(r).toMatchObject({
			class: "not-supported",
			feature: "speed-curve",
			reason: SPEED_CURVE_NOT_READ,
		});
	});

	test("default channels and mapped panning are rendered, a balance entry is not-supported", () => {
		expect(
			classify(channels(false)).filter((x) => x.feature === "audio-pan"),
		).toEqual([expect.objectContaining({ class: "rendered" })]);
		expect(
			classify(channels(true))
				.filter((x) => x.feature === "audio-pan")
				.map((x) => [x.kind, x.class]),
		).toEqual([
			["sound_channel_mappings", "rendered"],
			["audio_balances", "not-supported"],
		]);
		expect(
			isPanSet("audio_pannings", { enable_panning: false, panning_value: 0 }),
		).toBe(false);
		expect(
			isPanSet("audio_pannings", { enable_panning: true, panning_value: -0.5 }),
		).toBe(false);
		expect(isPanSet("audio_pannings", { enable_panning: true })).toBe(true);
	});

	test("a reversed copy is not-supported; a compound whose inner draft cannot be read is not-supported, as the import says (#1368)", () => {
		expect(
			classify(reversed).find((x) => x.role === "reverse_path"),
		).toMatchObject({
			class: "not-supported",
			feature: "reverse",
			reason: REVERSE_NOT_DRAWN,
		});
		// the picture entry, the drafts entry and its file: the one verdict of unmapped.ts, the import's reason below
		const c = classify(compound).filter((x) => x.feature === "compound");
		const why = `${COMPOUND_NOT_READ}: draft has no id`;
		expect(c.map((x) => [x.kind, x.role, x.class, x.reason])).toEqual([
			["videos", "item", "not-supported", why],
			["drafts", "item", "not-supported", why],
			["drafts", "draft_file_path", "not-supported", why],
		]);
	});
});

// #1309 (ba924dd22): independent defects on different segments retain their own diagnostics and bytes.
test("reversed video and audio balance retain their independently reported reasons through round-trip", () => {
	for (const reverse of [false, true]) {
		for (const balanced of [false, true]) {
			const dir = draftWith((info) => {
				channels(balanced)(info);
				if (reverse) reversed(info);
			});
			const { draft, doc, report } = open(dir);
			const records = classifyDraft(
				JSON.parse(readFileSync(join(dir, "draft_info.json"), "utf8")),
				{ cacheRoots: [], exists: () => false },
			).records;
			expect(records.some((r) => r.reason === REVERSE_NOT_DRAWN)).toBe(reverse);
			expect(records.some((r) => r.reason === AUDIO_PAN_NOT_READ)).toBe(
				balanced,
			);
			expect(
				report.capcutKind.some(
					(r) => r.id === SEG_B && r.reason === REVERSE_NOT_DRAWN,
				),
			).toBe(reverse);
			expect(
				report.undrawn.some(
					(r) => r.id === SEG_MUSIC && r.what.includes(AUDIO_PAN_NOT_READ),
				),
			).toBe(balanced);
			expect(documentToDraft(doc, draft).files).toEqual(draft.files);
		}
	}
});

describe("the import says so", () => {
	test("a speed curve is reported, not drawn as if it were the mean speed without a word", () => {
		const { doc, report } = open(draftWith(curved));
		expect(report.undrawn).toContainEqual({
			id: SEG_B,
			what: `not-supported: ${SPEED_CURVE_NOT_READ}`,
		});
		const plain = open(draftWith(() => {}));
		expect(plain.report.undrawn.map((u) => u.what)).not.toContain(
			`not-supported: ${SPEED_CURVE_NOT_READ}`,
		);
		expect(doc.tracks[0]?.segments[1]?.kind).toBe("video");
	});

	test("a balance is reported; default channels say nothing", () => {
		const what = (balanced: boolean) =>
			open(draftWith(channels(balanced)))
				.report.undrawn.filter((u) => u.id === SEG_MUSIC)
				.map((u) => u.what);
		expect(what(true)).toContain(`not-supported: ${AUDIO_PAN_NOT_READ}`);
		expect(what(false)).not.toContain(`not-supported: ${AUDIO_PAN_NOT_READ}`);
	});

	test("a reversed 조각, and a compound 조각 whose inner draft cannot be read, come in as kind capcut with their reasons", () => {
		const rev = open(draftWith(reversed));
		expect(rev.report.capcutKind).toContainEqual({
			id: SEG_B,
			reason: REVERSE_NOT_DRAWN,
		});
		const comp = open(draftWith(compound));
		expect(comp.report.capcutKind).toContainEqual({
			id: SEG_B,
			reason: `${COMPOUND_NOT_READ}: draft has no id`,
		});
	});
});

describe("the writer keeps a speed curve as it is", () => {
	const runner = new CommandRunner(
		createDefaultKinds(),
		createDefaultCommands(),
	);

	test("an unchanged 조각 with a curve writes back; a change of its length is refused", () => {
		const { draft, doc } = open(draftWith(curved));
		expect(() => documentToDraft(doc, draft)).not.toThrow();
		const sped = runner.apply(
			doc,
			[{ type: "segment.set_speed", params: { segment_id: SEG_B, speed: 2 } }],
			{ actor: "ai" },
		);
		if (!sped.ok) throw new Error(JSON.stringify(sped.errors));
		let causes: readonly string[] = [];
		try {
			documentToDraft(sped.doc, draft);
		} catch (e) {
			if (!(e instanceof DraftWriteUnsupported)) throw e;
			causes = e.causes;
		}
		expect(causes).toContain(`${SEG_B}: ${SPEED_CURVE_KEPT}`);
	});

	// #1309 (ba924dd22): a curve with no known editable mapping is preserved for every generated speed edit.
	test("changing rate on a constant clip writes while an opaque curve refuses that same rate change", () => {
		const constant = open(draftWith(() => {}));
		const curve = open(draftWith(curved));
		for (let i = 2; i < 10; i++) {
			const speed = i / 3;
			if (speed === 1) continue;
			const change = {
				type: "segment.set_speed",
				params: { segment_id: SEG_B, speed },
			};
			for (const sample of [constant, curve]) {
				const edited = runner.apply(sample.doc, change, { actor: "ai" });
				if (!edited.ok) throw new Error(JSON.stringify(edited.errors));
				const write = () => documentToDraft(edited.doc, sample.draft);
				if (sample === curve) expect(write).toThrow(DraftWriteUnsupported);
				else expect(write).not.toThrow();
			}
		}
	});

	test("the same edit on a constant-speed 조각 writes", () => {
		const { draft, doc } = open(draftWith(() => {}));
		const sped = runner.apply(
			doc,
			[{ type: "segment.set_speed", params: { segment_id: SEG_B, speed: 2 } }],
			{ actor: "ai" },
		);
		if (!sped.ok) throw new Error(JSON.stringify(sped.errors));
		expect(() => documentToDraft(sped.doc, draft)).not.toThrow();
	});
});
