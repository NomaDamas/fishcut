// What Cmd+V does in the editor (#2399): the system clipboard may hold files (a Finder copy, a screenshot), the window's
// 보관 칸 may hold a copied 조각 (clipboard.ts), and the most recent copy of the two wins.
//
// A browser never says which of the two was copied last, so a 조각 복사 makes it sayable: it replaces the system
// clipboard (`claimSystemClipboard`), an old screenshot included, with one thing nobody sees: a Chromium web custom
// type (SEGMENT_COPY_TYPE) that no other app reads and a text field pastes as nothing. The next paste event then
// carries no files, so the copied 조각 goes in; a file copied afterwards (anywhere) replaces it and goes in as a file.
//
// Where that write is refused or missing (no `ClipboardItem`, no permission, a browser that has no such type) the
// claim falls back to SEGMENT_COPY_MARKER as text, which does show when pasted elsewhere, and `decidePaste` reads that
// text as the same sign. When both writes are refused the old files stay on the clipboard and win over the 조각.
import { desktopMediaKind } from "@fishcut/core/protocol/media-import";
import { copyText } from "@/shared/lib";

/** What a 복사 or 잘라내기 of a 조각 leaves on the system clipboard: a Chromium web custom type, and nothing else. */
export const SEGMENT_COPY_TYPE = "web application/x-fishcut-segment";

/**
 * The text a 복사 or 잘라내기 leaves instead when the custom type cannot be written. It is what shows if the copy is
 * pasted into another app or a text field; nothing else puts this text there.
 */
export const SEGMENT_COPY_MARKER = "Fishcut 조각 복사";

/** The file as far as its kind is read: the type the browser gives, else the file name's extension (the daemon checks the bytes). */
type FileLike = Pick<File, "name" | "type">;

export type PastedKind = "image" | "video" | "audio";

/** What kind of media the file is, or undefined when it is not an image, a video or a sound. */
export function pastedKind(file: FileLike): PastedKind | undefined {
	const major = file.type.split("/", 1)[0];
	if (major === "image" || major === "video" || major === "audio") return major;
	return desktopMediaKind(file.name);
}

export type PasteAction =
	| { readonly kind: "import-files"; readonly files: readonly File[] }
	| { readonly kind: "paste-segment" }
	| { readonly kind: "ignore" };

export interface PasteInput {
	/** `clipboardData.files` of the paste event. */
	readonly files: readonly File[];
	/** `clipboardData.getData("text/plain")` of the paste event. A Finder copy carries the file's name here. */
	readonly text: string;
	/** `clipboardData.types` of the paste event, when it has them. Whether a page sees the custom type here is not relied on. */
	readonly types?: readonly string[];
	/** The 보관 칸 holds a copied 조각. */
	readonly segmentCopy: boolean;
}

/** The paste event shows the clipboard still holds this window's 조각 복사: its text marker, or its custom type if the page can see that. */
function holdsSegmentCopy(input: PasteInput): boolean {
	const bare = SEGMENT_COPY_TYPE.replace(/^web /, "");
	return (
		input.text === SEGMENT_COPY_MARKER ||
		(input.types ?? []).some((t) => t === SEGMENT_COPY_TYPE || t === bare)
	);
}

/**
 * The editor's Cmd+V outside a field: import the media files of the system clipboard (what a drop does), else paste the
 * copied 조각, else nothing. After a custom-type claim the event carries no files, so the 조각 goes in with no further
 * sign; when its text marker (or, if visible, its custom type) is on the clipboard it is the most recent copy and goes
 * in even when files are also there.
 */
export function decidePaste(input: PasteInput): PasteAction {
	const segmentIsNewest = input.segmentCopy && holdsSegmentCopy(input);
	const media = input.files.filter((file) => pastedKind(file) !== undefined);
	if (media.length > 0 && !segmentIsNewest)
		return { kind: "import-files", files: media };
	return input.segmentCopy ? { kind: "paste-segment" } : { kind: "ignore" };
}

/**
 * The files the AI 작업실 prompt takes from a paste: pictures and videos only, what its attach button takes. A sound
 * or a document is not attached, and the paste goes on as it would have (text stays text). Files win over text: a Finder
 * copy carries the file's name as text too.
 */
export function attachableFiles(files: readonly File[]): File[] {
	return files.filter((file) => {
		const kind = pastedKind(file);
		return kind === "image" || kind === "video";
	});
}

/** How a claim went: the custom type, the text marker, or nothing could be written. */
export type ClaimResult = "type" | "text" | false;

/**
 * Replaces the system clipboard with the custom type alone (`navigator.clipboard.write`), so nothing visible is left
 * for a text paste; where that is missing or refused, with SEGMENT_COPY_MARKER as text (`copyText`). Never rejects: a
 * window without a document (a unit test) or two refused writes is false.
 */
export async function claimSystemClipboard(): Promise<ClaimResult> {
	if (typeof document === "undefined") return false;
	try {
		if (
			typeof ClipboardItem !== "undefined" &&
			typeof navigator.clipboard?.write === "function"
		) {
			const blob = new Blob(["1"], { type: SEGMENT_COPY_TYPE });
			await navigator.clipboard.write([
				new ClipboardItem({ [SEGMENT_COPY_TYPE]: blob }),
			]);
			return "type";
		}
	} catch {
		// refused, or the browser knows no such type: the text marker below
	}
	try {
		return (await copyText(SEGMENT_COPY_MARKER)) ? "text" : false;
	} catch {
		return false;
	}
}
