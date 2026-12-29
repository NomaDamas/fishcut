// Bounded real Chromium preview: 2 s fixture H.264 + generated PCM WAV. No export, user runtime or external service.
import { expect, setDefaultTimeout } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	createAsset,
	createSegment,
	createTrack,
	serializeDocument,
} from "@fishcut/core/document";
import { createDefaultKinds } from "@fishcut/core/kinds";
import { researchRoot } from "@fishcut/core/research-root";
import { openBrowser, until } from "../../../scripts/proof/e2e/browser.ts";
import { startDaemon } from "../../../scripts/proof/e2e/daemon.ts";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import { buildWeb } from "../build.ts";
import { openEditorPage } from "./edit-helpers.ts";
import { writeFixtureProject } from "./fixture-project.ts";

setDefaultTimeout(60_000);
function toneWav(seconds = 2) {
	const rate = 16000,
		n = rate * seconds,
		bytes = Buffer.alloc(44 + n * 2);
	bytes.write("RIFF", 0);
	bytes.writeUInt32LE(bytes.length - 8, 4);
	bytes.write("WAVEfmt ", 8);
	bytes.writeUInt32LE(16, 16);
	bytes.writeUInt16LE(1, 20);
	bytes.writeUInt16LE(1, 22);
	bytes.writeUInt32LE(rate, 24);
	bytes.writeUInt32LE(rate * 2, 28);
	bytes.writeUInt16LE(2, 32);
	bytes.writeUInt16LE(16, 34);
	bytes.write("data", 36);
	bytes.writeUInt32LE(n * 2, 40);
	for (let i = 0; i < n; i++)
		bytes.writeInt16LE(
			Math.round(Math.sin((i * 2 * Math.PI * 440) / rate) * 4000),
			44 + i * 2,
		);
	return bytes;
}

/** The fixture project with a tone this long on a track of its own. */
function writeToneProject(projectDir: string, seconds: number) {
	const doc = writeFixtureProject(projectDir);
	const wav = toneWav(seconds);
	const duration_us = seconds * 1_000_000;
	writeFileSync(join(projectDir, "media/tone.wav"), wav);
	const kinds = createDefaultKinds();
	const tone = createAsset(kinds, {
		id: "tone",
		kind: "audio",
		source: {
			root: "project",
			path: "media/tone.wav",
			sha256: new Bun.CryptoHasher("sha256").update(wav).digest("hex"),
		},
		props: { duration_us, sample_rate: 16000, channels: 1 },
	});
	writeFileSync(
		join(projectDir, "document.json"),
		serializeDocument({
			...doc,
			assets: [...doc.assets, tone],
			tracks: [
				...doc.tracks,
				createTrack({
					id: "audio",
					type: "audio",
					segments: [
						createSegment(kinds, {
							id: "tone-segment",
							kind: "audio",
							asset_id: "tone",
							at_us: 0,
							duration_us,
						}),
					],
				}),
			],
		}),
	);
}

browserTest(
	"real preview cold audio pause remains silent, then warm playback schedules and stops while video advances",
	async () => {
		const tmp = mkdtempSync(join(tmpdir(), "preview-av."));
		const projectDir = join(tmp, "project");
		writeToneProject(projectDir, 2);
		const web = await buildWeb(join(tmp, "dist"));
		const daemon = await startDaemon({
			attach: false,
			env: {
				FISHCUT_WEB_DIR: web,
				FISHCUT_API_FAKE_ONLY: "1",
				FISHCUT_KEY_STORE: "memory",
			},
		});
		const browser = await openBrowser({
			outDir: join(researchRoot(), "render-performance/preview-av"),
			viewport: { width: 1280, height: 800 },
		});
		let release: (() => void) | undefined;
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		try {
			await browser.context.addInitScript(() => {
				const starts: number[] = [];
				Reflect.set(window, "previewAudioStarts", starts);
				const start = AudioBufferSourceNode.prototype.start;
				AudioBufferSourceNode.prototype.start = function (
					...args: Parameters<AudioBufferSourceNode["start"]>
				) {
					starts.push(performance.now());
					return start.apply(this, args);
				};
			});
			await browser.context.route(/\/media\/tone\?sound=1$/, async (route) => {
				const response = await route.fetch();
				await gate;
				await route.fulfill({ response });
			});
			await browser.page.goto(`${await daemon.launchUrl()}#/library`);
			await browser.page.getByTestId("open-existing").click();
			await browser.page.getByTestId("project-path").fill(projectDir);
			const dashboard = browser.page;
			const editor = await openEditorPage(dashboard, () =>
				dashboard.getByTestId("project-open").click(),
			);
			await editor.getByTestId("editor").waitFor();
			const canvas = editor.getByTestId("preview-canvas");
			await editor.waitForFunction(
				() =>
					Number(
						document.querySelector<HTMLCanvasElement>(
							'[data-testid="preview-canvas"]',
						)?.dataset.drawn,
					) > 0,
			);
			await editor.getByTestId("play-toggle").click();
			await editor.getByTestId("play-toggle").click();
			release?.();
			await editor.waitForFunction(
				() =>
					Number(
						document.querySelector<HTMLCanvasElement>(
							'[data-testid="preview-canvas"]',
						)?.dataset.audioDecoded,
					) === 1,
			);
			expect(
				await editor.evaluate(
					() => Reflect.get(window, "previewAudioStarts").length,
				),
			).toBe(0);
			const before = Number(await canvas.getAttribute("data-drawn"));
			await editor.getByTestId("play-toggle").click();
			await editor.waitForFunction(
				() =>
					Number(
						document.querySelector<HTMLCanvasElement>(
							'[data-testid="preview-canvas"]',
						)?.dataset.audioScheduled,
					) > 0 &&
					Number(
						document.querySelector<HTMLCanvasElement>(
							'[data-testid="preview-canvas"]',
						)?.dataset.audioPeak,
					) > 0,
			);
			await editor.waitForFunction(
				(previous) =>
					Number(
						document.querySelector<HTMLCanvasElement>(
							'[data-testid="preview-canvas"]',
						)?.dataset.drawn,
					) > previous,
				before,
			);
			await editor.getByTestId("play-toggle").click();
			const starts = await editor.evaluate(
				() => Reflect.get(window, "previewAudioStarts").length,
			);
			await editor.waitForTimeout(120);
			expect(
				await editor.evaluate(
					() => Reflect.get(window, "previewAudioStarts").length,
				),
			).toBe(starts);
			console.log(
				`PREVIEW_REAL_AV chromium=${browser.chromiumVersion} drawn=${await canvas.getAttribute("data-drawn")} decoded=${await canvas.getAttribute("data-audio-decoded")} scheduled=${await canvas.getAttribute("data-audio-scheduled")} peak=${await canvas.getAttribute("data-audio-peak")} nodes=${starts}`,
			);
			await browser.shot("preview-av-paused.png", editor);
			expect(browser.errors).toEqual([]);
		} finally {
			release?.();
			await browser.close();
			await daemon.stop();
			rmSync(tmp, { recursive: true, force: true });
		}
	},
);

