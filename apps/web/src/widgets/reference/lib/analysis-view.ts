// How the 레퍼런스 panel and 같이 보기 read a reference and its notes: the note's kind, its time and the length, all from
// the document.
import type { Asset, Note } from "@fishcut/core/document";
import {
	CUT_NOTE_PREFIX,
	isAnalysisNote,
	isSfxNote,
} from "@fishcut/core/providers/reference/notes";
import { formatTime } from "@/shared/lib";

/**
 * The 노트 종류 of a reference note (glossary, #2198): what an analysis left (편집점, 전사, 효과음 후보), what the person
 * wrote (내가 쓴 것, author human, whatever its text starts with) and any other note (다른 노트: an agent's note, a
 * system note with no analysis prefix).
 */
export type NoteKind =
	| "편집점"
	| "전사"
	| "효과음 후보"
	| "내가 쓴 것"
	| "다른 노트";

export function noteKind(note: Note): NoteKind {
	if (isSfxNote(note)) return "효과음 후보";
	if (isAnalysisNote(note))
		return note.text.startsWith(`${CUT_NOTE_PREFIX}:`) ? "편집점" : "전사";
	return note.author === "human" ? "내가 쓴 것" : "다른 노트";
}

/** A note's time, or both ends of a 구간 노트. */
export const noteTime = ({ at_us, end_us }: Note): string =>
	end_us === undefined
		? formatTime(at_us)
		: `${formatTime(at_us)}-${formatTime(end_us)}`;

export const lengthOf = (asset: Asset): number | undefined =>
	typeof asset.props.duration_us === "number"
		? asset.props.duration_us
		: undefined;
