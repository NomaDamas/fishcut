// Cmd+V in the editor and in the AI 작업실 prompt (#2399): which of the system clipboard's files and the window's copied
// 조각 a paste takes, with the most recent copy winning. The screen with a real daemon and Chromium is
// clipboard-paste.e2e.test.ts; the real clipboard in the app's window was checked by hand (see the PR).
import { afterEach, describe, expect, test } from "bun:test";
import { findSegment } from "@fishcut/core/document";
import { sampleDocument } from "../../../packages/core/test/fixtures/sample-document.ts";
import { Clipboard } from "../src/features/edit/model/clipboard.ts";
import {
	attachableFiles,
	claimSystemClipboard,
	decidePaste,
	pastedKind,
	SEGMENT_COPY_MARKER,
	SEGMENT_COPY_TYPE,
} from "../src/features/edit/model/paste.ts";
import {
	type EditKeyEvent,
	isNativePasteChord,
	menuKeyOf,
} from "../src/pages/editor/lib/edit-keys.ts";

const file = (name: string, type = "") => new File(["x"], name, { type });
const screenshot = file("image.png", "image/png");
const clip = file("clip.mp4", "video/mp4");
const song = file("song.m4a", "audio/mp4");
const pdf = file("notes.pdf", "application/pdf");

describe("which files a paste takes as media", () => {
	test("the type the browser gives decides, the extension answers when it gives none", () => {
		expect(pastedKind(screenshot)).toBe("image");
		expect(pastedKind(clip)).toBe("video");
		expect(pastedKind(song)).toBe("audio");
		// a Finder copy of a file the system has no type for (the daemon checks the bytes)
		expect(pastedKind(file("take.MKV"))).toBe("video");
		expect(pastedKind(file("voice.opus"))).toBe("audio");
		expect(pastedKind(file("photo.HEIC"))).toBe("image");
		expect(
			["book.m4b", "memo.caf", "call.amr"].map((n) => pastedKind(file(n))),
		).toEqual(["audio", "audio", "audio"]);
		expect(pastedKind(file("clip.ogv"))).toBe("video");
		expect(
			["photo.jfif", "moving.apng"].map((n) => pastedKind(file(n))),
		).toEqual(["image", "image"]);
		expect(pastedKind(pdf)).toBeUndefined();
		expect(pastedKind(file("README"))).toBeUndefined();
	});
});

