// The timeline menu made CapCut식 (#1168), the command side: the menus' item order (the same lists the screen test
// reads), and what the items send run through the real command runner, one batch each: every builder the menu and
// its keys use, 조각 다듬기 (segment.set_source) and 조각 교체 (asset.replace with the new file's range). The jobs
// (정지 화면, 거꾸로 재생, 편집점으로 나누기) are apps/server/test/segment-media-jobs.test.ts; the screen side is
// timeline-menu.e2e.test.ts.
import { describe, expect, test } from "bun:test";
import { CommandRunner, createDefaultCommands } from "@fishcut/core/commands";
import type { Segment, VideoDocument } from "@fishcut/core/document";
import {
	kinds,
	SHA,
	sampleDocument,
} from "../../../packages/core/test/fixtures/sample-document.ts";
import {
	closeGapsCommand,
	extractAudioCommand,
	mirrorCommand,
	replaceCommands,
	rotateCommand,
	setDisabledCommand,
	speedEffectCommand,
	trimSourceCommand,
} from "../src/features/edit/index.ts";
import type { CommandJson } from "../src/shared/api/index.ts";
import { SHORTCUTS } from "../src/shared/lib/shortcuts.ts";
import type { MenuEntry, MenuItem } from "../src/shared/ui/ContextMenu.tsx";
import {
	emptyMenu,
	keyLabel,
	type MenuState,
	segmentMenu,
} from "../src/widgets/timeline/lib/menu.ts";
import {
	setValueGraph,
	toggleValueGraph,
	valueGraph,
} from "../src/widgets/timeline/model/value-graph.ts";
import {
	AUDIO_MENU,
	EMPTY_MENU,
	TEXT_MENU,
	VIDEO_MENU,
} from "./timeline-menu-scenario.ts";

const runner = new CommandRunner(kinds, createDefaultCommands());

function run(doc: VideoDocument, c: CommandJson | CommandJson[]) {
	const r = runner.apply(doc, c as never, { actor: "human" });
	if (!r.ok) throw new Error(JSON.stringify(r.errors));
	return r.doc;
}

const seg = (doc: VideoDocument, id: string): Segment => {
	for (const t of doc.tracks)
		for (const s of t.segments) if (s.id === id) return s;
	throw new Error(`no segment ${id}`);
};
const trackOf = (doc: VideoDocument, id: string) => {
	const t = doc.tracks.find((x) => x.segments.some((s) => s.id === id));
	if (!t) throw new Error(`no track for ${id}`);
	return t;
};

const state = (
	doc: VideoDocument,
	more: Partial<MenuState> = {},
): MenuState => ({
	doc,
	playheadUs: 0,
	hasCopy: false,
	hasAttributes: false,
	range: null,
	canShowAsset: false,
	mac: true,
	...more,
});
const order = (entries: readonly MenuEntry[]) =>
	entries.map((e) => (e.kind === "item" ? e.id : "|")).join(" ");
const find = (
	entries: readonly MenuEntry[],
	id: string,
): MenuItem | undefined => {
	for (const e of entries) {
		if (e.kind !== "item") continue;
		if (e.id === id) return e;
		const inner = e.submenu ? find(e.submenu, id) : undefined;
		if (inner) return inner;
	}
	return undefined;
};

