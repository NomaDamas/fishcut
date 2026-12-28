// The one judgement of a draft write (#1482): refuse a change that puts only Fishcut-only settings into the
// draft, warn when they come with a CapCut change, never refuse a removal or a replay. All values plainly fake.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
	type Command,
	CommandRunner,
	createDefaultCommands,
} from "../../commands/index.ts";
import type { VideoDocument } from "../../document/index.ts";
import { kinds } from "../../test/fixtures/sample-document.ts";
import { documentToDraft, draftToDocument } from "../document.ts";
import { parseJson } from "../json-lossless.ts";
import { NAMESPACE_FILE, serializeNamespace } from "../namespace.ts";
import { SYNTHETIC_MEDIA, syntheticDrafts } from "../synthetic-drafts.ts";
import { type DraftFolder, readDraftFolder } from "./draft-folder.ts";
import {
	CANVAS_RATIO_WARNING,
	type DraftWriteReason,
	judgeDraftWrite,
} from "./draft-judgement.ts";
import { changedDraftFiles, mediaByStat, thisMacCache } from "./draft-sync.ts";

const temp = mkdtempSync(join(tmpdir(), "capcut-judgement-test-"));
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
const source = readDraftFolder(join(temp, "src", "synthetic-basic"));
const start = JSON.parse(
	JSON.stringify(
		draftToDocument(source, { media: mediaByStat, cache: thisMacCache([]) })
			.doc,
	),
) as VideoDocument;

const runner = new CommandRunner(kinds, createDefaultCommands());

interface Step {
	readonly draft: DraftFolder;
	readonly doc: VideoDocument;
}

/** `commands` on `from`, written over `from`'s draft and judged as `reason`; the result is the next step's start. */
function write(
	from: Step,
	commands: readonly Command[],
	reason: DraftWriteReason = "change",
) {
	const r = runner.apply(from.doc, [...commands], { actor: "human" });
	if (!r.ok) throw new Error(JSON.stringify(r.errors));
	const out = documentToDraft(r.doc, from.draft);
	const changed = changedDraftFiles(from.draft, out);
	const judgement = judgeDraftWrite({
		donor: from.draft,
		out,
		changed,
		reason,
	});
	return { judgement, changed, next: { draft: out, doc: r.doc } as Step };
}

const first: Step = { draft: source, doc: start };
const segOf = (doc: VideoDocument, kind: string) => {
	const s = doc.tracks.flatMap((t) => t.segments).find((x) => x.kind === kind);
	if (!s) throw new Error(`no ${kind} 조각 in the fixture`);
	return s;
};
const trackOf = (doc: VideoDocument, type: string) => {
	const t = doc.tracks.find((x) => x.type === type);
	if (!t) throw new Error(`no ${type} track in the fixture`);
	return t;
};
const video = segOf(start, "video").id;
// 모션 블러: a 조각 setting with no CapCut field and no mapping planned (#1309 maps blend, pan, curves, wheels, ...);
// the screen's 초기화 and the CLI send null to clear it
const blur = (value: number | null): Command => ({
	type: "segment.set_motion_blur",
	params: { segment_id: video, props: { motion_blur: value } },
});
const opacity: Command = {
	type: "segment.set_transform",
	params: { segment_id: video, props: { opacity: 0.5 } },
};
const motionBlur: Command = {
	type: "segment.set_motion_blur",
	params: { segment_id: video, props: { motion_blur: 0.5 } },
};
const mute = (muted: boolean): Command => ({
	type: "track.set",
	params: { track_id: trackOf(start, "audio").id, muted },
});