// #2973: the renderer and the sound were built anew for every revision, and taking the old ones down paused the timeline.
browserTest(
	"an edit while it plays goes on playing with sound, and a frame asks the daemon for nothing",
	async () => {
		const tmp = mkdtempSync(join(tmpdir(), "preview-av."));
		const projectDir = join(tmp, "project");
		writeToneProject(projectDir, 30);
		const daemon = await startDaemon({
			attach: false,
			env: {
				FISHCUT_WEB_DIR: await buildWeb(join(tmp, "dist")),
				FISHCUT_API_FAKE_ONLY: "1",
				FISHCUT_KEY_STORE: "memory",
			},
		});
		const browser = await openBrowser({
			outDir: join(researchRoot(), "render-performance/preview-av"),
			viewport: { width: 1280, height: 800 },
		});
		try {
			await browser.context.addInitScript(() => {
				const seen = { starts: 0, reads: 0 };
				Reflect.set(window, "previewSeen", seen);
				const start = AudioBufferSourceNode.prototype.start;
				AudioBufferSourceNode.prototype.start = function (
					...args: Parameters<AudioBufferSourceNode["start"]>
				) {
					seen.starts++;
					return start.apply(this, args);
				};
				const read = CanvasRenderingContext2D.prototype.getImageData;
				CanvasRenderingContext2D.prototype.getImageData = function (
					...args: Parameters<CanvasRenderingContext2D["getImageData"]>
				) {
					if (this.canvas.dataset.testid === "preview-canvas") seen.reads++;
					return read.apply(this, args);
				};
			});
			let asked = 0;
			browser.context.on("request", (request) => {
				if (new URL(request.url()).pathname === "/api/render/cache") asked++;
			});
			const dashboard = browser.page;
			await dashboard.goto(`${await daemon.launchUrl()}#/library`);
			await dashboard.getByTestId("open-existing").click();
			await dashboard.getByTestId("project-path").fill(projectDir);
			const editor = await openEditorPage(dashboard, () =>
				dashboard.getByTestId("project-open").click(),
			);
			const id = await editor
				.getByTestId("editor")
				.getAttribute("data-project-id");
			const now = () =>
				editor.evaluate(() => {
					const canvas = document.querySelector<HTMLCanvasElement>(
						'[data-testid="preview-canvas"]',
					);
					const seen = Reflect.get(window, "previewSeen") as {
						starts: number;
						reads: number;
					};
					return {
						...seen,
						drawn: Number(canvas?.dataset.drawn ?? 0),
						decoded: Number(canvas?.dataset.audioDecoded ?? 0),
					};
				});
			await until(async () => (await now()).decoded === 1, "the tone decoded");
			await editor.getByTestId("play-toggle").click();
			await until(async () => {
				const { starts, drawn } = await now();
				return starts > 0 && drawn > 10;
			}, "playing with sound");
			const before = await now();
			// the way the CLI and the AI edit: the document changes under the window that plays it
			await daemon.json(`/api/projects/${id}/apply`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					commands: {
						type: "segment.move",
						params: { segment_id: "seg-caption", at_us: 500_000 },
					},
					label: "자막 옮기기",
				}),
			});
			// a renderer counts its own frames, so a new one would begin again at 1
			await until(
				async () => (await now()).drawn > before.drawn + 10,
				"the picture going on in the same renderer",
			);
			await until(
				async () =>
					Number(
						await editor
							.getByTestId("level-meter")
							.getAttribute("data-level-l"),
					) > 0,
				"the sound going on",
			);
			expect(
				await editor.getByTestId("play-toggle").getAttribute("aria-label"),
			).toBe("일시 정지");
			// this daemon has no native worker: one question at the first frame, then nothing for any frame
			expect(asked).toBe(1);
			expect((await now()).reads).toBe(0);
			expect(browser.errors).toEqual([]);
		} finally {
			await browser.close();
			await daemon.stop();
			rmSync(tmp, { recursive: true, force: true });
		}
	},
);
