// proof: heavy browser
// An editor asked to open at a second (#2865), in a real browser: a new editor window reads it from its address, one
// that is open already gets it with the reopen event, and the editor of a touch device reads it in place. It is taken
// once: a reload stays where a reload would be. The page that sends it is editor-at.test.ts.
import { expect } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "playwright";
import { openBrowser, until } from "../../../scripts/proof/e2e/browser.ts";
import { startDaemon } from "../../../scripts/proof/e2e/daemon.ts";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import { buildWeb } from "../build.ts";
import { openEditorPage } from "./edit-helpers.ts";

const LENGTH_US = 20_000_000;

const at = (editor: Page, time_us: number) =>
	until(
		async () =>
			(await editor.getByTestId("timecode").getAttribute("data-time-us")) ===
			String(time_us),
		`the playhead at ${time_us}`,
	);
const playhead = (editor: Page) =>
	editor.getByTestId("timecode").getAttribute("data-time-us");
/** The editor has its document: the 조각 is on the timeline. */
const loaded = (editor: Page) =>
	editor.locator('[data-segment-id="words"]').first().waitFor();

browserTest(
	"an editor opens at the second asked for, in a new window, in an open one and in place, and only once",
	async () => {
		const root = mkdtempSync("/tmp/fishcut-open-at.");
		const daemon = await startDaemon({
			attach: false,
			env: {
				FISHCUT_PROJECTS_DIR: join(root, "projects"),
				FISHCUT_WEB_DIR: await buildWeb(join(root, "web")),
			},
		});
		const browser = await openBrowser({ outDir: root });
		try {
			const { project } = (await daemon.socketJson("/api/projects/open", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ create: true, name: "Open at a second" }),
			})) as { project: { id: string } };
			const { id } = project;
			await daemon.json(`/api/projects/${id}/apply`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					commands: [
						{ type: "track.add", params: { id: "t", type: "visual" } },
						{
							type: "segment.add",
							params: {
								track_id: "t",
								id: "words",
								asset: { id: "a", kind: "text", props: { text: "sample" } },
								at_us: 0,
								duration_us: LENGTH_US,
							},
						},
					],
					label: "fixture",
				}),
			});
			const dashboard = browser.page;
			await dashboard.goto(await daemon.launchUrl());
			const origin = new URL(dashboard.url()).origin;
			const card = dashboard
				.getByTestId("continue-row")
				.locator(`[data-project-id="${id}"]`);
			const name = `fishcut-editor-${encodeURIComponent(id)}`;

			// a window already open: the card opens it, and the reopen event carries the second to it
			const editor = await openEditorPage(dashboard, () => card.click());
			await loaded(editor);
			expect(await playhead(editor)).toBe("0");
			const reopen = (seconds?: number) =>
				dashboard.evaluate(
					([name, seconds]) => {
						const other = window.open("", name as string);
						other?.dispatchEvent(
							seconds === null
								? new Event("fishcut-reopen-editor")
								: new CustomEvent("fishcut-reopen-editor", { detail: seconds }),
						);
					},
					[name, seconds ?? null],
				);
			await reopen(7);
			await at(editor, 7_000_000);
			await reopen(0);
			await at(editor, 0);
			await reopen(500);
			await at(editor, LENGTH_US);
			await reopen(5);
			await at(editor, 5_000_000);
			// neither a reopen without a second nor the card's own reopen moves the playhead
			await reopen();
			await card.click();
			expect(await playhead(editor)).toBe("5000000");
			expect(browser.context.pages()).toHaveLength(2);

			// a new window: the second is in its address, beside the settings screen, and only the second leaves it
			await editor.close();
			const fresh = await openEditorPage(dashboard, () =>
				dashboard.evaluate(
					([url, name]) => {
						window.open(url, name);
					},
					[`${origin}/#/p/${id}?at=4.5&settings=appearance`, name],
				),
			);
			await fresh.getByTestId("settings-view").waitFor();
			await at(fresh, 4_500_000);
			await until(
				async () =>
					new URL(fresh.url()).hash === `#/p/${id}?settings=appearance`,
				"the address without the second",
			);
			await fresh.getByTestId("settings-back").click();
			await fresh.reload();
			await loaded(fresh);
			expect(new URL(fresh.url()).hash).toBe(`#/p/${id}`);
			expect(await playhead(fresh)).toBe("0");
			await fresh.close();

			// in place, as a touch device goes to its editor; a second past the end lands on the end
			const mobile = await browser.browser.newContext({
				isMobile: true,
				hasTouch: true,
				viewport: { width: 390, height: 844 },
			});
			const phone = await mobile.newPage();
			await phone.goto(await daemon.launchUrl());
			await phone.getByTestId("continue-row").waitFor();
			await phone.evaluate((hash) => {
				location.hash = hash;
			}, `#/p/${id}?at=500`);
			await phone.getByTestId("editor").waitFor();
			await at(phone, LENGTH_US);
			await until(
				async () => new URL(phone.url()).hash === `#/p/${id}`,
				"the address without the second",
			);
			await mobile.close();
		} finally {
			await browser.close();
			await daemon.stop();
			rmSync(root, { recursive: true, force: true });
		}
	},
	90_000,
);
