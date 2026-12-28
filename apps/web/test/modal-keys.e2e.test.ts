// proof: heavy browser
// A modal window owns every key (#2523): with a 조각 chosen, the editor's keys pressed while 프로젝트 설정, 조각 다듬기 or
// 화면 자르기 is open change neither the document nor playback, wherever the focus is: on one of the window's buttons,
// on the window itself (after a press on its plain words), or on nothing in the page (Tab past its last control).
// Real daemon, headless Chromium; skips (with a warning) when Chromium is missing, unless FISHCUT_E2E_REQUIRE=1.

import { afterAll, expect, setDefaultTimeout } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { serializeDocument } from "@fishcut/core/document";
import { ffmpegCache } from "@fishcut/core/ffmpeg";
import type { Page } from "playwright";
import { openBrowser, until } from "../../../scripts/proof/e2e/browser.ts";
import {
	type DaemonSession,
	startDaemon,
} from "../../../scripts/proof/e2e/daemon.ts";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import { buildWeb } from "../build.ts";
import { settledScreen, snapshot } from "./edit-helpers.ts";
import { writeFixtureProject } from "./fixture-project.ts";

setDefaultTimeout(180_000);

const tmp = mkdtempSync("/tmp/fc-modal-keys.");
const out = process.env.FISHCUT_E2E_OUT ?? join(tmp, "out");
mkdirSync(out, { recursive: true });

let running: Promise<DaemonSession> | undefined;
function host(): Promise<DaemonSession> {
	running ??= (async () =>
		startDaemon({
			attach: false,
			env: {
				HOME: tmp,
				PI_CODING_AGENT_DIR: join(tmp, "pi"),
				PI_OFFLINE: "1",
				FISHCUT_API_FAKE_ONLY: "1",
				FISHCUT_KEY_STORE: "memory",
				FISHCUT_FFMPEG_CACHE: ffmpegCache(),
				FISHCUT_WEB_DIR: await buildWeb(join(tmp, "web")),
				FISHCUT_PROJECTS_DIR: join(tmp, "projects"),
			},
		}))();
	return running;
}
afterAll(async () => {
	await (await running)?.stop();
	rmSync(tmp, { recursive: true, force: true });
});

/** The editor on a new project: a second in (a split there would cut), the clip chosen, and one edit to undo. */
async function editor() {
	const daemon = await host();
	const id = crypto.randomUUID();
	const folder = join(tmp, "projects", id);
	const doc = { ...writeFixtureProject(folder), id };
	writeFileSync(join(folder, "document.json"), serializeDocument(doc));
	await daemon.socketJson("/api/projects/open", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ path: folder }),
	});
	const browser = await openBrowser({
		outDir: out,
		viewport: { width: 1440, height: 900 },
	});
	const page: Page = browser.page;
	await page.goto(await daemon.launchUrl());
	await page.goto(`${daemon.url}/#/p/${id}`);
	await until(
		async () =>
			Number(
				await page.getByTestId("preview-canvas").getAttribute("data-drawn"),
			) > 0,
		"the first frame",
	);
	const clip = page.locator('.tl-seg[data-segment-id="seg-clip"]');
	const now = async () => {
		const state = await snapshot(daemon, id);
		return {
			revision: state.project.revision,
			segments: state.doc.tracks.flatMap((t) => t.segments.map((s) => s.id)),
			name: state.doc.name,
			playing: await page
				.getByTestId("play-toggle")
				.getAttribute("data-playing"),
			time: await page.getByTestId("playhead").getAttribute("data-time-us"),
		};
	};
	await page.keyboard.press("Shift+ArrowRight");
	await clip.click({ position: { x: 20, y: 20 } });
	await page.keyboard.press("ArrowRight");
	await until(
		async () => (await now()).revision > 0,
		"the nudge is in the history",
	);
	await settledScreen(page, daemon, id);
	const openFromMenu = async (item: string, submenu?: string) => {
		await clip.click({ button: "right", position: { x: 20, y: 20 } });
		await page.getByTestId("context-menu").waitFor();
		if (submenu) await page.getByTestId(`menu-item-${submenu}`).hover();
		await page.getByTestId(`menu-item-${item}`).click();
	};
	const deleteRemovesTheClip = async () => {
		await page.keyboard.press("Delete");
		await until(
			async () => !(await now()).segments.includes("seg-clip"),
			"Delete removes the chosen clip",
		);
	};
	return {
		browser,
		page,
		now,
		openFromMenu,
		deleteRemovesTheClip,
	};
}
type Editor = Awaited<ReturnType<typeof editor>>;

const WINDOWS = [
	{
		name: "프로젝트 설정",
		testId: "project-settings",
		title: "#project-settings-title",
		open: (e: Editor) => e.page.getByTestId("canvas-size").click(),
	},
	{
		name: "조각 다듬기",
		testId: "trim-dialog",
		title: "#trim-dialog-title",
		open: (e: Editor) => e.openFromMenu("trim"),
	},
	{
		name: "화면 자르기",
		testId: "crop-dialog",
		title: "#crop-dialog-title",
		open: (e: Editor) => e.openFromMenu("crop", "edit"),
	},
];

