// A document against a style's numeric rules and its frame's layout. Pure: the daemon route, the CLI
// (`style check`) and tests call the same function. Errors fail the check; warnings are listed only.
// Items a person judges (tone, facts, screen matches the words) stay in the style's checklist with check null.
// Times are the segments' `at_us`/`duration_us`, the times the planner and the export draw. Word anchors are not read
// (one exception: `card_next_line` reads where the title card is bound, #1953):
// they are a binding that the timing commands (script.set_word_times, speech.align, script.estimate) resolve into
// `at_us`. `segment.set_anchors` binds and moves the segment to the bound word's measured time in the same command
// (#1043); a word without a time yet binds without moving, and the segment stays where it was until the time commands
// set it, so the check reports it there (README "대본 스타일 검사").
import {
	type Asset,
	captureSourceOf,
	documentDuration,
	type Segment,
	type Track,
	type VideoDocument,
} from "../document/index.ts";
import { canonicalJson } from "../kernel/index.ts";
import type { TextLayouter } from "../planner/text-layout.ts";
import { audioMixProfile, bgmBelowVoiceDb, HOOK_SPAN_US } from "./audio-mix.ts";
import { cardBinding, followsNextLine } from "./card-anchor.ts";
import {
	type Frame,
	frameForCanvas,
	type Style,
	type TrackRole,
} from "./catalog.ts";
import { enlargedCoversTitle, isEnlarged } from "./enlarged.ts";
import { subtitleSafeZoneItems } from "./subtitle-safe-zone.ts";
import { eojeolCount, subtitleLines, textWidthPx } from "./subtitles.ts";

export type CheckLevel = "error" | "warn";

/**
 * The most picture cuts of one source that may run back to back on the screen track (#1951, `capture_run`): the 4th
 * in a row warns. asset-discovery.md 「강조 단어 컷」 breaks a run of captures of one document with a meaning asset;
 * up to three crops of it (the wide view and two zooms) are the allowed answer. The number lives here, once.
 */
export const CAPTURE_RUN_MAX = 3;

/**
 * Characters one subtitle chunk aims at (#2071), spaces and punctuation counted: Korean subtitle guides count characters,
 * not 어절 (Netflix 16 with spaces at half a character, broadcast 14), and five 어절 are 15.5 to 20.2 characters. A chunk
 * over this is reported, not refused: the width check (`subtitle_one_line`) is the hard limit, and a name with its
 * title or a number with its unit may not be split.
 */
export const SUBTITLE_CHARS_TARGET = 15;
/** The most characters an exception may have (a chunk that cannot split into two parts of a second or more each). */
export const SUBTITLE_CHARS_MAX = 18;

/**
 * The share of the video the narration covers from which `bgm_audible` (#2154) expects the music to carry its own
 * `loudness_target_lufs`. The mixer ducks the music under every narration window (`duck_db`, with `attack_us` and
 * `release_us` in audio-mix.json), so when the narration leaves less than a tenth of the video free, the pauses between
 * lines are about a breath long and the music has no time to come back: the duck is on all the time and the music sits
 * the profile's gap plus the duck under the voice (20 dB for `spoken`, which a short with narration all through did not
 * let a person hear). This number is a judgment, not a measurement: 90 percent is where "nearly all of it" starts, the
 * check only warns, and the measurement of the exported file (audio-mix.md 「BGM」) stays the real test.
 */
export const BGM_AUDIBLE_NARRATION_SHARE = 0.9;

/** Characters the viewer reads in a chunk: code points of the text, a line break counted as one space. */
function chunkChars(text: string): number {
	return [...text.replace(/\s*\n\s*/gu, " ").trim()].length;
}

export interface StyleCheckItem {
	readonly id: string;
	readonly level: CheckLevel;
	readonly ok: boolean;
	readonly message: string;
	readonly value?: number | string;
	readonly limit?: number | string;
}

/** What the caller can give the check beyond the document. */
export interface StyleCheckOptions {
	/**
	 * Lays text out the way the export does (HarfBuzz over the project's fonts: `fontLayouter` in the daemon). The check of
	 * the subtitle boxes against the platform safe zones (`subtitle_safe_zone_*`, #2302) needs it, and core cannot read the
	 * project's fonts itself, so a caller without one (a test, a page) gets the report without those items.
	 */
	readonly text?: TextLayouter;
}