describe("the editor's paste outside a field", () => {
	test("an image or video on the system clipboard is imported, a Finder copy's file name is not the paste", () => {
		expect(
			decidePaste({ files: [screenshot], text: "", segmentCopy: false }),
		).toEqual({
			kind: "import-files",
			files: [screenshot],
		});
		// a Finder copy carries the file's name as text too
		expect(
			decidePaste({ files: [clip], text: "clip.mp4", segmentCopy: false }),
		).toEqual({ kind: "import-files", files: [clip] });
		// a sound is imported as well; a document in the same copy is left out
		expect(
			decidePaste({
				files: [song, pdf, clip],
				text: "",
				segmentCopy: false,
			}),
		).toEqual({ kind: "import-files", files: [song, clip] });
	});

	test("without media on the system clipboard the copied 조각 is pasted, and without a copied 조각 nothing happens", () => {
		for (const files of [[], [pdf]]) {
			for (const text of ["", "words that were copied"]) {
				expect(decidePaste({ files, text, segmentCopy: true })).toEqual({
					kind: "paste-segment",
				});
				expect(decidePaste({ files, text, segmentCopy: false })).toEqual({
					kind: "ignore",
				});
			}
		}
	});

	// the case #2399 names: an old screenshot sat on the system clipboard, then a 조각 was copied in the editor
	test("an old screenshot does not outrank a 조각 copied after it", () => {
		// what the paste event carries once the copy has replaced the clipboard with the custom type: no files, no text
		expect(decidePaste({ files: [], text: "", segmentCopy: true })).toEqual({
			kind: "paste-segment",
		});
		// the custom type is the newest thing anyone copied if the page can see it, even if a file stayed next to it
		for (const type of [SEGMENT_COPY_TYPE, "application/x-fishcut-segment"])
			expect(
				decidePaste({
					files: [screenshot],
					text: "",
					types: ["Files", type],
					segmentCopy: true,
				}),
			).toEqual({ kind: "paste-segment" });
		// the text marker is what the paste event carries when the custom type could not be written
		expect(
			decidePaste({ files: [], text: SEGMENT_COPY_MARKER, segmentCopy: true }),
		).toEqual({ kind: "paste-segment" });
		// the marker is the newest thing anyone copied even if a platform kept a file next to it
		expect(
			decidePaste({
				files: [screenshot],
				text: SEGMENT_COPY_MARKER,
				segmentCopy: true,
			}),
		).toEqual({ kind: "paste-segment" });
		// a file copied after the 조각 replaces the marker, so it goes in
		expect(
			decidePaste({ files: [clip], text: "clip.mp4", segmentCopy: true }),
		).toEqual({ kind: "import-files", files: [clip] });
		expect(
			decidePaste({ files: [screenshot], text: "", segmentCopy: true }),
		).toEqual({ kind: "import-files", files: [screenshot] });
		// the sign outlived the window's copy (a reloaded page): there is nothing to paste
		expect(
			decidePaste({ files: [], text: SEGMENT_COPY_MARKER, segmentCopy: false }),
		).toEqual({ kind: "ignore" });
		expect(
			decidePaste({
				files: [],
				text: "",
				types: [SEGMENT_COPY_TYPE],
				segmentCopy: false,
			}),
		).toEqual({ kind: "ignore" });
		// types that are not the 조각's say nothing about which copy is newer
		expect(
			decidePaste({
				files: [clip],
				text: "",
				types: ["Files", "text/plain"],
				segmentCopy: true,
			}),
		).toEqual({ kind: "import-files", files: [clip] });
	});
});

describe("the AI 작업실 prompt's paste", () => {
	test("pictures and videos are attached, nothing else is taken", () => {
		expect(attachableFiles([screenshot, clip])).toEqual([screenshot, clip]);
		expect(attachableFiles([song, pdf])).toEqual([]);
		expect(attachableFiles([song, screenshot, pdf])).toEqual([screenshot]);
		expect(attachableFiles([])).toEqual([]);
	});
});

describe("the key that pastes", () => {
	const press = (over: Partial<EditKeyEvent>): EditKeyEvent => ({
		key: "v",
		code: "KeyV",
		metaKey: false,
		ctrlKey: false,
		altKey: false,
		shiftKey: false,
		...over,
	});

	test("the platform's own chord is left to the browser's paste event, the other keeps the keydown paste", () => {
		const cmd = press({ metaKey: true });
		const ctrl = press({ ctrlKey: true });
		expect(menuKeyOf(cmd)).toBe("paste");
		expect(menuKeyOf(ctrl)).toBe("paste");
		expect(isNativePasteChord(cmd, true)).toBe(true);
		expect(isNativePasteChord(ctrl, true)).toBe(false);
		expect(isNativePasteChord(ctrl, false)).toBe(true);
		expect(isNativePasteChord(cmd, false)).toBe(false);
		expect(
			isNativePasteChord(press({ metaKey: true, ctrlKey: true }), true),
		).toBe(false);
	});
});

describe("a 조각 복사 and the system clipboard", () => {
	const doc = sampleDocument();
	const first = doc.tracks.flatMap((t) => t.segments)[0];
	if (!first) throw Error("the sample document has no segment");

	test("복사 claims the system clipboard once, 특성 복사 does not, and a missing segment claims nothing", () => {
		let claims = 0;
		const clipboard = new Clipboard(async () => {
			claims++;
			return "type";
		});
		expect(findSegment(doc, first.id)).toBeDefined();
		expect(clipboard.copySegment(doc, first.id)).toBe(true);
		expect(claims).toBe(1);
		expect(clipboard.copyAttributes(doc, first.id)).toBe(true);
		expect(claims).toBe(1);
		expect(clipboard.copySegment(doc, "seg_missing")).toBe(false);
		expect(claims).toBe(1);
	});

	test("a refused or failing claim leaves the copy in the window's clipboard", async () => {
		for (const claim of [
			async () => false as const,
			async () => {
				throw new Error("clipboard-write was refused");
			},
		]) {
			const clipboard = new Clipboard(claim);
			expect(clipboard.copySegment(doc, first.id)).toBe(true);
			expect(clipboard.state.segment?.asset_id).toBe(first.asset_id);
			// the rejection is swallowed, not left unhandled
			await Promise.resolve();
		}
	});
});

