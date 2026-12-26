import type { Locator, Page } from "playwright";
import { PNG } from "pngjs";

export function pixelLuminance(png: PNG, x: number, y: number) {
	const offset = 4 * (Math.round(y) * png.width + Math.round(x));
	const linear = (i: number) => {
		const v = (png.data[offset + i] ?? 0) / 255;
		return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
	};
	return 0.2126 * linear(0) + 0.7152 * linear(1) + 0.0722 * linear(2);
}

/** The weakest of three positions along the top edge. At each, the painted line or the field fill can distinguish the control. */
export async function fieldEdgeContrast(page: Page, field: Locator) {
	await field.scrollIntoViewIfNeeded();
	const box = await field.boundingBox();
	if (!box || box.width < 12 || box.height < 8 || box.y < 4)
		throw Error(
			"field edge must be on screen with room for its surrounding panel",
		);
	const top = Math.floor(box.y);
	const left = Math.floor(box.x);
	const clip = { x: left, y: top - 4, width: Math.ceil(box.width), height: 10 };
	const frame = PNG.sync.read(
		await page.screenshot({ clip, scale: "css", animations: "disabled" }),
	);
	return Math.min(
		...[0.25, 0.5, 0.75].map((fraction) => {
			const x = box.x - left + fraction * box.width;
			const panel = pixelLuminance(frame, x, 0);
			// Include both device pixels adjacent to a fractional CSS edge and the fill immediately inside.
			return Math.max(
				...[4, 5, 7].map((y) => {
					const ink = pixelLuminance(frame, x, y);
					return (Math.max(panel, ink) + 0.05) / (Math.min(panel, ink) + 0.05);
				}),
			);
		}),
	);
}

// Runs inside Chromium via Playwright evaluateAll. Compare the text ink against its background.
export function contrastSamples(labels: Element[], pseudo?: "::placeholder") {
	function layer() {
		const canvas = document.createElement("canvas");
		canvas.width = 2;
		canvas.height = 1;
		const context = canvas.getContext("2d", { willReadFrequently: true });
		if (!context) throw new Error("canvas context unavailable");
		return context;
	}
	let child = layer();
	let parent = layer();
	function luminance(rgb: Uint8ClampedArray, start: number) {
		const linear = (byte: number) => {
			const v = byte / 255;
			return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
		};
		return (
			0.2126 * linear(rgb[start] ?? 0) +
			0.7152 * linear(rgb[start + 1] ?? 0) +
			0.0722 * linear(rgb[start + 2] ?? 0)
		);
	}
	return labels.map((el) => {
		const style = getComputedStyle(el, pseudo);
		child.clearRect(0, 0, 2, 1);
		child.fillStyle = style.backgroundColor;
		child.fillRect(0, 0, 2, 1);
		child.fillStyle = el instanceof SVGElement ? style.fill : style.color;
		child.fillRect(1, 0, 1, 1);

		// Opacity applies to a group's completed painting (including an opaque child background).
		// Compose inside-out instead of multiplying only the final text color by the leaf's opacity.
		let opacity = Number(style.opacity);
		for (
			let ancestor: Element | null = pseudo ? el : el.parentElement;
			ancestor;
			ancestor = ancestor.parentElement
		) {
			const ancestorStyle = getComputedStyle(ancestor);
			parent.clearRect(0, 0, 2, 1);
			parent.fillStyle = ancestorStyle.backgroundColor;
			parent.fillRect(0, 0, 2, 1);
			parent.globalAlpha = opacity;
			parent.drawImage(child.canvas, 0, 0);
			parent.globalAlpha = 1;
			[child, parent] = [parent, child];
			opacity = Number(ancestorStyle.opacity);
		}
		parent.fillStyle = "white";
		parent.fillRect(0, 0, 2, 1);
		parent.globalAlpha = opacity;
		parent.drawImage(child.canvas, 0, 0);
		parent.globalAlpha = 1;
		const pixels = parent.getImageData(0, 0, 2, 1).data;
		const surface = luminance(pixels, 0);
		const ink = luminance(pixels, 4);
		return {
			control: el.getAttribute("data-testid") ?? el.outerHTML,
			ratio: (Math.max(ink, surface) + 0.05) / (Math.min(ink, surface) + 0.05),
		};
	});
}
