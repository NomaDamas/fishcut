// Cmd+V in the editor and the AI 작업실 prompt (#2399), on a real daemon and headless Chromium: files on the system
// clipboard are imported as a drop does, a 조각 복사 outranks a file copied before it, a file copied after it outranks the
// 조각, fields and the AI dock keep their own paste, and the prompt attaches pictures and videos as its attach button does.
//
// The system clipboard here is a stand-in kept by the page (`window.__sys`): the page's `navigator.clipboard.write` and
// `writeText` are replaced by functions that set it, and the paste event a browser sends after an unprevented Cmd+V is
// dispatched with what the stand-in holds. This suite never writes the real system clipboard. What the real clipboard sends the page
// (Finder copies, screenshots, the key reaching the paste event in the app's window) was checked by hand in the app's window (see the PR).
// Skips (with a warning) when Chromium is missing, unless FISHCUT_E2E_REQUIRE=1.
import { expect } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { VideoDocument } from "@fishcut/core/document";
import type { Page } from "playwright";
import {
	type BrowserSession,
	openBrowser,
	until,
} from "../../../scripts/proof/e2e/browser.ts";
import { startDaemon } from "../../../scripts/proof/e2e/daemon.ts";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import { buildWeb } from "../build.ts";
import { REPO_ROOT, snapshot, untilDaemon } from "./edit-helpers.ts";

const MARKER = "Fishcut 조각 복사";
const TYPE = "web application/x-fishcut-segment";
const PICTURE = join(
	REPO_ROOT,
	"scripts/proof/fixtures/templates/dev-demo--letterbox/reference/0006.png",
);
const VIDEO = join(REPO_ROOT, "scripts/proof/fixtures/sample.mkv");

interface Clip {
	readonly name: string;
	readonly type: string;
	readonly b64: string;
}
const clip = (path: string, name: string, type: string): Clip => ({
	name,
	type,
	b64: readFileSync(path).toString("base64"),
});

/** The window's test-only fields: the stand-in system clipboard and what the page wrote to it. */
interface Stage {
	__sys: { files: File[]; text: string };
	/** The texts the page wrote (`writeText`). */
	__written: string[];
	/** The types of every item the page wrote with `write` (a real `ClipboardItem`, so the page's own blob rule applies). */
	__items: string[][];
	/** Makes `write` refuse, as a browser without the custom type does. */
	__rejectWrite: boolean;
}

/** What is on the stand-in system clipboard now (a screenshot, a Finder copy, text), as an earlier copy elsewhere left it. */
async function setSystemClipboard(
	page: Page,
	files: readonly Clip[],
	text = "",
): Promise<void> {
	await page.evaluate(
		({ files, text }) => {
			const stage = window as unknown as Stage;
			stage.__sys = {
				files: files.map(
					(f) =>
						new File(
							[Uint8Array.from(atob(f.b64), (c) => c.charCodeAt(0))],
							f.name,
							{
								type: f.type,
							},
						),
				),
				text,
			};
		},
		{ files: [...files], text },
	);
}

interface Pressed {
	/** The key was refused (no paste event follows it). */
	keyRefused: boolean;
	/** The paste event the page got was handled (default prevented); null when the key was refused. */
	pasteHandled: boolean | null;
}

/**
 * Presses Cmd+V (Ctrl+V off a Mac) the way a browser answers it: the key reaches the page, and unless the page refuses it
 * a paste event follows with the clipboard's files and text. `chord`: the platform's own paste chord, or the other one
 * (Ctrl+V on a Mac), which has no paste event. The target is where the key is pressed (the focused element).
 */
