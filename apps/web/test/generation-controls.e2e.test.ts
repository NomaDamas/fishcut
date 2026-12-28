import { expect, setDefaultTimeout } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { FFMPEG } from "@fishcut/core/ffmpeg";
import { openBrowser } from "../../../scripts/proof/e2e/browser.ts";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";

setDefaultTimeout(60000);
browserTest(
	"combined voice keyboard selection and compact audio loading, metadata, playback, errors and teardown",
	async () => {
		const tmp = mkdtempSync("/tmp/fc-generation-controls.");
		const wav = join(tmp, "tone.wav");
		expect(
			Bun.spawnSync([
				FFMPEG,
				"-v",
				"error",
				"-f",
				"lavfi",
				"-i",
				"sine=f=440:d=0.691",
				"-y",
				wav,
			]).exitCode,
		).toBe(0);
		const build = await Bun.build({
			entrypoints: [
				join(import.meta.dir, "generation-controls-fixture.tsx"),
				join(import.meta.dir, "../src/app/styles.css"),
				join(import.meta.dir, "../src/shared/ui/tokens.css"),
			],
			outdir: join(tmp, "dist"),
			target: "browser",
			tsconfig: join(import.meta.dir, "../tsconfig.json"),
		});
		expect(build.success).toBe(true);
		const js = build.outputs.find((f) => f.path.endsWith(".js"));
		if (!js) throw new Error("missing JS");
		let release: () => void = () => {};
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		const server = Bun.serve({
			port: 0,
			async fetch(req) {
				const path = new URL(req.url).pathname;
				if (path === "/fixture.js") return new Response(Bun.file(js.path));
				if (path === "/fixture.css")
					return new Response(
						(
							await Promise.all(
								build.outputs
									.filter((f) => f.path.endsWith(".css"))
									.map((f) => f.text()),
							)
						).join("\n"),
						{ headers: { "content-type": "text/css" } },
					);
				if (path === "/tone.wav") {
					await gate;
					return new Response(Bun.file(wav), {
						headers: { "content-type": "audio/wav" },
					});
				}
				if (path === "/missing.wav")
					return new Response("missing", { status: 404 });
				return new Response(
					'<div id="root"></div><link rel="stylesheet" href="/fixture.css"><script type="module" src="/fixture.js"></script>',
					{ headers: { "content-type": "text/html" } },
				);
			},
		});
		const browser = await openBrowser({
			outDir: "/tmp/fishcut-1198-controls-ui",
		});
		try {
			const { page } = browser;
			await page.goto(server.url.toString(), { waitUntil: "domcontentloaded" });
			const combo = page.getByRole("combobox", { name: "목소리", exact: true });
			await combo.waitFor();
			await combo.fill("없는 이름");
			await page.getByText("검색 결과 없음", { exact: true }).waitFor();
			await combo.press("Escape");
			expect(await combo.inputValue()).toBe("");
			await combo.fill("02");
			await combo.press("Enter");
			expect(await combo.inputValue()).toBe("목소리 02");
			expect(await page.getByTestId("choice").textContent()).toBe("voice-2");
			await combo.click();
			expect(
				await combo.evaluate((input) => {
					const before = input.getAttribute("aria-activedescendant");
					const arrow = input.dispatchEvent(
						new KeyboardEvent("keydown", {
							key: "ArrowDown",
							isComposing: true,
							bubbles: true,
							cancelable: true,
						}),
					);
					const enter = input.dispatchEvent(
						new KeyboardEvent("keydown", {
							key: "Enter",
							isComposing: true,
							bubbles: true,
							cancelable: true,
						}),
					);
					return (
						arrow &&
						enter &&
						input.getAttribute("aria-activedescendant") === before
					);
				}),
			).toBe(true);
			expect(await page.getByTestId("choice").textContent()).toBe("voice-2");
			for (let i = 0; i < 18; i++) await combo.press("ArrowDown");
			expect(
				await page.evaluate(() => {
					const input = document.querySelector('[role="combobox"]');
					const id = input?.getAttribute("aria-activedescendant");
					const option = id ? document.getElementById(id) : null;
					const list = document.querySelector('[role="listbox"]');
					if (!option || !list) return false;
					const a = option.getBoundingClientRect();
					const b = list.getBoundingClientRect();
					return a.top >= b.top && a.bottom <= b.bottom;
				}),
			).toBe(true);
			await combo.press("Enter");
			expect(await page.getByTestId("choice").textContent()).toBe("voice-18");
			await combo.click();
			await page
				.getByRole("button", { name: "입력 잠그기" })
				.evaluate((button) => (button as HTMLButtonElement).click());
			expect(await combo.isDisabled()).toBe(true);
			expect(await page.getByRole("listbox").count()).toBe(0);
			const preview = page.getByTestId("generation-audio-preview");
			expect(
				await preview
					.getByRole("button", { name: "미리듣기 재생" })
					.isDisabled(),
			).toBe(true);
			expect(await preview.textContent()).toContain("불러오는 중");
			await page.evaluate(() => {
				const audio = document.querySelector("audio");
				if (audio) {
					Object.defineProperty(audio, "duration", {
						value: Number.NaN,
						configurable: true,
					});
					audio.dispatchEvent(new Event("loadedmetadata"));
				}
			});
			await page.waitForFunction(
				() =>
					document
						.querySelector('[data-testid="generation-audio-preview"]')
						?.getAttribute("data-ready") === "true",
			);
			expect(await preview.getByRole("slider").isDisabled()).toBe(true);
			expect(await preview.textContent()).toContain("--");
			expect(
				await preview
					.getByRole("button", { name: "미리듣기 재생" })
					.isDisabled(),
			).toBe(false);
			await page.evaluate(() =>
				document.querySelector("audio")?.dispatchEvent(new Event("waiting")),
			);
			await page.waitForFunction(
				() =>
					document
						.querySelector('[data-testid="generation-audio-preview"]')
						?.getAttribute("data-buffering") === "true",
			);
			expect(await preview.textContent()).toContain("오디오 버퍼링 중");
			await page.evaluate(() =>
				document.querySelector("audio")?.dispatchEvent(new Event("playing")),
			);
			await page.waitForFunction(
				() =>
					document
						.querySelector('[data-testid="generation-audio-preview"]')
						?.getAttribute("data-buffering") === "false",
			);
			await page.evaluate(() => {
				const audio = document.querySelector("audio");
				if (audio) Reflect.deleteProperty(audio, "duration");
			});
			release();
			await page.waitForFunction(() =>
				document
					.querySelector('[data-testid="generation-audio-preview"]')
					?.textContent?.includes("0.7초"),
			);
			await preview
				.getByRole("button", { name: "미리듣기 재생", exact: true })
				.click();
			await preview
				.getByRole("button", { name: "미리듣기 일시 정지", exact: true })
				.click();
			// 6386275e4: each seek in the paused, compact preview moves the actual audio clock as well as its displayed slider.
			const seek = preview.getByRole("slider");
			const length = Number(await seek.getAttribute("max"));
			for (const fraction of [0.9, 0.25, 0, 0.6, 0.1]) {
				const target = Math.floor(length * fraction * 100) / 100;
				await seek.fill(String(target));
				expect(Number(await seek.inputValue())).toBeCloseTo(target, 2);
				expect(
					await preview
						.locator("audio")
						.evaluate((el: HTMLAudioElement) => el.currentTime),
				).toBeCloseTo(target, 2);
			}
			await page.evaluate(() =>
				Reflect.set(window, "oldAudio", document.querySelector("audio")),
			);
			await preview
				.getByRole("button", { name: "미리듣기 재생", exact: true })
				.click();
			await page.getByRole("button", { name: "파일 바꾸기" }).click();
			await page.getByText(/^오디오 파일을 읽을 수 없습니다 \(.+\)$/).waitFor();
			expect(
				await page.evaluate(() =>
					Boolean((Reflect.get(window, "oldAudio") as HTMLAudioElement).paused),
				),
			).toBe(true);
			expect(
				await preview.getByRole("button", { name: "다시 읽기" }).count(),
			).toBe(1);
			await page.getByRole("button", { name: "미리듣기 닫기" }).click();
			expect(await preview.count()).toBe(0);
			expect(browser.errors.filter((e) => e.startsWith("pageerror"))).toEqual(
				[],
			);
		} finally {
			release();
			await browser.close();
			server.stop(true);
			rmSync(tmp, { recursive: true, force: true });
		}
	},
);
