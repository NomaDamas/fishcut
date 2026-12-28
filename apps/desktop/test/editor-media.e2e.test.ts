// A project with media opens in the real app's editor window and plays (#2373). The page in a desktop window runs
// beside a sandboxed preload and under the daemon's CSP, which a browser-tab test does not have: a media address made
// in the preload threw there (`Buffer` is missing in a sandboxed preload) and the window showed only the error screen.
// So this launches the actual main.cjs and preload with Playwright, opens a project holding a clip with sound and a
// picture from the dashboard, and checks that the preview draws, the sound decodes, the picture loads and the window
// logged no error. The socket, projects, Electron profile and test daemon belong only to this test.
import { expect } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { _electron, type ElectronApplication, type Page } from "playwright";
import { startDaemon } from "../../../scripts/proof/e2e/daemon.ts";
import {
	electron,
	electronTest,
} from "../../../scripts/proof/tests/e2e-tools.ts";
import { buildWeb } from "../../web/build.ts";

const repo = resolve(import.meta.dir, "../../..");

// The page's document, typed only as far as these checks read it: this test's tsconfig has no DOM types. The checks
// are functions, not strings: Playwright evaluates a string condition with eval, which the app's CSP refuses.
type PageDocument = {
	querySelector(selector: string): {
		dataset: Record<string, string | undefined>;
	} | null;
	querySelectorAll(selector: string): ArrayLike<{ naturalWidth: number }>;
};

/** Wait until the preview canvas's test hook (Preview.tsx) reaches `n`: frames drawn, sound assets decoded. */
const previewReaches = (
	page: Page,
	hook: "drawn" | "audioDecoded",
	n: number,
) =>
	page.waitForFunction(
		([name, least]) =>
			Number(
				(
					globalThis as unknown as { document: PageDocument }
				).document.querySelector('[data-testid="preview-canvas"]')?.dataset[
					name
				],
			) >= least,
		[hook, n] as const,
	);

electronTest(
	"a project with a clip and a picture opens in the app's editor window, draws its preview and decodes its sound",
	async () => {
		if (!electron.ok) throw new Error(electron.reason);
		const tmp = mkdtempSync("/tmp/fc-editor-media.");
		const daemon = await startDaemon({
			attach: false,
			env: {
				FISHCUT_WEB_DIR: await buildWeb(join(tmp, "web")),
				FISHCUT_PROJECTS_DIR: join(tmp, "projects"),
				FISHCUT_KEY_STORE: "memory",
				FISHCUT_API_FAKE_ONLY: "1",
			},
		});
		let app: ElectronApplication | undefined;
		try {
			const { project } = (await daemon.socketJson("/api/projects/open", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ create: true, name: "Media window" }),
			})) as { project: { id: string } };
			const id = project.id;
			const importFile = async (name: string, path: string) =>
				(
					(await daemon.json(`/api/projects/${id}/import?name=${name}`, {
						method: "POST",
						body: Bun.file(join(repo, path)),
						headers: { "content-type": "application/octet-stream" },
					})) as { asset: Record<string, unknown> }
				).asset;
			// a 1 s H.264 clip with FLAC sound, and a PNG
			const clip = await importFile(
				"sample.mkv",
				"scripts/proof/fixtures/sample.mkv",
			);
			const picture = await importFile(
				"still.png",
				"scripts/proof/fixtures/templates/dev-demo--letterbox/reference/0006.png",
			);
			const place = (track: string, segment: string, asset: unknown) => [
				{ type: "track.add", params: { id: track, type: "visual" } },
				{
					type: "segment.add",
					params: {
						track_id: track,
						id: segment,
						at_us: 0,
						duration_us: 1_000_000,
						asset,
					},
				},
			];
			await daemon.json(`/api/projects/${id}/apply`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					commands: [
						...place("trk_clip", "seg_clip", clip),
						...place("trk_still", "seg_still", picture),
					],
					actor: "ai",
					label: "미디어 넣기",
				}),
			});

			app = await _electron.launch({
				executablePath: electron.path,
				args: [
					`--user-data-dir=${join(tmp, "electron")}`,
					join(repo, "apps/desktop/main.cjs"),
				],
				cwd: repo,
				env: {
					...process.env,
					FISHCUT_SOCKET: daemon.socket,
					FISHCUT_DATA_DIR: join(dirname(daemon.socket), "data"),
					FISHCUT_PUBLIC_URL: "",
				},
				timeout: 30000,
			});
			const desktop = app;
			desktop.context().setDefaultTimeout(10000);
			// every window's page errors and console errors (a CSP refusal is one)
			const errors: string[] = [];
			const watch = (page: Page) => {
				page.on("pageerror", (e) => errors.push(`pageerror ${e.message}`));
				page.on("console", (m) => {
					if (m.type() === "error") errors.push(`console ${m.text()}`);
				});
			};
			desktop.on("window", watch);
			const dashboard = await desktop.firstWindow();
			watch(dashboard);
			await dashboard.getByTestId("projects-page").waitFor();
			const [editor] = await Promise.all([
				desktop.waitForEvent("window"),
				dashboard.locator(`button[data-project-id="${id}"]`).click(),
			]);
			await editor
				.locator(`[data-testid=editor][data-project-id="${id}"]`)
				.waitFor();
			await previewReaches(editor, "drawn", 1);
			// the media bin's picture is the image the daemon served (the clip's bin item is a paused video)
			await editor.waitForFunction(() =>
				Array.from(
					(
						globalThis as unknown as { document: PageDocument }
					).document.querySelectorAll(
						"[data-testid=media-bin] img.bin-preview",
					),
				).some((img) => img.naturalWidth > 0),
			);
			const videoThumb = editor.locator(
				"[data-testid=media-bin] video.bin-preview",
			);
			await videoThumb.waitFor();
			expect(await videoThumb.getAttribute("preload")).toBe("metadata");
			expect(await videoThumb.getAttribute("src")).toContain("/media/");
			// the sound is fetched and decoded once playback starts
			await editor.getByTestId("play-toggle").click();
			await previewReaches(editor, "audioDecoded", 1);
			await editor.getByTestId("play-toggle").click();
			expect(await editor.getByText("화면을 불러오지 못했습니다").count()).toBe(
				0,
			);
			expect(errors).toEqual([]);
		} finally {
			await app?.close().catch(() => {});
			await daemon.stop();
			rmSync(tmp, { recursive: true, force: true });
		}
	},
	120000,
);