async function pasteKey(
	page: Page,
	chord: "native" | "other",
	target = "body",
): Promise<Pressed> {
	return page.evaluate(
		({ chord, target }) => {
			const stage = window as unknown as Stage;
			const mac = /^mac/i.test(navigator.platform);
			const cmd = chord === "native" ? mac : !mac;
			const element = document.querySelector(target) ?? document.body;
			const key = new KeyboardEvent("keydown", {
				key: "v",
				code: "KeyV",
				metaKey: cmd,
				ctrlKey: !cmd,
				bubbles: true,
				cancelable: true,
			});
			element.dispatchEvent(key);
			if (key.defaultPrevented) return { keyRefused: true, pasteHandled: null };
			const data = new DataTransfer();
			for (const f of stage.__sys.files) data.items.add(f);
			if (stage.__sys.text) data.setData("text/plain", stage.__sys.text);
			const paste = new ClipboardEvent("paste", {
				clipboardData: data,
				bubbles: true,
				cancelable: true,
			});
			element.dispatchEvent(paste);
			return { keyRefused: false, pasteHandled: paste.defaultPrevented };
		},
		{ chord, target },
	);
}

/** A paste event alone, at `target` (a field the key would be typed into). */
async function pasteEvent(page: Page, target: string): Promise<boolean> {
	return page.evaluate((target) => {
		const stage = window as unknown as Stage;
		const element = document.querySelector(target);
		if (!element) throw new Error(`no ${target}`);
		const data = new DataTransfer();
		for (const f of stage.__sys.files) data.items.add(f);
		if (stage.__sys.text) data.setData("text/plain", stage.__sys.text);
		const paste = new ClipboardEvent("paste", {
			clipboardData: data,
			bubbles: true,
			cancelable: true,
		});
		element.dispatchEvent(paste);
		return paste.defaultPrevented;
	}, target);
}

const segments = (doc: VideoDocument, kind: string) =>
	doc.tracks.flatMap((t) => t.segments).filter((s) => s.kind === kind);
const assetNames = (doc: VideoDocument) => doc.assets.map((a) => a.name);

