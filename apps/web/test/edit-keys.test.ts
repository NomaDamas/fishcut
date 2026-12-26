// The CapCut-style edit keys (#1720): which press is which edit, the 자석 edit the button and the P key share, and
// 모든 트랙 분할 through the real command runner. The keys on a screen with a real daemon are edit-keys.e2e.test.ts.
import { describe, expect, test } from "bun:test";
import { CommandRunner, createDefaultCommands } from "@fishcut/core/commands";
import type { VideoDocument } from "@fishcut/core/document";
import {
	kinds,
	sampleDocument,
} from "../../../packages/core/test/fixtures/sample-document.ts";
import { splitAt, toggleMagnet } from "../src/features/edit/index.ts";
import {
	type EditKey,
	type EditKeyEvent,
	editKeyOf,
	type MenuKey,
	menuKeyOf,
} from "../src/pages/editor/lib/edit-keys.ts";
import { keyBelongsToField } from "../src/shared/lib/keys.ts";
import { SHORTCUTS } from "../src/shared/lib/shortcuts.ts";

const runner = new CommandRunner(kinds, createDefaultCommands());

const press = (over: Partial<EditKeyEvent>): EditKeyEvent => ({
	key: "",
	code: "",
	metaKey: false,
	ctrlKey: false,
	altKey: false,
	shiftKey: false,
	...over,
});

describe("which press is an edit key", () => {
	// 6d7fd2961: bare physical shortcuts survive layout changes. Text input and IME composition own the key first.
	test("a physical edit key keeps its action across keyboard layouts and yields to text entry", () => {
		const editor = Object.assign(new EventTarget(), { tagName: "DIV" });
		const textarea = Object.assign(new EventTarget(), { tagName: "TEXTAREA" });
		const editable = Object.assign(new EventTarget(), {
			tagName: "DIV",
			isContentEditable: true,
		});
		const actions = {
			B: "split-mode",
			A: "select-mode",
			P: "magnet",
			N: "snap",
		} as const;
		for (const [letter, action] of Object.entries(actions)) {
			for (const key of [letter.toLowerCase(), letter, "ㅁ", "й", "あ"]) {
				expect(editKeyOf(press({ key, code: `Key${letter}` }))).toBe(action);
				for (const target of [editor, textarea, editable]) {
					for (const isComposing of [false, true]) {
						expect(keyBelongsToField({ key, target, isComposing })).toBe(
							isComposing || target !== editor,
						);
					}
				}
			}
		}
	});

	test("⇧⌘B is 모든 트랙 분할, on Cmd or Ctrl, whatever case the key reports", () => {
		expect(
			editKeyOf(
				press({ key: "B", code: "KeyB", metaKey: true, shiftKey: true }),
			),
		).toBe("split-all");
		expect(
			editKeyOf(
				press({ key: "b", code: "KeyB", ctrlKey: true, shiftKey: true }),
			),
		).toBe("split-all");
	});

	test("⌘B alone is the selected segment's split, not this key; Alt turns ⇧⌘B into something else", () => {
		expect(
			editKeyOf(press({ key: "b", code: "KeyB", metaKey: true })),
		).toBeNull();
		expect(
			editKeyOf(
				press({
					key: "B",
					code: "KeyB",
					metaKey: true,
					shiftKey: true,
					altKey: true,
				}),
			),
		).toBeNull();
	});

	test("B, A and P are matched on the physical key, so a Korean layout still reaches them", () => {
		expect(editKeyOf(press({ key: "b", code: "KeyB" }))).toBe("split-mode");
		expect(editKeyOf(press({ key: "ㅠ", code: "KeyB" }))).toBe("split-mode");
		expect(editKeyOf(press({ key: "a", code: "KeyA" }))).toBe("select-mode");
		expect(editKeyOf(press({ key: "ㅁ", code: "KeyA" }))).toBe("select-mode");
		expect(editKeyOf(press({ key: "p", code: "KeyP" }))).toBe("magnet");
		expect(editKeyOf(press({ key: "ㅔ", code: "KeyP" }))).toBe("magnet");
		expect(editKeyOf(press({ key: "n", code: "KeyN" }))).toBe("snap");
		expect(editKeyOf(press({ key: "ㅜ", code: "KeyN" }))).toBe("snap");
	});

	test("a bare letter is taken only with no modifier at all: ⌘A, ⌘P, ⌃B, ⌥A and ⇧P stay the browser's or the editor's own", () => {
		for (const code of ["KeyB", "KeyA", "KeyP", "KeyN"])
			for (const mod of ["metaKey", "ctrlKey", "altKey", "shiftKey"] as const)
				expect(editKeyOf(press({ key: "x", code, [mod]: true }))).toBeNull();
	});

	test("the existing edit keys are not taken here", () => {
		for (const code of ["KeyS", "KeyQ", "KeyW", "KeyV", "KeyX", "Space"])
			expect(editKeyOf(press({ code }))).toBeNull();
	});

	test("every edit key is a row of the settings dialog's key table", () => {
		const labels: Record<EditKey, string> = {
			"split-all": "⇧⌘B",
			"split-mode": "B",
			"select-mode": "A",
			magnet: "P",
			snap: "N",
		};
		for (const label of Object.values(labels))
			expect(SHORTCUTS.some((s) => s.keys.includes(label))).toBe(true);
	});
});

