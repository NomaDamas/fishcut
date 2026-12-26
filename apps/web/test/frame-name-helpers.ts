// The 틀 이름 on a project's card (#2021, plain text since #2047): it is in the line under the poster, never over the picture, and in the same
// place whichever poster the card shows. Checks for the e2e tests of 모든 영상 and the home's continue row.
// The 틀 이름 is found by its words, not by a class, so the same check fails on the code that put it inside the poster.
import { expect } from "bun:test";
import type { Page } from "playwright";
import { until } from "../../../scripts/proof/e2e/browser.ts";
import { contrastSamples } from "./text-contrast-helpers.ts";

interface Rect {
	x: number;
	y: number;
	width: number;
	height: number;
}

export const overlap = (a: Rect, b: Rect) =>
	Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) *
	Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));

/**
 * Holds the poster route of every card: "pending" answers 202 so a card keeps the poster it shows before its picture
 * arrives, "picture" answers a JPEG so it shows a drawn one. `asked` has the project ids that were asked.
 */
export async function stubPosters(page: Page, mode: "pending" | "picture") {
	const asked = new Set<string>();
	const jpeg = Buffer.from(
		await page.evaluate(() => {
			const canvas = document.createElement("canvas");
			canvas.width = 360;
			canvas.height = 640;
			const context = canvas.getContext("2d");
			if (!context) throw new Error("canvas unavailable");
			context.fillStyle = "#8a5cf6";
			context.fillRect(0, 0, 360, 640);
			context.fillStyle = "#f59e0b";
			context.fillRect(0, 0, 180, 320);
			return canvas.toDataURL("image/jpeg", 0.8).split(",")[1] ?? "";
		}),
		"base64",
	);
	const pattern = /\/api\/projects\/([^/]+)\/poster/;
	await page.route(pattern, (route) => {
		const id = pattern.exec(new URL(route.request().url()).pathname)?.[1];
		if (id) asked.add(decodeURIComponent(id));
		return mode === "pending"
			? route.fulfill({
					status: 202,
					contentType: "application/json",
					body: JSON.stringify({ ok: true, ready: false, retry_ms: 600_000 }),
				})
			: route.fulfill({ status: 200, contentType: "image/jpeg", body: jpeg });
	});
	return {
		asked,
		stop: () => page.unroute(pattern),
	};
}

/** Shows `hash` with every card mounted again (a card asks for its poster once, when it mounts and is in view). */
export async function showFresh(page: Page, hash: string) {
	await page.evaluate((h) => {
		location.hash = h;
	}, hash);
	await page.reload();
	await page.locator("[data-project-id]").first().waitFor();
}

/**
 * The project's card on the current view: its frame's name is under the poster and beside or under the name, the poster is
 * the one `picture` asks for, the card's accessible name is the project's name (and time) only, and no card has an empty
 * line. Returns where the 틀 이름 is, relative to the card, to compare between the two posters.
 */
export async function checkFrameNameBelowPoster(
	page: Page,
	o: {
		id: string;
		label: string;
		/** Every project id on the view that has a frame (the other cards have no 틀 이름). */
		framed: string[];
		picture: boolean;
		asked: Set<string>;
	},
) {
	const card = page.locator(`[data-project-id="${o.id}"]`);
	await card.waitFor();
	await until(async () => o.asked.has(o.id), "the card to ask for its poster");
	if (o.picture)
		await until(
			() =>
				card
					.locator(".rendered-poster img")
					.evaluate(
						(i) =>
							(i as HTMLImageElement).complete &&
							(i as HTMLImageElement).naturalWidth > 0,
					),
			"the picture to load",
		);
	else {
		await page.waitForTimeout(300); // a 202 answer was given: the card must still show the poster it had
		expect(await card.locator(".rendered-poster").count()).toBe(0);
		expect(await card.locator(".frame-poster, .blueprint-poster").count()).toBe(
			1,
		);
	}
	await card.scrollIntoViewIfNeeded();
	const frameName = card.getByText(o.label, { exact: true });
	expect(await frameName.count(), "the frame's name is on the card once").toBe(
		1,
	);
	const poster = await card.locator(".mac-poster").boundingBox();
	const box = await frameName.boundingBox();
	const outer = await card.boundingBox();
	if (!poster || !box || !outer) throw new Error("the card has no box");
	expect(overlap(poster, box), "the 틀 이름 covers the poster").toBe(0);
	expect(box.y, "the 틀 이름 is under the poster").toBeGreaterThanOrEqual(
		poster.y + poster.height - 0.5,
	);
	expect(box.x).toBeGreaterThanOrEqual(outer.x - 0.5);
	expect(box.x + box.width).toBeLessThanOrEqual(outer.x + outer.width + 0.5);
	expect(box.y + box.height).toBeLessThanOrEqual(outer.y + outer.height + 0.5);
	// the card's accessible name stays the project's name (and its time): the 틀 이름 is hidden like the poster
	const nameLine = (await card.ariaSnapshot()).split("\n")[0] ?? "";
	const shownName = await card.locator("strong").innerText();
	const time = (await card.getByTestId("project-opened").count())
		? await card.getByTestId("project-opened").innerText()
		: "";
	expect(nameLine).toBe(
		`- button "${[shownName, time].filter(Boolean).join(" ")}":`,
	);
	expect(await frameName.getAttribute("aria-hidden")).toBe("true");
	// no card has a line with nothing in it, and a card with no frame has no 틀 이름
	for (const other of await page.locator("[data-project-id]").all()) {
		const otherId = await other.getAttribute("data-project-id");
		const heights = await other.evaluate((el) =>
			[...el.children].map((c) => c.getBoundingClientRect().height),
		);
		expect(
			heights.every((h) => h > 0),
			`${otherId} has an empty line`,
		).toBe(true);
		expect(
			await other.locator(".frame-name").count(),
			`${otherId} 틀 이름 count`,
		).toBe(o.framed.includes(otherId ?? "") ? 1 : 0);
	}
	return { x: box.x - outer.x, y: box.y - outer.y };
}

/** The 틀 이름 reads at 4.5:1 or better on the card's own ground in both appearances (it has no fill of its own since #2047). */
export async function checkFrameNameContrast(page: Page, id: string) {
	const frameName = page.locator(`[data-project-id="${id}"] .frame-name`);
	try {
		for (const colorScheme of ["light", "dark"] as const) {
			await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
			await page.waitForFunction(
				(theme) => document.documentElement.dataset.theme === theme,
				colorScheme,
			);
			const samples = await frameName.evaluateAll(contrastSamples);
			expect(samples).toHaveLength(1);
			expect(samples[0]?.ratio, colorScheme).toBeGreaterThanOrEqual(4.5);
		}
	} finally {
		await page.emulateMedia({ colorScheme: null, reducedMotion: null });
	}
}