describe("a change CapCut cannot read (#1482)", () => {
	test("a Fishcut-only setting alone is refused, with the leaf it would add", () => {
		const { judgement, changed } = write(first, [blur(0.5)]);
		expect(changed).toEqual([NAMESPACE_FILE]);
		expect(judgement.gained).toEqual([`조각 ${video} props.motion_blur`]);
		expect(judgement.refused).toBe(
			`the edit would change only ${NAMESPACE_FILE} (Fishcut-only values CapCut ignores: 조각 ${video} props.motion_blur), not CapCut's own files. Nothing was written`,
		);
	});

	// what CapCut's fields hold moves as #1309 maps more; the rule does not: a setting that would land only in
	// fishcut.json is refused, one that reaches CapCut's files is written
	test("each kind the issue lists: refused exactly when it would land only in fishcut.json", () => {
		const audio = segOf(start, "audio").id;
		const onlyNamespace: string[] = [];
		for (const commands of [
			[
				{
					type: "segment.set_blend",
					params: { segment_id: video, props: { blend: "screen" } },
				},
			],
			[
				{
					type: "segment.set_disabled",
					params: { segment_id: video, disabled: true },
				},
			],
			[mute(true)],
			[
				{
					type: "track.set",
					params: { track_id: trackOf(start, "visual").id, hidden: true },
				},
			],
			[
				{
					type: "keyframe.set",
					params: { segment_id: audio, prop: "volume", at_us: 0, value: 0.5 },
				},
			],
			[
				{
					type: "segment.set_curves",
					params: {
						segment_id: video,
						props: { curve_y: "0,0 0.3,0.4 0.7,0.8 1,1" },
					},
				},
			],
			[
				{
					type: "segment.set_wheels",
					params: { segment_id: video, props: { wheel_gain_r: 0.3 } },
				},
			],
			[
				{
					type: "segment.set_chroma_key",
					params: {
						segment_id: video,
						props: { chroma_color: "#00FF00", chroma_strength: 0.5 },
					},
				},
			],
			[
				{
					type: "segment.set_audio",
					params: { segment_id: audio, props: { pan: -0.5 } },
				},
			],
			[blur(0.5)],
		] as Command[][]) {
			const { judgement, changed } = write(first, commands);
			const only = changed.length === 1 && changed[0] === NAMESPACE_FILE;
			if (only) onlyNamespace.push(commands[0]?.type ?? "");
			expect({ commands, refused: judgement.refused !== undefined }).toEqual({
				commands,
				refused: only,
			});
		}
		// the track header settings have no CapCut field (docs/capcut/field-map.md)
		expect(onlyNamespace).toContain("track.set");
	});

	test("the same write as a replay (undo, redo, a job's result) is written with a warning", () => {
		const { judgement } = write(first, [blur(0.5)], "replay");
		expect(judgement.refused).toBeUndefined();
		expect(judgement.warnings).toEqual([
			`only ${NAMESPACE_FILE} changes (Fishcut-only values CapCut ignores: 조각 ${video} props.motion_blur): CapCut shows nothing of this step`,
		]);
	});

	test("with a CapCut change in the same write: written, with a warning that names the leaf", () => {
		const { judgement, changed } = write(first, [opacity, blur(0.5)]);
		expect(changed.length).toBeGreaterThan(1);
		expect(judgement.refused).toBeUndefined();
		expect(judgement.warnings).toEqual([
			`${NAMESPACE_FILE} also changes: part of this edit is a Fishcut-only value that CapCut ignores (조각 ${video} props.motion_blur)`,
		]);
	});

	test("a CapCut change alone: written, no warning", () => {
		const { judgement } = write(first, [opacity]);
		expect(judgement).toEqual({ gained: [], warnings: [] });
	});

	// #1482 (b6bd556ea): a track's lock is a setting for each imported track, including when cleared by replay.
	test("locking each imported track is refused as a standalone change, and replay can clear it", () => {
		for (const track of start.tracks) {
			const lock = (locked: boolean): Command => ({
				type: "track.set",
				params: { track_id: track.id, locked },
			});
			const result = write(first, [lock(true)]);
			expect(result.judgement.gained).toEqual([`track ${track.id} locked`]);
			expect(result.judgement.refused).toBeDefined();
			const replay = write(first, [lock(true)], "replay");
			expect(replay.judgement.refused).toBeUndefined();
			expect(write(replay.next, [lock(false)]).judgement).toEqual({
				gained: [],
				warnings: [],
			});
		}
	});

	test("a record Fishcut keeps (노트, 안내선, 격자) is written without a warning", () => {
		const records: Command[] = [
			{ type: "note.add", params: { at_us: 0, text: "fake note" } },
			{ type: "guide.add", params: { axis: "x", at: 100, name: "fake" } },
			{ type: "grid.set", params: { preset: "thirds" } },
		];
		for (const command of records) {
			const { judgement, changed } = write(first, [command]);
			expect(changed).toEqual([NAMESPACE_FILE]);
			expect(judgement).toEqual({ gained: [], warnings: [] });
		}
	});

	test("track header settings that draw nothing are still edits: 트랙 잠그기 and the main mark are refused", () => {
		const visual = trackOf(start, "visual").id;
		for (const [commands, leaf] of [
			[
				[{ type: "track.set", params: { track_id: visual, locked: true } }],
				`track ${visual} locked`,
			],
			[
				[{ type: "track.set_main", params: { track_id: null } }],
				`track ${visual} main`,
			],
		] as [Command[], string][]) {
			const { judgement, changed } = write(first, commands);
			expect(changed).toEqual([NAMESPACE_FILE]);
			expect(judgement.gained).toEqual([leaf]);
			expect(judgement.refused).toBeDefined();
		}
	});
});