describe("what a 조각 복사 leaves on the system clipboard", () => {
	const original = {
		navigator: Object.getOwnPropertyDescriptor(globalThis, "navigator"),
		document: Object.getOwnPropertyDescriptor(globalThis, "document"),
		ClipboardItem: Object.getOwnPropertyDescriptor(globalThis, "ClipboardItem"),
	};
	afterEach(() => {
		for (const name of ["navigator", "document", "ClipboardItem"] as const) {
			const was = original[name];
			if (was) Object.defineProperty(globalThis, name, was);
			else Reflect.deleteProperty(globalThis, name);
		}
	});
	const stub = (name: string, value: unknown) =>
		Object.defineProperty(globalThis, name, { value, configurable: true });

	/** A `ClipboardItem` that keeps what it was given, and a clipboard that records every write. */
	function clipboard(
		options: { rejectWrite?: boolean; rejectText?: boolean } = {},
	) {
		const items: { types: string[]; blobTypes: string[] }[] = [];
		const texts: string[] = [];
		stub(
			"ClipboardItem",
			class {
				readonly types: string[];
				readonly blobTypes: string[];
				constructor(data: Record<string, Blob>) {
					this.types = Object.keys(data);
					this.blobTypes = Object.values(data).map((b) => b.type);
				}
			},
		);
		stub("document", {});
		stub("navigator", {
			clipboard: {
				write: async (written: { types: string[]; blobTypes: string[] }[]) => {
					if (options.rejectWrite)
						throw new DOMException(
							"the type is not supported",
							"NotAllowedError",
						);
					items.push(...written);
				},
				writeText: async (text: string) => {
					if (options.rejectText)
						throw new Error("clipboard-write was refused");
					texts.push(text);
				},
			},
		});
		return { items, texts };
	}

	test("the custom type alone is written: no text, nothing a text paste would show", async () => {
		const written = clipboard();
		expect(await claimSystemClipboard()).toBe("type");
		expect(written.items).toEqual([
			{ types: [SEGMENT_COPY_TYPE], blobTypes: [SEGMENT_COPY_TYPE] },
		]);
		expect(written.texts).toEqual([]);
	});

	test("a refused custom type falls back to the text marker", async () => {
		const written = clipboard({ rejectWrite: true });
		expect(await claimSystemClipboard()).toBe("text");
		expect(written.items).toEqual([]);
		expect(written.texts).toEqual([SEGMENT_COPY_MARKER]);
	});

	test("without ClipboardItem or write() the text marker is written", async () => {
		for (const missing of ["ClipboardItem", "write"] as const) {
			const written = clipboard();
			if (missing === "ClipboardItem")
				Reflect.deleteProperty(globalThis, "ClipboardItem");
			else
				stub("navigator", {
					clipboard: {
						writeText: async (text: string) => {
							written.texts.push(text);
						},
					},
				});
			expect(await claimSystemClipboard()).toBe("text");
			expect(written.items).toEqual([]);
			expect(written.texts).toEqual([SEGMENT_COPY_MARKER]);
		}
	});

	test("without a document, or when every way to write fails, it is false and does not throw", async () => {
		Reflect.deleteProperty(globalThis, "document");
		expect(await claimSystemClipboard()).toBe(false);
		clipboard({ rejectWrite: true, rejectText: true });
		stub("document", {
			createElement: () => {
				throw new Error("no DOM");
			},
		});
		expect(await claimSystemClipboard()).toBe(false);
	});
});