export interface StyleReport {
	readonly ok: boolean;
	readonly style: string;
	readonly frame: string;
	readonly duration_us: number;
	readonly checks: readonly StyleCheckItem[];
	/** The style's review list; `check` names the automatic item(s) or is null for a person. */
	readonly checklist: readonly { item: string; check: string | null }[];
}

// values and messages are for people (the 만들기 band, the CLI); ids stay as the stable keys (#1012, QA2 L10)
const sec = (us: number) => `${(us / 1e6).toFixed(2)}초`;
const range = (a: number, b: number) => `${sec(a)}~${sec(b)}`;

function tracksOf(doc: VideoDocument, frame: Frame, role: TrackRole): Track[] {
	const ids = new Set(
		frame.tracks.filter((t) => t.role === role).map((t) => t.id),
	);
	return doc.tracks.filter((t) => ids.has(t.id));
}

const end = (s: Segment) => s.at_us + s.duration_us;

interface Span {
	readonly from: number;
	readonly to: number;
}

/**
 * The stretches of 0..`duration` that no span covers and that last `min` or more, in time order. A stretch shorter
 * than `min` is dropped (a one-frame crack from rounding is not a black picture a person can see).
 */
function uncovered(
	spans: readonly Span[],
	duration: number,
	min: number,
): Span[] {
	const gaps: Span[] = [];
	let at = 0;
	for (const s of [...spans].sort((a, b) => a.from - b.from)) {
		if (at >= duration) break;
		const to = Math.min(s.from, duration);
		if (to - at >= min) gaps.push({ from: at, to });
		at = Math.max(at, s.to);
	}
	if (duration - at >= min) gaps.push({ from: at, to: duration });
	return gaps;
}

/** The item with the largest value, the first one of equals. */
function largest<T>(
	items: readonly T[],
	sizeOf: (item: T) => number,
): T | undefined {
	return items.reduce<T | undefined>(
		(a, x) => (a !== undefined && sizeOf(a) >= sizeOf(x) ? a : x),
		undefined,
	);
}

const assetOf = (doc: VideoDocument, s: Segment) =>
	doc.assets.find((a) => a.id === s.asset_id);

function textOf(doc: VideoDocument, s: Segment): string {
	const text = assetOf(doc, s)?.props.text;
	return typeof text === "string" ? text : "";
}

const idsOf = (segments: readonly Segment[]) =>
	segments.map((s) => s.id).join(", ");

/** The segments that are drawn: not on a hidden track, not switched off. */
const shownSegments = (tracks: readonly Track[]) =>
	tracks
		.filter((t) => !t.hidden)
		.flatMap((t) => t.segments)
		.filter((s) => s.disabled !== true);

/** Does the segment carry a CapCut transition into the next one (`segment.set_transition`)? The core only keeps it. */
function hasTransition(s: Segment): boolean {
	const owned = s.capcut?.owned_entries;
	return (
		Array.isArray(owned) &&
		owned.some(
			(e) =>
				typeof e === "object" &&
				e !== null &&
				!Array.isArray(e) &&
				e.list === "transitions",
		)
	);
}

/**
 * What a picture cut is a picture of, as a key that two cuts share when they show the same document: the capture the
 * asset says it was cut out of (`provenance.params.capture_source`, a sha256), else the asset's own file (its locator's
 * sha256: one asset on several cuts, or one file added twice). Only a picture has one: a video, a GIF, text or a
 * placeholder is not a capture crop, so it has none and ends a run. Undeclared crops of one capture are different files
 * with no link, so they are different keys: the check sees only what the document records.
 */
function captureKey(asset: Asset | undefined): string | undefined {
	if (asset?.kind !== "image") return undefined;
	return captureSourceOf(asset) ?? asset.source?.sha256;
}

/**
 * `next` continues the picture cut that ends with `last` (glossary 컷: what the viewer sees without a break). Segments of
 * one asset that follow each other with the same props and the same keyframes are one cut: that is what
 * `segment.split` makes, both halves keep the asset. A fade, an animation or a motion that differs between the two is
 * a difference the viewer sees, so it keeps them two cuts.
 */
function continues(last: Segment, next: Segment): boolean {
	return (
		last.asset_id === next.asset_id &&
		end(last) === next.at_us &&
		canonicalJson(last.props) === canonicalJson(next.props) &&
		canonicalJson(last.keyframes ?? null) ===
			canonicalJson(next.keyframes ?? null)
	);
}