describe("the menus", () => {
	test("single and all gap items match the command on pinned, mixed and locked tracks", () => {
		const base = sampleDocument();
		const track = trackOf(base, "seg_title");
		const pinned = { ...seg(base, "seg_title"), at_us: 1_000_000 };
		const { anchors: _anchors, ...unbound } = pinned;
		const free = { ...unbound, id: "seg_free", at_us: 4_000_000 };
		const runner = new CommandRunner(kinds, createDefaultCommands());
		for (const c of [
			{
				segments: [pinned],
				locked: false,
				at: 0,
				single: "conflict",
				all: "bad_params",
			},
			{
				segments: [pinned, free],
				locked: false,
				at: 0,
				single: "conflict",
				all: "ok",
			},
			{
				segments: [pinned, free],
				locked: false,
				at: 3_000_000,
				single: "ok",
				all: "ok",
			},
			{
				segments: [pinned, free],
				locked: true,
				at: 3_000_000,
				single: "conflict",
				all: "conflict",
			},
		]) {
			const row = { ...track, segments: c.segments, locked: c.locked };
			const doc = {
				...base,
				tracks: base.tracks.map((t) => (t.id === track.id ? row : t)),
			};
			const menu = emptyMenu(state(doc), row, c.at);
			for (const [id, at, expected] of [
				["close-gap", c.at, c.single],
				["close-gaps", undefined, c.all],
			] as const) {
				const item = find(menu, id);
				expect(item).toBeDefined();
				expect(Boolean(item?.disabled)).toBe(expected !== "ok");
				const result = runner.apply(doc, closeGapsCommand(track.id, at));
				expect(result.ok ? "ok" : result.errors[0]?.code).toBe(expected);
				if (result.ok) {
					expect(seg(result.doc, pinned.id).at_us).toBe(pinned.at_us);
					expect(seg(result.doc, free.id).at_us).toBe(
						pinned.at_us + pinned.duration_us,
					);
				}
			}
		}
	});

	// covers(command): timeline-menu
	test("video, audio, text and empty-area menus keep CapCut식 order; switched-off items say why; shortcuts per platform", () => {
		const doc = sampleDocument();
		const menu = (id: string, more?: Partial<MenuState>) =>
			segmentMenu(state(doc, more), seg(doc, id), trackOf(doc, id));
		expect(order(menu("seg_clip_a"))).toBe(VIDEO_MENU);
		expect(order(menu("seg_voice"))).toBe(AUDIO_MENU);
		expect(order(menu("seg_title"))).toBe(TEXT_MENU);
		expect(
			order(emptyMenu(state(doc), trackOf(doc, "seg_title"), 9_000_000)),
		).toBe(EMPTY_MENU);
		// the empty area's 조각으로 범위 정하기 takes the selected segment, and is off without one
		const empty = (more?: Partial<MenuState>) =>
			emptyMenu(state(doc, more), trackOf(doc, "seg_title"), 9_000_000);
		expect(find(empty(), "range-segment")?.disabled).toBe(true);
		expect(
			find(empty({ selected: "seg_clip_b" }), "range-segment")?.disabled,
		).toBeFalsy();
		const video = menu("seg_clip_a");
		expect(find(video, "generate-video")?.reason).toContain("미디어 > AI 영상");
		expect(find(video, "generate-video")?.reason).not.toContain("공급자");
		expect(find(video, "ai-edit")?.reason).toContain("고른 조각");
		expect(find(video, "compound")).toMatchObject({
			disabled: true,
			reason: "고른 조각으로 새 복합 조각을 만드는 편집 명령이 없습니다",
		});
		expect(find(video, "paste-attributes")?.disabled).toBe(true);
		expect(
			find(menu("seg_clip_a", { hasAttributes: true }), "paste-attributes")
				?.disabled,
		).toBeFalsy();
		for (const off of [
			"editpilot",
			"generate-video",
			"voice-remove",
			"render-cache",
		]) {
			const item = find(video, off);
			expect(item?.disabled, off).toBe(true);
			expect(item?.reason?.length, off).toBeGreaterThan(10);
		}
		// 파일 위치 열기 only where the desktop app can show a file
		expect(find(video, "reveal")?.disabled).toBe(true);
		expect(
			find(menu("seg_clip_a", { canShowAsset: true }), "reveal")?.disabled,
		).toBeFalsy();
		const otherRoot = {
			...doc,
			assets: doc.assets.map((a) =>
				a.source ? { ...a, source: { ...a.source, root: "library" } } : a,
			),
		};
		const external = segmentMenu(
			state(otherRoot, { canShowAsset: true }),
			seg(otherRoot, "seg_clip_a"),
			trackOf(otherRoot, "seg_clip_a"),
		);
		expect(find(external, "reveal")).toMatchObject({
			disabled: true,
			reason: "프로젝트에 원본 파일이 없습니다",
		});
		expect(keyLabel("⌘C", true)).toBe("⌘C");
		expect(keyLabel("⇧⌘C", false)).toBe("Shift+Ctrl+C");
	});

	// covers(command): timeline-menu-speed-effect
	test("속도 효과 in the clip menu: 없음 and the effects with the current one checked, off on a locked track; a pick is one segment.set_speed_effect", () => {
		let doc = sampleDocument();
		const sub = () =>
			find(
				segmentMenu(
					state(doc),
					seg(doc, "seg_clip_a"),
					trackOf(doc, "seg_clip_a"),
				),
				"speed-effect",
			);
		const ids = (sub()?.submenu ?? []).map((e) =>
			e.kind === "item" ? `${e.id}${e.checked ? "*" : ""}` : "|",
		);
		expect(ids.join(" ")).toBe(
			"speed-effect-none* speed-effect-flash speed-effect-blur_shake speed-effect-fade_blur speed-effect-retro_zoom speed-effect-rainbow",
		);
		doc = run(doc, speedEffectCommand("seg_clip_a", "flash"));
		expect(seg(doc, "seg_clip_a").props.speed_effect).toBe("flash");
		expect(find(sub()?.submenu ?? [], "speed-effect-flash")?.checked).toBe(
			true,
		);
		expect(find(sub()?.submenu ?? [], "speed-effect-none")?.checked).toBe(
			false,
		);
		doc = run(doc, speedEffectCommand("seg_clip_a", null));
		expect(seg(doc, "seg_clip_a").props.speed_effect).toBeUndefined();
		const locked = {
			...trackOf(doc, "seg_clip_a"),
			locked: true,
		};
		const off = find(
			segmentMenu(state(doc), seg(doc, "seg_clip_a"), locked),
			"speed-effect",
		);
		expect(off?.disabled).toBe(true);
		expect(off?.submenu).toBeUndefined();
	});

	// covers(command): timeline-menu-value-graph
	test("값 그래프 in the clip menu: off without keyframes, on with them (video and text), its label follows the open graph", () => {
		const doc = sampleDocument();
		const item = (id: string, more?: Partial<MenuState>) =>
			find(
				segmentMenu(state(doc, more), seg(doc, id), trackOf(doc, id)),
				"value-graph",
			);
		expect(item("seg_clip_a")?.disabled).toBe(true);
		expect(item("seg_clip_a")?.reason).toBe("키프레임이 없는 조각입니다");
		expect(item("seg_title")?.disabled).toBeFalsy();
		expect(item("seg_title")?.label).toBe("값 그래프 보기");
		expect(item("seg_title")?.shortcut).toBe("⌥K");
		expect(item("seg_title", { graphFor: "seg_title" })?.label).toBe(
			"값 그래프 숨기기",
		);
		expect(item("seg_title", { mac: false })?.shortcut).toBe("Alt+K");
		const keyed = run(doc, {
			type: "keyframe.set",
			params: {
				segment_id: "seg_clip_a",
				prop: "opacity",
				at_us: 500_000,
				value: 0.5,
			},
		});
		expect(
			find(
				segmentMenu(
					state(keyed),
					seg(keyed, "seg_clip_a"),
					trackOf(keyed, "seg_clip_a"),
				),
				"value-graph",
			)?.disabled,
		).toBeFalsy();
	});

	// covers(command): timeline-menu-transform, timeline-menu-disable, timeline-menu-extract-audio, timeline-menu-gaps
	test("each builder is one batch the runner takes: mirror, rotate in 90° steps, off and on, extract, close gaps", () => {
		let doc = sampleDocument();
		doc = run(doc, mirrorCommand(seg(doc, "seg_clip_a")));
		expect(seg(doc, "seg_clip_a").props.flip_x).toBe(true);
		doc = run(doc, mirrorCommand(seg(doc, "seg_clip_a")));
		expect(seg(doc, "seg_clip_a").props.flip_x).toBe(false);
		for (const want of [90, 180, 270, 0]) {
			doc = run(doc, rotateCommand(seg(doc, "seg_clip_a")));
			expect(seg(doc, "seg_clip_a").props.rotation).toBe(want);
		}
		doc = run(doc, setDisabledCommand("seg_voice", true));
		expect(seg(doc, "seg_voice").disabled).toBe(true);
		doc = run(doc, setDisabledCommand("seg_voice", false));
		expect(seg(doc, "seg_voice").disabled).toBeUndefined();
		const before = doc.tracks.flatMap((t) => t.segments).length;
		doc = run(doc, extractAudioCommand("seg_clip_b"));
		expect(doc.tracks.flatMap((t) => t.segments).length).toBe(before + 1);
		expect(seg(doc, "seg_clip_b").props.volume).toBe(0);
		// a gap on the voice row: the voice moved to 3 s, then 모든 틈 닫기 brings it back to 0
		const voiceTrack = trackOf(doc, "seg_voice").id;
		doc = run(doc, {
			type: "segment.move",
			params: { segment_id: "seg_voice", at_us: 3_000_000 },
		});
		expect(seg(doc, "seg_voice").at_us).toBe(3_000_000);
		doc = run(doc, closeGapsCommand(voiceTrack));
		expect(seg(doc, "seg_voice").at_us).toBe(0);
	});

	// the settings dialog's key table lists what the menus show next to an item, so a key is not learned only by
	// opening a menu; 복합 조각 만들기 (⌥G) is a switched-off item with no key handler, so it has no row
	test("every key the menus show is a row of the settings dialog's key table", () => {
		const doc = sampleDocument();
		const s = state(doc, { hasCopy: true, hasAttributes: true });
		const menus = [
			...["seg_clip_a", "seg_voice", "seg_title"].map((id) =>
				segmentMenu(s, seg(doc, id), trackOf(doc, id)),
			),
			emptyMenu(s, trackOf(doc, "seg_title"), 9_000_000),
		];
		const noHandler = new Set(["compound"]);
		const shown = new Set<string>();
		const walk = (entries: readonly MenuEntry[]) => {
			for (const e of entries) {
				if (e.kind !== "item") continue;
				if (e.shortcut && !noHandler.has(e.id)) shown.add(e.shortcut);
				if (e.submenu) walk(e.submenu);
			}
		};
		for (const m of menus) walk(m);
		const table = new Set(SHORTCUTS.flatMap((x) => x.keys));
		const missing = [...shown]
			.map((k) => (k === "⌫" ? "Backspace" : k))
			.filter((k) => !table.has(k));
		expect(missing).toEqual([]);
		// the whole set, so a new menu key is noticed here too
		expect([...shown].sort()).toEqual(
			["⌘C", "⌘X", "⌘V", "⇧⌘C", "⇧⌘V", "⌫", "V", "⇧X", "⌃⇧S", "⌥K"].sort(),
		);
	});
});

