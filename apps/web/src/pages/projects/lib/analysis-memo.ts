// 내 메모 under an analysis' 출처 (#2859): the memo of the 후보 of the analysed video, the same one 레퍼런스 찾기 shows.
// The daemon has no memo of its own: it is the candidate's `user_notes`, and a link that is no candidate yet is
// imported first. So a reference whose memo is saved is a saved candidate (it is in the 레퍼런스 보관함).
import type { ProjectSource } from "@fishcut/core/protocol";
import { plainLine } from "@/entities/project/lib/analysis.ts";
import { DiscoverError, discover } from "./discover.ts";
import { readMemoDraft, writeMemoDraft } from "./memo-drafts.ts";

/** The most a memo can hold (the daemon refuses more). */
export const MEMO_LIMIT = 10_000;

/** One request to `/api/discover`; tests give their own. */
export type MemoRequest = <T>(path: string, body?: unknown) => Promise<T>;

const ask: MemoRequest = (path, body) => discover(path, body, () => undefined);

interface Noted {
	id: string;
	user_notes: string;
}
const one = (id: string) => `candidates/${encodeURIComponent(id)}`;

/**
 * The stored memo of the candidate `id`, or null when the link is no candidate yet. Throws when it cannot be read: an
 * unread memo is not an empty one, and nothing may be written over it.
 */
export async function readMemo(
	id: string,
	remote: boolean,
	request: MemoRequest = ask,
): Promise<string | null> {
	// the remote address has no read of one candidate (server README, 보안): its saved list is what it can see
	if (remote) {
		const { candidates } = await request<{ candidates: Noted[] }>("saved");
		return candidates.find((c) => c.id === id)?.user_notes ?? null;
	}
	try {
		const { candidate } = await request<{ candidate: Noted }>(one(id));
		return candidate.user_notes;
	} catch (error) {
		if (error instanceof DiscoverError && error.status === 404) return null;
		throw error;
	}
}

/**
 * What the field opens with: the candidate's unsaved draft, written here or on 레퍼런스 찾기, else the stored memo. A
 * draft that says what is stored is dropped.
 */
export function openingText(id: string, stored: string): string {
	const draft = readMemoDraft(id);
	if (draft === undefined) return stored;
	if (draft === stored) writeMemoDraft(id, null);
	return draft;
}

/** Is there anything to save? Not before the memo is read, and not what is stored already. */
export const unsavedMemo = (stored: string | null, text: string): boolean =>
	stored !== null && text !== stored;

/** Keeps `text` as the candidate's draft while it is not what is stored. */
export function keepDraft(id: string, text: string, stored: string | null) {
	writeMemoDraft(id, text === stored ? null : text);
}

/** What `import` is told of a link that is no candidate yet: the words the analysis has for it. */
function imported({ url, title, channel }: ProjectSource) {
	const name = plainLine(title)?.slice(0, 1000);
	const creator = plainLine(channel)?.slice(0, 300);
	return {
		url,
		...(name ? { title: name } : {}),
		...(creator ? { creator } : {}),
	};
}

export type MemoSave =
	| { kind: "saved"; notes: string }
	/** Another window or the CLI wrote since `base` was read. Nothing was written. */
	| { kind: "changed"; stored: string };

/**
 * Saves `text` as the memo. `base` is the stored memo the person wrote over: when the stored one is another by now it
 * is not written over. `save` takes no condition, so the look and the write are two requests.
 */
export async function saveMemo(
	memo: { id: string; source: ProjectSource; text: string; base: string },
	request: MemoRequest = ask,
): Promise<MemoSave> {
	const stored = await readMemo(memo.id, false, request);
	if (stored !== null && stored !== memo.base && stored !== memo.text)
		return { kind: "changed", stored };
	let { id } = memo;
	if (stored === null)
		id = (await request<{ candidate: Noted }>("import", imported(memo.source)))
			.candidate.id;
	const { candidate } = await request<{ candidate: Noted }>(`${one(id)}/save`, {
		user_notes: memo.text,
	});
	return { kind: "saved", notes: candidate.user_notes };
}