/** Picture cuts of one source that follow each other: `cuts` of them, from segment `first` to segment `last`. */
interface CaptureRun {
	readonly key: string;
	readonly first: Segment;
	last: Segment;
	cuts: number;
}

/**
 * The runs of picture cuts of one source on the screen tracks (a gap between two cuts does not end the run). The screen
 * tracks are the frame's `screen` tracks only: unlike `screen_gap` there is no main-track fallback, and a picture on an
 * overlay track is not a screen cut. Segments of one cut (see `continues`) count once.
 */
function captureRuns(
	doc: VideoDocument,
	tracks: readonly Track[],
): CaptureRun[] {
	const assets = new Map(doc.assets.map((a) => [a.id, a]));
	const shown = shownSegments(tracks).sort((a, b) => a.at_us - b.at_us);
	const runs: CaptureRun[] = [];
	let open: CaptureRun | undefined;
	for (const s of shown) {
		const key = captureKey(assets.get(s.asset_id));
		if (key === undefined) open = undefined;
		else if (open?.key === key) {
			if (!continues(open.last, s)) open.cuts += 1;
			open.last = s;
		} else {
			open = { key, first: s, last: s, cuts: 1 };
			runs.push(open);
		}
	}
	return runs;
}

/** Letters and digits only, for comparing a title with the first spoken line. */
function normalize(text: string): string {
	return text.replace(/[^\p{L}\p{N}]/gu, "");
}