describe("조각 다듬기 and 조각 교체", () => {
	// covers(command): timeline-menu-trim-replace
	test("set_source sets the range and the length follows; a replace plays the new file from its start, one batch", () => {
		let doc = sampleDocument();
		doc = run(doc, trimSourceCommand("seg_clip_a", 2_000_000, 3_000_000));
		const a = seg(doc, "seg_clip_a");
		expect(a.source).toEqual({ in_us: 2_000_000, out_us: 3_000_000 });
		expect(a.duration_us).toBe(1_000_000);
		// a 1.5 s file in place of clip b (it played 2 s): from its start for 1.5 s
		const fresh = {
			id: "asset_red",
			kind: "video",
			name: "red.mp4",
			source: { root: "project", path: "media/red.mp4", sha256: SHA },
			props: { duration_us: 1_500_000, width: 360, height: 640 },
		};
		const batch = replaceCommands(seg(doc, "seg_clip_b"), fresh);
		expect(batch.map((c) => c.type)).toEqual([
			"asset.replace",
			"segment.set_source",
		]);
		doc = run(doc, batch);
		const b = seg(doc, "seg_clip_b");
		expect(b.asset_id).toBe("asset_red");
		expect(b.source).toEqual({ in_us: 0, out_us: 1_500_000 });
	});
});

// f2b1d075e, da8078086: either route to a keyed clip's graph changes the same selection the menu reads.
test("each clip menu reflects the graph's current clip across direct and toggle transitions", () => {
	const base = sampleDocument();
	const doc = run(base, {
		type: "keyframe.set",
		params: {
			segment_id: "seg_clip_a",
			prop: "opacity",
			at_us: 500000,
			value: 0.5,
		},
	});
	const keyed = ["seg_clip_a", "seg_title"];
	const prior = valueGraph.get();
	try {
		for (const current of [null, ...keyed])
			for (const target of keyed) {
				setValueGraph(current);
				toggleValueGraph(target);
				const wanted = current === target ? null : target;
				expect(valueGraph.get()).toBe(wanted);
				for (const clip of keyed) {
					const menu = segmentMenu(
						state(doc, { graphFor: valueGraph.get() }),
						seg(doc, clip),
						trackOf(doc, clip),
					);
					expect(find(menu, "value-graph")?.label).toBe(
						clip === wanted ? "값 그래프 숨기기" : "값 그래프 보기",
					);
				}
			}
	} finally {
		setValueGraph(prior);
	}
});