browserTest(
	"Cmd+V imports files from the system clipboard, the newest copy wins, fields and the AI prompt keep their paste",
	async () => {
		const root = mkdtempSync(join(tmpdir(), "fc-clipboard-paste."));
		let browser: BrowserSession | undefined;
		let daemon: Awaited<ReturnType<typeof startDaemon>> | undefined;
		try {
			const web = await buildWeb(join(root, "web"));
			daemon = await startDaemon({
				attach: false,
				env: {
					FISHCUT_WEB_DIR: web,
					FISHCUT_PROJECTS_DIR: join(root, "projects"),
					FISHCUT_KEY_STORE: "memory",
					FISHCUT_API_FAKE_ONLY: "1",
					PI_CODING_AGENT_DIR: join(root, "pi"),
				},
			});
			const host = daemon;
			browser = await openBrowser({
				outDir: join(root, "screens"),
				viewport: { width: 1440, height: 900 },
			});
			const { page } = browser;
			// the stand-in system clipboard: a copy the page makes replaces what it holds (never the real clipboard)
			await page.addInitScript(() => {
				const stage = window as unknown as Stage;
				stage.__sys = { files: [], text: "" };
				stage.__written = [];
				stage.__items = [];
				stage.__rejectWrite = false;
				Object.defineProperty(navigator, "clipboard", {
					configurable: true,
					value: {
						write: async (items: ClipboardItem[]) => {
							if (stage.__rejectWrite)
								throw new DOMException("not supported", "NotAllowedError");
							for (const item of items) stage.__items.push([...item.types]);
							// the item replaces the whole clipboard, and a text paste has nothing to take from it
							stage.__sys = { files: [], text: "" };
						},
						writeText: async (text: string) => {
							stage.__written.push(text);
							stage.__sys = { files: [], text };
						},
					},
				});
			});
			// the AI dock's own reads, answered without Pi
			await page.route("**/api/agent/models", (route) =>
				route.fulfill({ json: { ok: true, models: [], model: null } }),
			);
			await page.route(/\/agent$/, (route) =>
				route.fulfill({
					json: {
						ok: true,
						agent: {
							messages: [],
							running: false,
							models: [],
							model: null,
							error: null,
						},
					},
				}),
			);
			const opened = (await host.json("/api/projects/open", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ create: true, name: "Clipboard paste" }),
			})) as { project: { id: string } };
			const id = opened.project.id;
			await page.goto(await host.launchUrl());
			await page.goto(`${host.url}/#/p/${id}`);
			await page.getByTestId("editor").waitFor();
			// the editor's keys and paste are listened for once the document is in
			await page.getByTestId("timeline").waitFor();
			const picture = clip(PICTURE, "image.png", "image/png");
			const video = clip(VIDEO, "clip.mkv", "video/x-matroska");

			// 1. a screenshot on the clipboard: Cmd+V is not refused, the paste event is handled and the picture goes in
			await setSystemClipboard(page, [picture]);
			expect(await pasteKey(page, "native")).toEqual({
				keyRefused: false,
				pasteHandled: true,
			});
			const imported = await untilDaemon(
				host,
				id,
				(s) => segments(s.doc, "image").length === 1,
				"the pasted picture in the document",
			);
			expect(assetNames(imported.doc)).toEqual(["image.png"]);
			expect(imported.project.undo.length).toBe(1);

			// 2. the case of #2399: that screenshot is still on the clipboard when a 조각 is copied in the editor. The copy
			// replaces the clipboard with the custom type alone (no text a text paste could show), so the next paste
			// is the 조각, not the screenshot a second time.
			const stage = () =>
				page.evaluate(() => {
					const s = window as unknown as Stage;
					return {
						items: s.__items,
						written: s.__written,
						text: s.__sys.text,
						files: s.__sys.files.length,
					};
				});
			// the page chooses the imported 조각 when the daemon's answer reaches it, after the document already has it (#2527)
			await page.locator(".tl-seg.is-selected").waitFor();
			await page.keyboard.press("ControlOrMeta+C");
			await until(
				async () => (await stage()).items.length === 1,
				"the copy's custom type write",
			);
			expect(await stage()).toEqual({
				items: [[TYPE]],
				written: [],
				text: "",
				files: 0,
			});
			expect(await pasteKey(page, "native")).toEqual({
				keyRefused: false,
				pasteHandled: true,
			});
			const copied = await untilDaemon(
				host,
				id,
				(s) => segments(s.doc, "image").length === 2,
				"the pasted 조각",
			);
			expect(assetNames(copied.doc)).toEqual(["image.png"]); // the 조각 reuses the asset: nothing was imported
			expect(copied.project.undo.map((u) => u.label).at(-1)).toBe("붙여넣기");

			// 2b. where the custom type is refused the copy falls back to its text marker, and the paste is the same
			await setSystemClipboard(page, [picture]);
			await page.evaluate(() => {
				(window as unknown as Stage).__rejectWrite = true;
			});
			// the pasted 조각 is the chosen one once the paste has settled
			await page.locator(".tl-seg.is-selected").waitFor();
			await page.keyboard.press("ControlOrMeta+C");
			await until(
				async () => (await stage()).written.length === 1,
				"the copy's text marker write",
			);
			expect(await stage()).toEqual({
				items: [[TYPE]],
				written: [MARKER],
				text: MARKER,
				files: 0,
			});
			expect(await pasteKey(page, "native")).toEqual({
				keyRefused: false,
				pasteHandled: true,
			});
			const fallback = await untilDaemon(
				host,
				id,
				(s) => segments(s.doc, "image").length === 3,
				"the 조각 pasted after the text marker",
			);
			expect(assetNames(fallback.doc)).toEqual(["image.png"]);
			await page.evaluate(() => {
				(window as unknown as Stage).__rejectWrite = false;
			});

			// 3. a file copied after the 조각 replaces its sign, so it is the newer copy and goes in as a file
			await setSystemClipboard(page, [video], "clip.mkv");
			expect(await pasteKey(page, "native")).toEqual({
				keyRefused: false,
				pasteHandled: true,
			});
			const withVideo = await untilDaemon(
				host,
				id,
				(s) => segments(s.doc, "video").length === 1,
				"the pasted video in the document",
			);
			expect(assetNames(withVideo.doc)).toEqual(["image.png", "clip.mkv"]);

			// 4. the other chord (Ctrl+V on a Mac) has no paste event: the key itself pastes the copied 조각
			await setSystemClipboard(page, [picture]);
			const before = (await snapshot(host, id)).doc;
			const other = await pasteKey(page, "other");
			expect(other.keyRefused).toBe(true);
			expect(other.pasteHandled).toBeNull();
			const pasted = await untilDaemon(
				host,
				id,
				(s) =>
					segments(s.doc, "image").length ===
					segments(before, "image").length + 1,
				"the 조각 pasted by the keydown",
			);
			expect(assetNames(pasted.doc)).toEqual(["image.png", "clip.mkv"]);

			// 5. a field keeps its own paste: the editor does not import and does not refuse the event
			await setSystemClipboard(page, [picture]);
			await page.evaluate(() => {
				const input = document.createElement("input");
				input.id = "scratch-field";
				input.type = "text";
				document.body.append(input);
				const area = document.createElement("div");
				area.id = "scratch-editable";
				area.contentEditable = "true";
				document.body.append(area);
			});
			for (const target of ["#scratch-field", "#scratch-editable"]) {
				expect(await pasteEvent(page, target)).toBe(false);
				expect((await pasteKey(page, "native", target)).pasteHandled).toBe(
					false,
				);
			}
			// nothing else was imported meanwhile
			await new Promise((resolve) => setTimeout(resolve, 600));
			expect(assetNames((await snapshot(host, id)).doc)).toEqual([
				"image.png",
				"clip.mkv",
			]);

			// 5b. ⇧⌘V is 특성 붙여넣기: with no 조각 chosen it stays a dead key, as it was, and is not turned into a paste
			// event that would import the clipboard's files
			await page.keyboard.press("Escape");
			await page.locator(".tl-seg.is-selected").waitFor({ state: "detached" });
			expect(
				await page.evaluate(() => {
					const mac = /^mac/i.test(navigator.platform);
					const key = new KeyboardEvent("keydown", {
						key: "V",
						code: "KeyV",
						metaKey: mac,
						ctrlKey: !mac,
						shiftKey: true,
						bubbles: true,
						cancelable: true,
					});
					document.body.dispatchEvent(key);
					return key.defaultPrevented;
				}),
			).toBe(true);

			// 6. the AI 작업실 prompt: pictures and videos on the clipboard are attached as its attach button does,
			// text pastes as text, and the editor's own paste does not import them a second time
			const dock = page.getByTestId("ai-dock");
			if (!(await dock.isVisible()))
				await page.getByTestId("ai-dock-toggle").click();
			const field = dock.getByRole("textbox", { name: "프롬프트" });
			await field.waitFor();
			const prompt = '[data-testid="ai-dock"] textarea';
			const segmentsBefore = segments(
				(await snapshot(host, id)).doc,
				"image",
			).length;
			await setSystemClipboard(page, [picture, video], "image.png");
			expect(await pasteEvent(page, prompt)).toBe(true);
			await until(async () => {
				const text = await field.inputValue();
				return (
					text.includes("첨부: image.png") && text.includes("첨부: clip.mkv")
				);
			}, "both attachment lines in the prompt");
			const lines = (await field.inputValue()).split("\n");
			expect(lines.map((l) => l.replace(/ \(에셋 ID: .*\)$/, ""))).toEqual([
				"첨부: image.png",
				"첨부: clip.mkv",
			]);
			const attached = await snapshot(host, id);
			expect(
				assetNames(attached.doc).filter((n) => n === "image.png").length,
			).toBe(2);
			expect(
				assetNames(attached.doc).filter((n) => n === "clip.mkv").length,
			).toBe(2);
			// attached, not placed on the timeline
			expect(segments(attached.doc, "image").length).toBe(segmentsBefore);

			// words paste as words: the prompt neither takes nor refuses the event
			await field.fill("");
			await setSystemClipboard(page, [], "그냥 글자");
			expect(await pasteEvent(page, prompt)).toBe(false);
			// a sound or a document is not attached either
			await setSystemClipboard(
				page,
				[
					clip(VIDEO, "voice.m4a", "audio/mp4"),
					clip(VIDEO, "notes.pdf", "application/pdf"),
				],
				"voice.m4a",
			);
			expect(await pasteEvent(page, prompt)).toBe(false);
			expect(await field.inputValue()).toBe("");
			expect(browser.errors).toEqual([]);
		} finally {
			await browser?.close();
			await daemon?.stop();
			rmSync(root, { recursive: true, force: true });
		}
	},
	240_000,
);