// #1482 (f0d0831e5): clearing any recorded motion-blur intensity to its neutral number must be a removable edit.
test("returning generated motion-blur intensities to zero writes without claiming a new setting", () => {
	for (let level = 1; level <= 10; level++) {
		const applied = write(first, [blur(level / 10)], "replay");
		expect(applied.judgement.gained).toEqual([
			`조각 ${video} props.motion_blur`,
		]);
		expect(write(applied.next, [blur(0)]).judgement).toEqual({
			gained: [],
			warnings: [],
		});
	}
});

describe("removals are free (#1482)", () => {
	test("turning a leftover off writes, with no warning", () => {
		const leftover = write({ ...first }, [blur(0.5)], "replay").next;
		const { judgement, changed } = write(leftover, [blur(null)]);
		expect(changed).toEqual([NAMESPACE_FILE]);
		expect(judgement).toEqual({ gained: [], warnings: [] });
	});

	test("a prop cleared while another Fishcut-only prop stays: not a gain", () => {
		const text = segOf(start, "text").id;
		const repeat = (props: object): Command => ({
			type: "segment.set_repeat",
			params: { segment_id: text, props: props as never },
		});
		const both = write(
			first,
			[repeat({ repeat_mode: "grid", repeat_spacing: 50 })],
			"replay",
		).next;
		const { judgement, changed } = write(both, [
			repeat({ repeat_spacing: null }),
		]);
		expect(changed).toEqual([NAMESPACE_FILE]);
		expect(judgement).toEqual({ gained: [], warnings: [] });
	});

	test("changing a leftover to another non-default value is a gain", () => {
		const leftover = write(first, [blur(0.5)], "replay").next;
		const { judgement } = write(leftover, [blur(0.7)]);
		expect(judgement.gained).toEqual([`조각 ${video} props.motion_blur`]);
		expect(judgement.refused).toBeDefined();
	});

	test("an unmapped off that stores the neutral value writes: 반복 배치 없음, 모션 블러 0", () => {
		const text = segOf(start, "text").id;
		for (const [on, off] of [
			[
				{
					type: "segment.set_repeat",
					params: { segment_id: text, props: { repeat_mode: "grid" } },
				},
				{
					type: "segment.set_repeat",
					params: { segment_id: text, props: { repeat_mode: "none" } },
				},
			],
			[
				motionBlur,
				{
					type: "segment.set_motion_blur",
					params: { segment_id: video, props: { motion_blur: 0 } },
				},
			],
		] as [Command, Command][]) {
			const leftover = write(first, [on], "replay").next;
			const { judgement, changed } = write(leftover, [off]);
			expect({ off, changed }).toEqual({ off, changed: [NAMESPACE_FILE] });
			expect({ off, judgement }).toEqual({
				off,
				judgement: { gained: [], warnings: [] },
			});
		}
		const audio = segOf(start, "audio").id;
		const panOn: Command = {
			type: "segment.set_audio",
			params: { segment_id: audio, props: { pan: -0.5 } },
		};
		const panOff: Command = {
			type: "segment.set_audio",
			params: { segment_id: audio, props: { pan: 0 } },
		};
		const leftover = write(first, [panOn], "replay").next;
		const { judgement, changed } = write(leftover, [panOff]);
		expect(changed).toEqual([
			"Timelines/5EED0002-0000-4000-8000-000000000001/draft_info.json",
			"draft_info.json",
		]);
		expect(judgement).toEqual({ gained: [], warnings: [] });
	});

	test("deleting one of several volume keyframes is still a change CapCut ignores (way out: delete them all)", () => {
		const audio = segOf(start, "audio").id;
		const key = (at_us: number, value: number): Command => ({
			type: "keyframe.set",
			params: { segment_id: audio, prop: "volume", at_us, value },
		});
		const remove = (at_us: number): Command => ({
			type: "keyframe.remove",
			params: { segment_id: audio, prop: "volume", at_us },
		});
		const two = write(first, [key(0, 0.5), key(500_000, 0.8)], "replay").next;
		expect(write(two, [remove(500_000)]).judgement.gained).toEqual([
			`조각 ${audio} keyframes.volume`,
		]);
		expect(write(two, [remove(0), remove(500_000)]).judgement).toEqual({
			gained: [],
			warnings: [],
		});
	});

	test("unlocking a track that a replay locked writes", () => {
		const lock = (locked: boolean): Command => ({
			type: "track.set",
			params: { track_id: trackOf(start, "visual").id, locked },
		});
		const locked = write(first, [lock(true)], "replay").next;
		const { judgement, changed } = write(locked, [lock(false)]);
		expect(changed).toEqual([NAMESPACE_FILE]);
		expect(judgement).toEqual({ gained: [], warnings: [] });
	});

	test("unmuting a track that a replay muted writes", () => {
		const muted = write(first, [mute(true)], "replay").next;
		const { judgement, changed } = write(muted, [mute(false)]);
		expect(changed).toEqual([NAMESPACE_FILE]);
		expect(judgement).toEqual({ gained: [], warnings: [] });
	});
});