/** The editor's edit, history and transport keys; Space last, as on a focused button it presses the button. */
const KEYS = [
	"Delete",
	"Backspace",
	"s",
	"q",
	"w",
	"ControlOrMeta+b",
	"ControlOrMeta+z",
	"ControlOrMeta+x",
	"ArrowLeft",
	"ArrowRight",
	"Space",
];

/** The keys one by one with the window open: nothing under it moves. */
async function keysDoNothing(e: Editor, keys = KEYS) {
	const before = await e.now();
	for (const key of keys) {
		await e.page.keyboard.press(key);
		// long enough for an edit to reach the daemon and playback to start
		await e.page.waitForTimeout(250);
		expect(await e.now(), key).toEqual(before);
	}
}

for (const w of WINDOWS) {
	browserTest(
		`${w.name}: the editor's keys change nothing with the focus on a button, and Space presses that button`,
		async () => {
			const e = await editor();
			try {
				const dialog = e.page.getByTestId(w.testId);
				await w.open(e);
				await dialog.waitFor();
				await dialog.getByRole("button", { name: "취소" }).focus();
				await keysDoNothing(e);
				await dialog.waitFor({ state: "hidden" });
				await e.deleteRemovesTheClip();
				expect(e.browser.errors).toEqual([]);
			} finally {
				await e.browser.close();
			}
		},
	);

	browserTest(
		`${w.name}: the editor's keys change nothing with the focus on nothing, after Tab past the window's last control`,
		async () => {
			const e = await editor();
			try {
				const dialog = e.page.getByTestId(w.testId);
				await w.open(e);
				await dialog.waitFor();
				const onNothing = () =>
					e.page.evaluate(() => document.activeElement === document.body);
				for (let i = 0; i < 20 && !(await onNothing()); i++)
					await e.page.keyboard.press("Tab");
				expect(await onNothing()).toBe(true);
				await keysDoNothing(e);
				expect(await dialog.isVisible()).toBe(true);
				expect(e.browser.errors).toEqual([]);
			} finally {
				await e.browser.close();
			}
		},
	);

	browserTest(
		`${w.name}: the editor's keys change nothing after a press on the window's plain words`,
		async () => {
			const e = await editor();
			try {
				const dialog = e.page.getByTestId(w.testId);
				await w.open(e);
				await dialog.waitFor();
				await e.page.locator(w.title).click();
				await keysDoNothing(e);
				expect(await dialog.isVisible()).toBe(true);
				await e.page.keyboard.press("Escape");
				await dialog.waitFor({ state: "hidden" });
				await e.deleteRemovesTheClip();
				expect(e.browser.errors).toEqual([]);
			} finally {
				await e.browser.close();
			}
		},
	);
}

browserTest(
	"a window keeps its own keys: typing in its field, Tab stays inside, Escape closes it",
	async () => {
		const e = await editor();
		try {
			const before = await e.now();
			const dialog = e.page.getByTestId("project-settings");
			await e.page.getByTestId("canvas-size").click();
			await dialog.waitFor();
			const field = e.page.getByTestId("project-settings-name");
			await field.fill("");
			await field.pressSequentially("s q w");
			await field.press("Backspace");
			expect(await field.inputValue()).toBe("s q ");
			await field.press("ArrowLeft");
			await field.press("Delete");
			expect(await field.inputValue()).toBe("s q");
			// the page under the window never takes the focus (past the window's last control it goes to the browser's own
			// bar, which the page sees as nothing focused)
			for (let i = 0; i < 12; i++) {
				await e.page.keyboard.press("Tab");
				expect(
					await dialog.evaluate(
						(el) =>
							el.contains(document.activeElement) ||
							document.activeElement === document.body,
					),
					`Tab ${i + 1}`,
				).toBe(true);
			}
			await field.press("Escape");
			await dialog.waitFor({ state: "hidden" });
			expect(await e.now()).toEqual(before);
			expect(e.browser.errors).toEqual([]);
		} finally {
			await e.browser.close();
		}
	},
);

browserTest(
	"a dialog that is not modal and a menu without the focus leave the editor's keys as they were",
	async () => {
		const e = await editor();
		try {
			await e.page.evaluate(() => {
				const menu = document.createElement("div");
				menu.setAttribute("role", "menu");
				const dialog = document.createElement("dialog");
				const button = document.createElement("button");
				button.textContent = "옆에 뜬 창";
				dialog.append(button);
				document.body.append(menu, dialog);
				dialog.show();
				button.focus();
			});
			await e.deleteRemovesTheClip();
			expect(e.browser.errors).toEqual([]);
		} finally {
			await e.browser.close();
		}
	},
);
