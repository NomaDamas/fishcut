// 내 메모 written in the 후보 상세 but not saved yet (#2420). The memo is saved by its button only, so the typed text is
// kept per candidate on this device (a view setting, like `widgets/reference/lib/analysis-choice.ts`): it comes back
// when another candidate is chosen, the page is left, or the window is closed and opened again. It is not document or
// candidate data. Saving the candidate with the memo (the button, the bookmark, 가져가 분석) takes the draft away.
import { readViewSetting, writeViewSetting } from "@/shared/lib";

const KEY = "fishcut.discovery-memo-drafts";
/** The drafts kept at most; the oldest one goes first (a draft of a candidate that expired is never read again). */
const LIMIT = 50;

function readAll(): Record<string, string> {
	const raw = readViewSetting(KEY);
	if (!raw) return {};
	try {
		const v: unknown = JSON.parse(raw);
		if (typeof v !== "object" || v === null || Array.isArray(v)) return {};
		return Object.fromEntries(
			Object.entries(v).filter(
				(e): e is [string, string] => typeof e[1] === "string",
			),
		);
	} catch {
		return {};
	}
}

/** The unsaved memo of this candidate, or undefined when it has none. */
export function readMemoDraft(candidateId: string): string | undefined {
	return readAll()[candidateId];
}

/** `text` is saved now. What was typed after it stays a draft. */
export function savedMemoDraft(candidateId: string, text: string): void {
	if (readMemoDraft(candidateId) === text) writeMemoDraft(candidateId, null);
}

/** Keeps `text` as the candidate's draft; `null` takes the draft away. */
export function writeMemoDraft(candidateId: string, text: string | null): void {
	const all = readAll();
	delete all[candidateId];
	if (text !== null) all[candidateId] = text;
	const kept = Object.entries(all).slice(-LIMIT);
	writeViewSetting(
		KEY,
		kept.length ? JSON.stringify(Object.fromEntries(kept)) : null,
	);
}
