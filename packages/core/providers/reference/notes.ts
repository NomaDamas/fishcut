// The notes a job leaves on a reference: an analysis leaves one per 편집점 and one per 전사 line, a 소리 분리 one per
// 효과음 후보, each at its time on the reference. Plain text and times only; the daemon turns them into note.add
// commands with `reference_id`. One rule for the words, so the screen, the CLI and the tests read the same text. Each
// job replaces only its own notes (author system and its own prefixes), so running one does not drop the other's.
import type { RecordSfx } from "./analysis-record.ts";
import type { SfxCandidate } from "./sfx.ts";
import type { ReferenceResult } from "./types.ts";

export interface AnalysisNote {
	readonly at_us: number;
	readonly text: string;
}

/** Text of a 편집점 note: the 컷 that starts there and how long the 컷 before it lasted. */
export const CUT_NOTE_PREFIX = "편집점";
/** Text of a 전사 note: what is said from that time. */
export const TRANSCRIPT_NOTE_PREFIX = "전사";
/** Text of a 효과음 후보 note: a short sound jumps out of the 배경음 there. */
export const SFX_NOTE_PREFIX = "효과음 후보";

const starts = (text: string, prefixes: readonly string[]) =>
	prefixes.some((p) => text.startsWith(`${p}:`));

/** A note an analysis (reference.analyze) left: author system, 편집점 or 전사. */
export function isAnalysisNote(note: {
	readonly author: string;
	readonly text: string;
}): boolean {
	return (
		note.author === "system" &&
		starts(note.text, [CUT_NOTE_PREFIX, TRANSCRIPT_NOTE_PREFIX])
	);
}

/** A note a 소리 분리 (reference.separate) left: author system, 효과음 후보. */
export function isSfxNote(note: {
	readonly author: string;
	readonly text: string;
}): boolean {
	return note.author === "system" && starts(note.text, [SFX_NOTE_PREFIX]);
}

/** Notes for the 효과음 후보 of one 소리 분리, in time order. */
export function sfxNotes(candidates: readonly SfxCandidate[]): AnalysisNote[] {
	return candidates
		.slice()
		.sort((a, b) => a.at_us - b.at_us)
		.map((c) => ({
			at_us: c.at_us,
			text: `${SFX_NOTE_PREFIX}: 배경음 +${c.rise_db} dB`,
		}));
}

/**
 * Notes for the 효과음 후보 of a rea-video 분석 기록: the sounds rea-video typed (`pop`, `ding`, ...), replacing the
 * loudness candidates, which mistake every beat of a music bed for a sound (44 false positives on the 2026-11-18 pilot
 * against one real `pop`). Same prefix, so a later 소리 분리 or analysis replaces them as 효과음 후보 notes.
 */
export function reaSfxNotes(events: readonly RecordSfx[]): AnalysisNote[] {
	return events
		.slice()
		.sort((a, b) => a.at_us - b.at_us)
		.map((e) => ({
			at_us: e.at_us,
			text: `${SFX_NOTE_PREFIX}: ${e.type} (rea-video${e.level_db === null ? "" : `, ${e.level_db} dB`}${e.anchor ? `, ${e.anchor}` : ""})`,
		}));
}

function seconds(us: number): string {
	return `${(us / 1e6).toFixed(2)}초`;
}

/** Notes for one analysis, in time order (a 편집점 before a 전사 line at the same time). */
export function analysisNotes(result: ReferenceResult): AnalysisNote[] {
	const out: (AnalysisNote & { order: number })[] = [];
	let previous = 0;
	result.cuts_us.forEach((at_us, i) => {
		out.push({
			at_us,
			text: `${CUT_NOTE_PREFIX}: 컷 ${i + 2} 시작, 앞 컷 ${seconds(at_us - previous)}`,
			order: 0,
		});
		previous = at_us;
	});
	for (const line of result.lines)
		out.push({
			at_us: line.start_us,
			text: `${TRANSCRIPT_NOTE_PREFIX}: ${line.text}`,
			order: 1,
		});
	return out
		.sort((a, b) => a.at_us - b.at_us || a.order - b.order)
		.map(({ at_us, text }) => ({ at_us, text }));
}