export function checkStyle(
	doc: VideoDocument,
	style: Style,
	frameData: Frame,
	options: StyleCheckOptions = {},
): StyleReport {
	// a document on another canvas shape (fullscreen 16:9) is judged with that shape's subtitle box
	const frame = frameForCanvas(frameData, doc.canvas);
	const checks: StyleCheckItem[] = [];
	const add = (
		level: CheckLevel,
		id: string,
		item: Omit<StyleCheckItem, "id" | "level">,
	) => checks.push({ id, level, ...item });
	const on = (role: TrackRole) =>
		tracksOf(doc, frame, role).flatMap((t) => t.segments);
	const frameUs = Math.ceil(
		(1_000_000 * doc.canvas.fps.den) / doc.canvas.fps.num,
	);
	const n = style.numeric;
	const duration = documentDuration(doc);

	add("error", "duration", {
		ok:
			duration >= n.duration_us.min &&
			duration <= (n.duration_us.max ?? Number.POSITIVE_INFINITY),
		value: sec(duration),
		limit:
			n.duration_us.max === undefined
				? `${sec(n.duration_us.min)} 이상`
				: range(n.duration_us.min, n.duration_us.max),
		message: "쇼츠 길이",
	});

	// a frame whose whole picture is one built composition (list-card): one finished video clip from 0 to the end
	if (frame.composition?.tool) {
		const clip = on("screen").find((s) => assetOf(doc, s)?.kind === "video");
		add("error", "composition", {
			ok:
				clip !== undefined &&
				clip.at_us <= 0 &&
				end(clip) >= duration - frameUs,
			value:
				clip === undefined
					? "컴포지션 클립 없음(composition.build, composition.render 뒤에 생김)"
					: `${sec(clip.at_us)}~${sec(end(clip))}`,
			limit: `0초~${sec(duration)}`,
			message: "컴포지션 클립이 영상 처음부터 끝까지 깔림",
		});
	}

	// title first: the top title lines, the card and the first script line say the same thing
	const titles = tracksOf(doc, frame, "title")
		.map((t) => t.segments[0])
		.filter((s): s is Segment => s !== undefined)
		.map((s) => textOf(doc, s));
	const firstLine = doc.script.lines[0]?.text ?? "";
	const cardSegs = on("card");
	const cardTitle = cardSegs
		.filter((s) => s.kind === "text")
		.map((s) => textOf(doc, s))[0];
	const same =
		titles.length > 0 &&
		normalize(titles.join("")) === normalize(firstLine) &&
		(cardTitle === undefined || normalize(cardTitle) === normalize(firstLine));
	// a frame without title lines (the HyperFrames frames, manim-dark) has nothing to compare
	if (frame.tracks.some((t) => t.role === "title"))
		add("error", "title_first", {
			ok: same,
			value: titles.join(" / "),
			limit: firstLine,
			message:
				"위 제목 = 제목 카드 = 대본 첫 줄(띄어쓰기와 문장 부호는 보지 않음)",
		});

	// the title card
	const cardEnd =
		cardSegs.length > 0 ? Math.max(...cardSegs.map(end)) : undefined;
	const cardStart =
		cardSegs.length > 0 ? Math.min(...cardSegs.map((s) => s.at_us)) : undefined;
	if (frame.card)
		add("error", "card", {
			ok: cardSegs.length > 0,
			message: "화면 틀의 제목 카드로 시작",
		});
	// #1953: the card opens at the first word of the first line with words after its title line, which `script.set` and
	// `script.insert_line` keep for a card that was there. A warning: the card may be bound to another line on purpose
	// (`frame.set_title` `next_line_id`, which is not recorded), and a document made before #1953 can hold the old
	// state, which the times do not show until the next timing command. The command answer has no warning slot.
	if (frame.card) {
		const binding = cardBinding(
			doc,
			new Set(frame.tracks.filter((t) => t.role === "card").map((t) => t.id)),
		);
		if (binding)
			add("warn", "card_next_line", {
				ok: followsNextLine(binding),
				value: binding.next
					? `단어 ${binding.word_id}(줄 ${binding.next.id})`
					: `단어 ${binding.word_id}(대본에 없음)`,
				limit: binding.following
					? `단어 ${binding.following.words[0]?.id}(제목 줄 ${binding.title.id} 다음에 단어가 있는 첫 줄 ${binding.following.id}의 첫 단어)`
					: `제목 줄 ${binding.title.id} 다음에 단어가 있는 줄이 없음`,
				message:
					"제목 카드가 제목 줄 다음에 단어가 있는 첫 줄의 첫 단어에서 열림(다른 줄을 골라 둔 것이면 그대로 두어도 됨)",
			});
	}

	// screen changes: cuts on the screen tracks, the card ending, keyframes on screen segments
	const screenTracks = tracksOf(doc, frame, "screen");
	const screen = screenTracks.flatMap((t) => t.segments);
	const changes = new Set<number>();
	for (const s of screen) {
		changes.add(s.at_us);
		changes.add(end(s));
		for (const list of Object.values(s.keyframes ?? {}))
			for (const k of list) changes.add(s.at_us + k.at_us);
	}
	// the first scene starts as the card opens: the next line's first word, end_offset_us before the card ends
	const opens =
		cardEnd !== undefined && frame.card
			? cardEnd - frame.card.end_offset_us
			: cardEnd;
	if (opens !== undefined) changes.add(opens);
	const sorted = [...changes]
		.filter((t) => t > 0 && t < duration)
		.sort((a, b) => a - b);
	const firstChange = opens ?? sorted[0];
	if (n.first_change_max_us !== undefined)
		add("error", "first_change", {
			ok: firstChange !== undefined && firstChange <= n.first_change_max_us,
			value: firstChange === undefined ? "없음" : sec(firstChange),
			limit: `${sec(n.first_change_max_us)} 이내`,
			message: frame.card
				? "제목 카드가 열리면서 첫 화면이 시작(다음 줄 첫 단어)"
				: "화면 영역의 첫 변화",
		});
	let longest = 0;
	let longestAt = 0;
	let mark = cardStart ?? 0;
	for (const next of [...sorted, duration]) {
		if (next - mark > longest) {
			longest = next - mark;
			longestAt = mark;
		}
		mark = next;
	}
	const still = (limit: number) => ({
		ok: screen.length > 0 && longest <= limit,
		value: `${sec(longest)}(${sec(longestAt)}부터)`,
		limit: `${sec(limit)} 이하`,
	});
	if (n.screen_state_max_us !== undefined)
		add("error", "screen_state", {
			...still(n.screen_state_max_us),
			message: "화면 영역이 그대로인 가장 긴 시간",
		});
	if (n.screen_state_target_us !== undefined)
		add("warn", "screen_state_target", {
			...still(n.screen_state_target_us),
			message: "화면 영역이 그대로인 가장 긴 시간(권장)",
		});

	// 화면 트랙 틈 (#1813): time no segment of the screen track covers draws nothing there, a black picture. A warning:
	// the person decides whether a stretch is meant (a held black beat). The screen track is the frame's `screen` track
	// (the document's main track when the frame's is gone); a document with neither has nothing to judge. The judged
	// time runs 0..the document's end. The opening is not judged here: 0..the title card's opening (`opens`, where the
	// first scene must start) when the document has a card, else 0..the style's `first_change_max_us` (the first screen
	// change the style allows, which `first_change` judges). A style with neither is judged from 0. A stretch shorter
	// than one frame at the document's fps is not a gap. A frame whose whole picture is one built clip (list-card) has
	// the `composition` item, which already asks for that clip from 0 to the end, so it gets no second item.
	const gapTracks =
		screenTracks.length > 0 ? screenTracks : doc.tracks.filter((t) => t.main);
	if (!frame.composition?.tool && gapTracks.length > 0) {
		const covered: Span[] = gapTracks.flatMap((t) =>
			t.segments.map((x) => ({ from: x.at_us, to: end(x) })),
		);
		const opening = opens ?? n.first_change_max_us;
		if (opening !== undefined) covered.push({ from: 0, to: opening });
		const gaps = uncovered(covered, duration, frameUs);
		const widest = largest(gaps, (g) => g.to - g.from);
		add("warn", "screen_gap", {
			ok: gaps.length === 0,
			value: widest
				? `틈 ${gaps.length}곳, 가장 긴 ${sec(widest.to - widest.from)}(${sec(widest.from)}부터)`
				: "틈 없음",
			limit: `한 프레임(${sec(frameUs)}) 이상 비는 시간 없음`,
			message: "화면 트랙에 조각이 없는 시간(틈, 검은 화면)이 없음",
		});
	}

	// 같은 원본 캡처의 연속 (#1951): picture cuts of one source that run back to back on the screen track. A warning, like
	// screen_gap: three crops of one capture (the wide view and two zooms) are the answer 「강조 단어 컷」 gives, and the
	// person decides whether a longer stretch is meant (a long table read down). Nothing to judge without a picture cut.
	// The source is what the document records (see `captureKey`); it does not look at pixels. A cut is what the viewer
	// sees (see `continues`): the halves of one split picture are one cut.
	const runs = captureRuns(doc, screenTracks);
	const longestRun = largest(runs, (r) => r.cuts);
	if (longestRun) {
		const over = runs.filter((r) => r.cuts > CAPTURE_RUN_MAX);
		const { first, last } = longestRun;
		add("warn", "capture_run", {
			ok: over.length === 0,
			value: `${over.length > 0 ? `넘는 곳 ${over.length}곳, ` : ""}가장 긴 같은 원본 ${longestRun.cuts}컷(${first === last ? first.id : `${first.id}~${last.id}`}, ${range(first.at_us, end(last))})`,
			limit: `같은 원본의 사진 컷이 연달아 ${CAPTURE_RUN_MAX}컷 이하`,
			message:
				"같은 원본에서 나온 사진 컷(캡처 하나를 잘라 쓴 컷 포함)이 기준 수를 넘게 연달아 이어지지 않음(말하는 단어에 맞는 다른 시각 자료로 끊는다)",
		});
	}

	// subtitles
	const subs = on("subtitle");
	const rules = n.subtitle;
	const box = frame.regions.subtitle;
	// a style without subtitle rules (motion-graphics) or a frame without subtitles is not judged on them
	if (rules && box) {
		const tooMany = subs.filter(
			(s) => eojeolCount(textOf(doc, s)) > rules.max_words,
		);
		add("error", "subtitle_words", {
			ok: subs.length > 0 && tooMany.length === 0,
			value:
				subs.length === 0
					? "자막 없음"
					: tooMany.length > 0
						? `넘는 덩어리 ${idsOf(tooMany)}`
						: `덩어리 ${subs.length}개`,
			limit: `${rules.max_words}어절 이하`,
			message: "자막 덩어리마다 어절 수",
		});
		// 자막 글자 수 (#2071): a warning, since a chunk over the target may be right (the person decides, the record keeps why).
		const chars = subs.map((s) => ({ s, n: chunkChars(textOf(doc, s)) }));
		const long = chars.filter((c) => c.n > SUBTITLE_CHARS_TARGET);
		const tooLong = long.filter((c) => c.n > SUBTITLE_CHARS_MAX);
		const longest = largest(chars, (c) => c.n);
		add("warn", "subtitle_chars", {
			ok: long.length === 0,
			value:
				subs.length === 0
					? "자막 없음"
					: long.length > 0
						? `${SUBTITLE_CHARS_TARGET}자 넘는 덩어리 ${long.length}개(${SUBTITLE_CHARS_MAX}자 넘는 것 ${tooLong.length}개), 가장 긴 ${longest?.n}자(${longest?.s.id}, ${sec(longest?.s.at_us ?? 0)})`
						: `가장 긴 ${longest?.n}자`,
			limit: `${SUBTITLE_CHARS_TARGET}자 이하(공백과 부호 포함), 폭 안에서 ${SUBTITLE_CHARS_MAX}자까지 예외`,
			message:
				"자막 덩어리마다 글자 수(도입부와 CTA는 쪼개지 않고 폭 안에서만 허용, 쪼개서 1초 미만이 되면 쪼개지 않는다)",
		});
		const wide = subs.filter((s) => {
			const text = textOf(doc, s);
			const size = Number(assetOf(doc, s)?.props.font_size ?? 58);
			return (
				text.includes("\n") ||
				textWidthPx(text, size) > box.max_width * subtitleLines(box, rules)
			);
		});
		if (rules.one_line)
			add("error", "subtitle_one_line", {
				ok: wide.length === 0,
				value: wide.length > 0 ? `넘치는 덩어리 ${idsOf(wide)}` : "모두 한 줄",
				limit: `폭 ${box.max_width * subtitleLines(box, rules)}px`,
				message: "자막 덩어리가 상자 한 줄에 들어감",
			});
		const avg =
			subs.length > 0
				? subs.reduce((a, s) => a + s.duration_us, 0) / subs.length
				: 0;
		add("warn", "subtitle_avg", {
			ok: avg >= rules.avg_us.min && avg <= rules.avg_us.max,
			value: sec(avg),
			limit: `${range(rules.avg_us.min, rules.avg_us.max)}(목표 ${sec(rules.target_us)})`,
			message: "자막 덩어리 평균 길이",
		});
		// 안전 영역 (#2302): the boxes of the chunks that are drawn (a hidden track or a disabled chunk is not), per platform
		if (options.text)
			checks.push(
				...subtitleSafeZoneItems(
					doc,
					shownSegments(tracksOf(doc, frame, "subtitle")),
					options.text,
				),
			);
		if (cardEnd !== undefined && cardStart !== undefined) {
			const under = subs.filter((s) => s.at_us < cardEnd && end(s) > cardStart);
			add("error", "card_no_subtitle", {
				ok: under.length === 0,
				value: under.length > 0 ? `겹치는 자막 ${idsOf(under)}` : "없음",
				message: "제목 카드가 떠 있는 동안 자막 없음",
			});
		}
	}

	// 크게 보이기 (#1672): the title lines are empty while an enlarged screen segment covers them (the document rule keeps
	// that, so a failure means a person cut the title by hand), and a style that says `enlarged_scene: "cut"` joins the
	// enlarged segment to its neighbours by cut. Nothing to judge without an enlarged segment.
	const enlarged = screenTracks.flatMap((t) =>
		t.segments.filter((s) => isEnlarged(frame, t, s)),
	);
	if (enlarged.length > 0 && enlargedCoversTitle(frame)) {
		const lines = on("title");
		const shown = enlarged.flatMap((e) =>
			lines
				.filter((l) => l.at_us < end(e) && end(l) > e.at_us)
				.map(
					(l) =>
						`${l.id}(${range(Math.max(l.at_us, e.at_us), Math.min(end(l), end(e)))})`,
				),
		);
		add("error", "enlarged_title", {
			ok: shown.length === 0,
			value:
				shown.length > 0
					? `제목이 남은 구간 ${shown.join(", ")}`
					: `크게 보인 조각 ${enlarged.length}개, 제목 없음`,
			message: "크게 보인 조각이 떠 있는 동안 제목 줄이 비어 있음",
		});
	}
	if (enlarged.length > 0 && style.transitions.enlarged_scene === "cut") {
		// a transition belongs to the segment before the cut (CapCut): look at each pair where one of the two is enlarged
		const joined = screenTracks.flatMap((t) => {
			const list = [...t.segments].sort((a, b) => a.at_us - b.at_us);
			return list.flatMap((a, i) => {
				const b = list[i + 1];
				return b &&
					isEnlarged(frame, t, a) !== isEnlarged(frame, t, b) &&
					hasTransition(a)
					? [`${a.id} -> ${b.id}`]
					: [];
			});
		});
		add("error", "enlarged_cut", {
			ok: joined.length === 0,
			value:
				joined.length > 0
					? `전환이 있는 이음 ${joined.join(", ")}`
					: `크게 보인 조각 ${enlarged.length}개, 앞뒤 모두 컷`,
			message: "크게 보인 조각과 이웃한 조각은 컷으로 이음(전환 없음)",
		});
	}

	// audio
	const mix =
		(doc.style === style.id && doc.frame === frame.id
			? doc.template_snapshot?.mix
			: undefined) ?? audioMixProfile(style.audio.mix_profile);
	const narration = on("narration");
	if (style.audio.narration !== "optional")
		add("error", "narration", {
			ok: narration.some((s) => s.kind === "audio"),
			message: "완성된 나레이션 조각(자리 표시가 아님)",
		});
	// 음량 맞춤 (#1391): the narration pieces carry the style profile's target, the source of the exported file's level.
	// A warning: a narration made before the target existed, or a target set on purpose, is the person's call.
	const spoken = narration.filter((s) => s.kind === "audio");
	if (spoken.length > 0) {
		const wanted = mix.target_lufs;
		const off = spoken.filter((s) => {
			const t = s.props.loudness_target_lufs;
			return typeof t !== "number" || Math.abs(t - wanted) > 0.05;
		});
		add("warn", "narration_loudness", {
			ok: off.length === 0,
			value:
				off.length === 0
					? `${wanted} LUFS`
					: `조각 ${off.length}개가 목표와 다름`,
			limit: `${wanted} LUFS`,
			message:
				"나레이션이 스타일의 목표 음량에 맞춰짐(음량 맞춤, 다시 합성하면 자동으로 맞춘다)",
		});
	}
	// 효과음 하한 (#1673): the floor of audio-mix.md 「효과음」, at least one sound effect and one that starts in the hook
	// span. A warning like narration_loudness: a person may drop the sounds of one video on purpose (the review record
	// keeps that choice), and the pairing with a screen event stays a person's call. A frame without an sfx track is
	// not judged, and neither is a style whose `audio.sfx` is "optional" (tap-skit: its sound is the filmed taps).
	// Sounds are counted where the commands put them: on the frame's sfx track, and on the audio tracks
	// that are not the frame's own, where `segment.insert` puts a sound from the editor and the alignment puts a sound
	// that would overlap another (`putRetimed`). A muted track is not heard, so it does not count. The document does
	// not say what a sound is, so music a person put on such a track counts too.
	if (
		style.audio.sfx !== "optional" &&
		frame.tracks.some((t) => t.role === "sfx")
	) {
		const roles = new Map(frame.tracks.map((t) => [t.id, t.role]));
		const sounds = doc.tracks
			.filter(
				(t) =>
					t.type === "audio" &&
					!t.muted &&
					(roles.get(t.id) ?? "sfx") === "sfx",
			)
			.flatMap((t) => t.segments)
			.filter((s) => s.kind === "audio");
		const inHook = sounds.filter((s) => s.at_us < HOOK_SPAN_US);
		add("warn", "sfx", {
			ok: sounds.length > 0 && inHook.length > 0,
			value:
				sounds.length === 0
					? "효과음 없음"
					: `효과음 ${sounds.length}개, 훅 구간 안 ${inHook.length}개`,
			limit: `1개 이상, 처음 ${sec(HOOK_SPAN_US)} 안에 1개 이상`,
			message: "효과음이 있고 훅 구간 안에 하나 이상 있음",
		});
	}
	if (style.audio.bgm === "always") {
		const bgm = on("bgm");
		const covered = bgm.reduce(
			(a, s) => a + Math.min(end(s), duration) - Math.max(0, s.at_us),
			0,
		);
		const tail = bgm.some(
			(s) => end(s) >= duration && s.at_us <= duration - 500_000,
		);
		add("error", "bgm", {
			ok: bgm.length > 0 && covered >= duration * 0.95 && tail,
			value:
				duration > 0
					? `${Math.round((covered / duration) * 100)}%, 마지막 0.5초에 ${tail ? "있음" : "없음"}`
					: "0%",
			limit: "95% 이상, 마지막 0.5초에도",
			message: "배경 음악이 쇼츠 전체에 깔림",
		});
	}

	// BGM이 들리는지 (#2154): `bgm` only sees that music is laid, not that it can be heard. When the narration fills
	// the video the mixer keeps the music ducked, and it sits the frame's gap plus the duck under the voice (20 dB with
	// the spoken profile), which a person did not hear in a short that passed `bgm` at 100 percent. A music piece with its
	// own `loudness_target_lufs` is the answer audio-mix.md 「BGM」 gives (the mixer leaves such a target as it is). A
	// document-only judgment, like `sfx`: no audio is rendered or measured, so it warns and the measurement of the
	// exported file stays the real test. The narration share is the time its pieces cover (overlaps once), taken from the
	// pieces and not from the word windows the mixer ducks on, which are narrower when every line is timed. The gap and
	// the duck are the profile's (audio-mix.json) and the frame's own; a gap that stays inside the profile's own
	// `bgm_below_voice_db` is audible (`product-stage` puts the music 0 dB under, 6 dB with the duck), and a profile
	// without a duck (`music`) never keeps the music down. Nothing to judge without narration, without music that is
	// heard (a muted track, a disabled piece, a placeholder) or without a duration.
	const music = tracksOf(doc, frame, "bgm")
		.filter((t) => !t.muted)
		.flatMap((t) => t.segments)
		.filter((s) => s.kind === "audio" && s.disabled !== true);

	if (
		duration > 0 &&
		spoken.length > 0 &&
		music.length > 0 &&
		mix.duck_db !== 0
	) {
		const free = uncovered(
			spoken
				.map((s) => ({
					from: Math.max(0, s.at_us),
					to: Math.min(end(s), duration),
				}))
				.filter((s) => s.to > s.from),
			duration,
			1,
		).reduce((a, g) => a + (g.to - g.from), 0);
		const share = (duration - free) / duration;
		const percent = `${Math.round(share * 1000) / 10}%`;
		const ducked = bgmBelowVoiceDb(mix, frame) + Math.abs(mix.duck_db);
		const bare = music.filter(
			(s) => typeof s.props.loudness_target_lufs !== "number",
		);
		const muffled =
			share >= BGM_AUDIBLE_NARRATION_SHARE && ducked > mix.bgm_below_voice_db;
		add("warn", "bgm_audible", {
			ok: !muffled || bare.length === 0,
			value: !muffled
				? share < BGM_AUDIBLE_NARRATION_SHARE
					? `나레이션 ${percent}`
					: `나레이션 ${percent}, 덕킹이 걸려도 BGM이 목소리보다 약 ${Math.round(ducked * 10) / 10}dB 아래`
				: bare.length === 0
					? `나레이션 ${percent}, BGM 조각 ${music.length}개 모두 음량 목표 있음`
					: `나레이션 ${percent}, 덕킹이 계속 걸려 BGM이 목소리보다 약 ${Math.round(ducked * 10) / 10}dB 아래, 음량 목표 없는 BGM 조각 ${bare.length}개`,
			limit: `나레이션 ${Math.round(BGM_AUDIBLE_NARRATION_SHARE * 100)}% 미만이거나 BGM 조각마다 loudness_target_lufs`,
			message:
				"나레이션이 영상 대부분을 채워도 BGM이 들림(덕킹이 계속 걸려 BGM이 가려질 수 있다. BGM 조각의 loudness_target_lufs를 정하고 내보낸 파일에서 BGM이 목소리보다 몇 dB 아래인지 잰다. .agents/skills/fishcut/references/audio-mix.md 「BGM」)",
		});
	}

	// planned vs measured
	const anchored = doc.tracks
		.flatMap((t) => t.segments)
		.filter((s) => s.anchors);
	const planned = anchored.filter((s) => s.timing !== "measured");
	add("warn", "timing_measured", {
		ok: planned.length === 0,
		value:
			planned.length === 0
				? `단어에 묶인 조각 ${anchored.length}개 모두 실측`
				: `추정 시각 ${planned.length}개`,
		message:
			"단어에 묶인 조각이 정렬한 나레이션을 따름(다시 합성했으면 speech.align을 부른다)",
	});

	return {
		ok: checks.every((c) => c.ok || c.level === "warn"),
		style: style.id,
		frame: frame.id,
		duration_us: duration,
		checks,
		checklist: style.checklist,
	};
}
