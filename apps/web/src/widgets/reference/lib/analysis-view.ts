// Source-time annotations, derived from existing reference notes. No second document or inferred clip lengths.
import type { Note } from "@fishcut/core/document";
import {
	CUT_NOTE_PREFIX,
	isAnalysisNote,
	isSfxNote,
} from "@fishcut/core/providers/reference/notes";
import { formatTime } from "@/shared/lib";

/**
 * The 노트 종류 of a reference note (glossary, #2198): what an analysis left (편집점, 전사, 효과음 후보), what the person
 * wrote (내가 쓴 것, author human, whatever its text starts with) and any other note (다른 노트: an agent's note, a
 * system note with no analysis prefix). The 분석 작업면's chips, list and lanes and the panel's note list use them.
 */
export const NOTE_KINDS = [
	"편집점",
	"전사",
	"효과음 후보",
	"내가 쓴 것",
	"다른 노트",
] as const;
export type NoteKind = (typeof NOTE_KINDS)[number];

export function noteKind(note: Note): NoteKind {
	if (isSfxNote(note)) return "효과음 후보";
	if (isAnalysisNote(note))
		return note.text.startsWith(`${CUT_NOTE_PREFIX}:`) ? "편집점" : "전사";
	return note.author === "human" ? "내가 쓴 것" : "다른 노트";
}

/** A stretch of a video as its two times; one time when it has no end. */
export const spanText = (from: number, to?: number) =>
	to === undefined ? formatTime(from) : `${formatTime(from)}-${formatTime(to)}`;

export const noteTime = (n: Note) => spanText(n.at_us, n.end_us);

export const lengthOf = (
	asset: { props: { duration_us?: unknown } } | undefined,
) =>
	typeof asset?.props.duration_us === "number"
		? asset.props.duration_us
		: undefined;

/** Pauses every player inside `root`. */
export function pauseAll(root: HTMLElement | null) {
	for (const media of root?.querySelectorAll<HTMLMediaElement>("video,audio") ??
		[])
		media.pause();
}

/** A kind's test hook and chip key (`analysis-kind-<key>`), ASCII so selectors stay plain. */
export const NOTE_KIND_KEY: { readonly [kind in NoteKind | "전체"]: string } = {
	전체: "all",
	편집점: "cut",
	전사: "transcript",
	"효과음 후보": "sfx",
	"내가 쓴 것": "mine",
	"다른 노트": "other",
};

/** The kinds with a chip and a lane even when empty; 다른 노트 shows only when a note has it. */
export const SHOWN_KINDS: readonly NoteKind[] = NOTE_KINDS.filter(
	(k) => k !== "다른 노트",
);

/**
 * The note the player is on (the list follows it, #2198 A2): the last of `notes` (in time order) that starts at or
 * before `timeUs`. A seek to a note's time makes it the current one; before the first note there is none.
 */
export function currentNote(
	notes: readonly Note[],
	timeUs: number,
): Note | undefined {
	let found: Note | undefined;
	for (const n of notes) {
		if (n.at_us > timeUs) break;
		found = n;
	}
	return found;
}

/** The default range of a new note on the 분석 작업면: the first 3 s, the hook (#904), or the
 * whole video when it is shorter. Seconds as the range fields show them. */
export const DEFAULT_SPAN_US = 3_000_000;
export function defaultRangeEnd(durationUs: number | undefined): string {
	return sourceSeconds(
		durationUs !== undefined && durationUs > 0
			? Math.min(DEFAULT_SPAN_US, durationUs)
			: DEFAULT_SPAN_US,
	);
}

/** `sourceSeconds` rounds to 1 ms, so a typed end can overshoot a duration that has a sub-ms part by up to 500 us.
 * Such overshoot is clamped to the duration; a real overshoot stays invalid. */
const ROUNDING_US = 500;

/** `pinned` is the selected note's exact times. A field still showing the text made from them keeps the exact
 * microseconds, so editing only the text or attaching feedback to a note time does not move it by sub-ms. */
export type PinnedTimes = {
	start: string;
	at: number;
	end: string;
	endUs?: number;
};

export function pinnedTimes(note: Note | undefined): PinnedTimes | undefined {
	if (!note) return;
	return {
		start: sourceSeconds(note.at_us),
		at: note.at_us,
		end: note.end_us === undefined ? "" : sourceSeconds(note.end_us),
		endUs: note.end_us,
	};
}

export function sourceRange(
	start: string,
	end: string,
	durationUs: number,
	pinned?: PinnedTimes,
): { start: number; end?: number } | undefined {
	if (!start.trim()) return;
	const from = Number(start);
	if (!Number.isFinite(from) || from < 0) return;
	const clamp = (us: number) =>
		us > durationUs && us - durationUs <= ROUNDING_US ? durationUs : us;
	const at =
		pinned && start === pinned.start
			? pinned.at
			: clamp(Math.round(from * 1e6));
	if (at > durationUs) return;
	if (!end.trim()) return { start: at };
	const to = Number(end);
	if (!Number.isFinite(to)) return;
	const finish =
		pinned && end === pinned.end && pinned.endUs !== undefined
			? pinned.endUs
			: clamp(Math.round(to * 1e6));
	if (finish <= at || finish > durationUs) return;
	return { start: at, end: finish };
}

export const sourceSeconds = (us: number) =>
	String(Number((us / 1e6).toFixed(3)));

/** Stack intersecting annotations so a point cannot hide a span's click target. The padding is only a display
 * footprint for the diamond, not an inferred duration or a value written to the note. */
export function annotationLanes(
	notes: readonly Note[],
	durationUs: number,
): { note: Note; lane: number }[] {
	const ends: number[] = [];
	const pad = Math.max(1, durationUs / 40);
	return [...notes]
		.sort((a, b) => a.at_us - b.at_us)
		.map((note) => {
			const start = Math.max(0, note.at_us - pad);
			let lane = ends.findIndex((end) => end < start);
			if (lane < 0) lane = ends.length;
			ends[lane] = (note.end_us ?? note.at_us) + pad;
			return { note, lane };
		});
}