/** `first`'s draft with `ns` as its fishcut.json, judged as a change of fishcut.json alone. */
function withNamespace(ns: object) {
	const file = {
		kind: "json" as const,
		path: NAMESPACE_FILE,
		doc: parseJson(
			serializeNamespace({
				schema: "fishcut.capcut-namespace",
				version: 1,
				...ns,
			}),
		),
	};
	const out: DraftFolder = {
		...source,
		files: [...source.files.filter((f) => f.path !== NAMESPACE_FILE), file],
	};
	return judgeDraftWrite({
		donor: source,
		out,
		changed: [NAMESPACE_FILE],
		reason: "change",
	});
}

describe("fail closed (#1482)", () => {
	test("a field or a section nobody classified counts as a setting", () => {
		expect(
			withNamespace({ segments: { X: { a_later_field: 1 } } }).gained,
		).toEqual(["조각 X a_later_field"]);
		expect(withNamespace({ a_later_section: { y: 1 } }).gained).toEqual([
			"a_later_section",
		]);
	});

	test("a record and a setting in one node: only the setting counts", () => {
		const j = withNamespace({
			segments: {
				X: { timing: "estimated", edited: { x: true }, disabled: true },
			},
		});
		expect(j.gained).toEqual(["조각 X disabled"]);
	});

	test("a long list is cut after eight leaves", () => {
		const segments = Object.fromEntries(
			Array.from({ length: 10 }, (_, i) => [`S${i}`, { disabled: true }]),
		);
		const j = withNamespace({ segments });
		expect(j.gained.length).toBe(10);
		expect(j.refused).toContain(
			"조각 S7 disabled and 2 more), not CapCut's own files",
		);
	});
});

describe("the canvas ratio warning (#1482)", () => {
	test("a new canvas size warns that the ratio label stays", () => {
		const { judgement } = write(first, [
			{ type: "canvas.set", params: { width: 1080, height: 1080 } },
		]);
		expect(judgement.refused).toBeUndefined();
		expect(judgement.warnings).toEqual([CANVAS_RATIO_WARNING]);
	});
});
