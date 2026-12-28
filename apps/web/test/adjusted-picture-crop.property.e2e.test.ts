import { expect } from "bun:test";
import { join } from "node:path";
import { chromium } from "playwright";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";

// 00a6b44c3 (#1168): a picture with a per-pixel adjustment must stay cropped when the compositor draws it on an intermediate canvas.
browserTest(
	"adjusted picture pixels appear only inside the transformed crop",
	async () => {
		const result = await Bun.build({
			entrypoints: [
				join(import.meta.dir, "../../../packages/core/compositor/draw.ts"),
			],
			target: "browser",
		});
		const js = result.outputs.find((o) => o.path.endsWith(".js"));
		if (!result.success || !js) throw Error(result.logs.join("\n"));
		const browser = await chromium.launch();
		try {
			const page = await browser.newPage();
			const cases = await page.evaluate(
				async (code) => {
					const url = URL.createObjectURL(
						new Blob([code], { type: "text/javascript" }),
					);
					type Draw =
						typeof import("../../../packages/core/compositor/draw.ts").drawPlan;
					const drawPlan: Draw = (await import(url)).drawPlan;
					URL.revokeObjectURL(url);
					const W = 13,
						H = 11;
					const paint = (
						kind: "video" | "image",
						tint: number,
						dx: number,
						dy: number,
						clip?: { x: number; y: number; w: number; h: number },
					) => {
						const cv = new OffscreenCanvas(W, H),
							source = new OffscreenCanvas(W, H);
						const ctx = cv.getContext("2d", { willReadFrequently: true }),
							src = source.getContext("2d");
						if (!ctx || !src) throw Error("2D canvas is unavailable");
						src.fillStyle = "rgb(98,140,188)";
						src.fillRect(0, 0, W, H);
						const common = {
							source: "sample",
							segment_id: "picture",
							layer: 0,
							opacity: 1,
							alpha: false,
							dst: { x: 0, y: 0, w: W, h: H },
							matrix: [1, 0, 0, 1, dx, dy] as const,
							adjust: { tint },
							...(clip ? { clip } : {}),
						};
						const op =
							kind === "image"
								? { ...common, kind }
								: { ...common, kind, frame: 0, source_us: 0 };
						drawPlan(
							ctx,
							{
								width: W,
								height: H,
								frame: 0,
								time_us: 0,
								background: "#09131d",
								fps: { num: 30, den: 1 },
								ops: [op],
							},
							() => source,
						);
						return ctx.getImageData(0, 0, W, H).data;
					};
					const failures: string[] = [];
					let checked = 0;
					for (const kind of ["video", "image"] as const) {
						for (const tint of [-0.65, 0.5]) {
							const control = paint(kind, tint, 0, 0).slice(0, 4);
							if (control.join(",") === "98,140,188,255")
								throw Error("expected the tint to change the source pixel");
							for (const [dx, dy] of [
								[0, 0],
								[1, 2],
								[-1, 1],
							] as const) {
								for (const clip of [
									{ x: 1, y: 1, w: 3, h: 5 },
									{ x: 3, y: 2, w: 7, h: 7 },
								]) {
									const pixels = paint(kind, tint, dx, dy, clip);
									checked++;
									for (let y = 0; y < H; y++)
										for (let x = 0; x < W; x++) {
											const inside =
												x >= clip.x + dx &&
												x < clip.x + dx + clip.w &&
												y >= clip.y + dy &&
												y < clip.y + dy + clip.h;
											const wanted = inside ? control : [9, 19, 29, 255];
											const offset = 4 * (x + y * W);
											if (
												wanted.some((value, i) => value !== pixels[offset + i])
											) {
												failures.push(
													`${kind}, tint ${tint}, move ${dx},${dy}, crop ${JSON.stringify(clip)}, pixel ${x},${y}`,
												);
												break;
											}
										}
								}
							}
						}
					}
					return { checked, failures };
				},
				await js.text(),
			);
			expect(cases.checked).toBe(24);
			expect(cases.failures).toEqual([]);
		} finally {
			await browser.close();
		}
	},
);
