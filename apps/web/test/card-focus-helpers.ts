import type { Locator, Page } from "playwright";
import { PNG } from "pngjs";

import { pixelLuminance } from "./text-contrast-helpers.ts";

/** Start on the card itself, then reach its actions by the same Tabs a person uses. Compare the painted outline to the identical pixels without it. */
export async function cardFocus(
	page: Page,
	card: Locator,
	action: "add" | "remove",
) {
	await card.locator(".text-card").focus();
	await page.keyboard.press("Tab");
	if (action === "remove") await page.keyboard.press("Tab");
	const button = card.locator(`.text-look-${action}`);
	const reached = await button.evaluate(
		(el) => document.activeElement === el && el.matches(":focus-visible"),
	);
	if (!reached) return { reached, contrast: 0, size: 0, shadow: "" };
	await button.scrollIntoViewIfNeeded();
	const box = await button.boundingBox();
	if (!box) throw Error("focused card action has no box");
	const clip = {
		x: Math.floor(box.x) - 4,
		y: Math.floor(box.y) - 4,
		width: Math.ceil(box.width) + 8,
		height: Math.ceil(box.height) + 8,
	};
	const shot = async () =>
		PNG.sync.read(
			await page.screenshot({ clip, scale: "css", animations: "disabled" }),
		);
	const focused = await shot();
	const hidden = await button.evaluate((el) => {
		const style = (el as HTMLElement).style;
		const old = [
			style.getPropertyValue("outline-color"),
			style.getPropertyPriority("outline-color"),
		] as const;
		style.setProperty("outline-color", "transparent", "important");
		return old;
	});
	let underneath: PNG;
	try {
		underneath = await shot();
	} finally {
		await button.evaluate(
			(el, [color, priority]) =>
				(el as HTMLElement).style.setProperty("outline-color", color, priority),
			hidden,
		);
	}
	function contrast(x: number, y: number) {
		const a = pixelLuminance(focused, x, y),
			b = pixelLuminance(underneath, x, y);
		return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
	}
	const left = box.x - clip.x,
		top = box.y - clip.y,
		midX = left + box.width / 2;
	// Check both horizontal strokes of the two-pixel ring. Sample both pixels to tolerate a subpixel box origin.
	const topContrast = Math.max(
		contrast(midX, top - 1),
		contrast(midX, top - 2),
	);
	const bottomContrast = Math.max(
		contrast(midX, top + box.height),
		contrast(midX, top + box.height + 1),
	);
	return {
		reached,
		contrast: Math.min(topContrast, bottomContrast),
		size: Math.min(box.width, box.height),
		shadow: await button.evaluate((el) => getComputedStyle(el).boxShadow),
	};
}
