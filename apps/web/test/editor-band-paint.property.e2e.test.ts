import { expect } from "bun:test";
import { join } from "node:path";
import { chromium } from "playwright";
import { PNG } from "pngjs";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";

function luminance(pixel: number[]) {
	const linear = pixel.map((channel) => {
		const level = channel / 255;
		return level <= 0.04045 ? level / 12.92 : ((level + 0.055) / 1.055) ** 2.4;
	});
	const [r = 0, g = 0, b = 0] = linear;
	return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

// #1728, 292170d4b and #1727, f5e066061. #1994: the warning and failed-export bands also need 4.5:1 on their tint.
browserTest(
	"editor messages keep their painted background and readable text on different panel grounds",
	async () => {
		const built = await Bun.build({
			entrypoints: [join(import.meta.dir, "../src/app/styles.css")],
			target: "browser",
		});
		if (!built.success || !built.outputs[0]) throw Error(built.logs.join("\n"));
		const browser = await chromium.launch();
		try {
			const page = await browser.newPage({ deviceScaleFactor: 1 });
			const bands = [
				"studio-notice",
				"warn-band",
				"export-band",
				"export-band is-failed",
				"export-band is-canceled",
				"build-banner",
			];
			await page.setContent(
				`<main class="studio-app">${bands.map((name, i) => `<div class="${name}" id="band-${i}"><i></i></div>`).join("")}</main>`,
			);
			await page.addStyleTag({ content: await built.outputs[0].text() });
			// Place the inherited ink on an opaque swatch: sampling antialiased glyph edges would read blends.
			await page.addStyleTag({
				content: `.studio-app [id^=band-]{width:140px;height:32px;position:relative;transform:none;left:auto;bottom:auto;} .studio-app [id^=band-] i{position:absolute;left:12px;top:10px;width:8px;height:8px;background:currentColor;}`,
			});
			const failures: string[] = [];
			for (const theme of ["light", "dark"]) {
				await page.evaluate((t) => {
					document.documentElement.dataset.theme = t;
				}, theme);
				const prior = new Map<string, number[]>();
				for (const ground of ["rgb(18 20 24)", "rgb(250 250 252)"]) {
					await page.locator("main").evaluate((el, g) => {
						(el as HTMLElement).style.background = g;
					}, ground);
					for (const [i, name] of bands.entries()) {
						const image = PNG.sync.read(
							await page
								.locator(`#band-${i}`)
								.screenshot({ scale: "css", animations: "disabled" }),
						);
						const rgb = (x: number, y: number) =>
							Array.from(
								image.data.subarray(
									4 * (y * image.width + x),
									4 * (y * image.width + x) + 3,
								),
							);
						const ink = luminance(rgb(16, 14)),
							surface = rgb(100, 14),
							bg = luminance(surface);
						const ratio =
							(Math.max(ink, bg) + 0.05) / (Math.min(ink, bg) + 0.05);
						if (ratio < 4.5)
							failures.push(
								`${theme} ${name}: ink ${rgb(16, 14)} / background ${surface} = ${ratio.toFixed(5)}`,
							);
						const old = prior.get(name);
						if (old)
							expect(surface, `${theme} ${name} panel ground`).toEqual(old);
						prior.set(name, surface);
					}
				}
			}
			expect(failures).toEqual([]);
		} finally {
			await browser.close();
		}
	},
	60_000,
);