describe("which press is a timeline menu key", () => {
	test("the clipboard keys take Cmd on a Mac and Ctrl elsewhere, as the menu draws them (⌘C, Ctrl+C)", () => {
		const chords: [string, boolean, MenuKey][] = [
			["c", false, "copy"],
			["x", false, "cut"],
			["v", false, "paste"],
			["c", true, "copy-attributes"],
			["v", true, "paste-attributes"],
		];
		for (const [key, shiftKey, id] of chords) {
			const code = `Key${key.toUpperCase()}`;
			expect(menuKeyOf(press({ key, code, shiftKey, metaKey: true }))).toBe(id);
			expect(menuKeyOf(press({ key, code, shiftKey, ctrlKey: true }))).toBe(id);
			// with Alt it is another key
			expect(
				menuKeyOf(press({ key, code, shiftKey, metaKey: true, altKey: true })),
			).toBeNull();
		}
	});

	test("오디오 추출 is Ctrl+Shift+S on every platform (⌃⇧S on a Mac), not Cmd", () => {
		const s = { key: "S", code: "KeyS", shiftKey: true };
		expect(menuKeyOf(press({ ...s, ctrlKey: true }))).toBe("extract-audio");
		expect(menuKeyOf(press({ ...s, metaKey: true }))).toBeNull();
		expect(menuKeyOf(press({ key: "s", code: "KeyS", ctrlKey: true }))).toBe(
			null,
		);
	});

	test("V and ⇧X are bare keys, matched on the physical key (a Korean layout too)", () => {
		expect(menuKeyOf(press({ key: "ㅍ", code: "KeyV" }))).toBe("disable");
		expect(menuKeyOf(press({ key: "X", code: "KeyX", shiftKey: true }))).toBe(
			"range-segment",
		);
		expect(menuKeyOf(press({ key: "x", code: "KeyX" }))).toBeNull();
		expect(menuKeyOf(press({ key: "z", code: "KeyZ", metaKey: true }))).toBe(
			null,
		);
	});

	test("a picked keyframe's keys are rows of the key table", () => {
		const does = (k: string) =>
			SHORTCUTS.filter((s) => s.keys.includes(k)).map((s) => s.does);
		expect(does("Backspace")).toContain("고른 키프레임 지우기");
		expect(does("⌘C")).toContain("고른 키프레임 복사");
		expect(does("⌘V")).toContain("복사한 키프레임을 재생 헤드에 붙여넣기");
	});
});

/** The sample with its main track made (clips a 0-2 s and b 2-4 s), the magnet on. */
function withMain(): VideoDocument {
	const r = runner.apply(
		sampleDocument(),
		{ type: "track.set_main", params: { track_id: "trk_main" } },
		{ actor: "human" },
	);
	if (!r.ok) throw new Error("set_main");
	return r.doc;
}

describe("the 자석 edit of the button and the P key", () => {
	test("a document with no main track has none", () => {
		expect(toggleMagnet(sampleDocument())).toBeNull();
	});

	test("with the magnet on it turns it off, and the other way, with their history labels", () => {
		const on = withMain();
		expect(toggleMagnet(on)).toEqual({
			command: {
				type: "track.set_main",
				params: { track_id: "trk_main", magnet: false },
			},
			label: "자석 끄기",
		});
		const off = runner.apply(
			on,
			{
				type: "track.set_main",
				params: { track_id: "trk_main", magnet: false },
			},
			{ actor: "human" },
		);
		if (!off.ok) throw new Error("magnet off");
		expect(toggleMagnet(off.doc)).toEqual({
			command: {
				type: "track.set_main",
				params: { track_id: "trk_main", magnet: true },
			},
			label: "자석 켜기",
		});
	});

	test("a locked main track has none, like the button that is off", () => {
		const locked = runner.apply(
			withMain(),
			{ type: "track.set", params: { track_id: "trk_main", locked: true } },
			{ actor: "human" },
		);
		if (!locked.ok) throw new Error("lock");
		expect(toggleMagnet(locked.doc)).toBeNull();
	});
});

describe("모든 트랙 분할", () => {
	const at = 1_000_000;
	const idsAt = (doc: VideoDocument, t: number) =>
		doc.tracks
			.flatMap((tr) => tr.segments)
			.filter((s) => s.at_us < t && s.at_us + s.duration_us > t)
			.map((s) => s.id);

	test("one batch cuts every segment under the playhead on every unlocked track, selected or not", () => {
		const doc = withMain();
		expect(idsAt(doc, at).sort()).toEqual(
			["seg_clip_a", "seg_title", "seg_voice"].sort(),
		);
		const commands = splitAt(doc, at, null);
		expect(commands.map((c) => c.params.segment_id).sort()).toEqual(
			["seg_clip_a", "seg_title", "seg_voice"].sort(),
		);
		const r = runner.apply(doc, commands, { actor: "human" });
		expect(r.ok).toBe(true);
		if (!r.ok) return;
		expect(idsAt(r.doc, at)).toEqual([]);
		// the clip b was not under the playhead
		expect(
			r.doc.tracks
				.find((t) => t.id === "trk_main")
				?.segments.map((s) => [s.at_us, s.duration_us]),
		).toEqual([
			[0, 1_000_000],
			[1_000_000, 1_000_000],
			[2_000_000, 2_000_000],
		]);
	});

	test("a locked track keeps its segment whole, and the selected one cuts alone with ⌘B's call", () => {
		const locked = runner.apply(
			withMain(),
			{ type: "track.set", params: { track_id: "trk_voice", locked: true } },
			{ actor: "human" },
		);
		if (!locked.ok) throw new Error("lock");
		expect(
			splitAt(locked.doc, at, null).map((c) => c.params.segment_id),
		).not.toContain("seg_voice");
		expect(
			splitAt(locked.doc, at, "seg_clip_a").map((c) => c.params.segment_id),
		).toEqual(["seg_clip_a"]);
	});

	test("with nothing under the playhead the batch is empty (the editor sends nothing)", () => {
		expect(splitAt(sampleDocument(), 9_000_000, null)).toEqual([]);
	});
});
