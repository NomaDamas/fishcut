// The WCAG A and AA rules of axe over one part of a page, in light and dark.
import { expect } from "bun:test";
import axe from "axe-core";
import type { Page } from "playwright";

export async function accessible(page: Page, selector: string) {
	await page.route("**/fishcut-axe.js", (route) =>
		route.fulfill({ body: axe.source, contentType: "application/javascript" }),
	);
	await page.addScriptTag({ url: "/fishcut-axe.js" });
	for (const colorScheme of ["light", "dark"] as const) {
		await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
		const found = await page.evaluate(async (root) => {
			const scan = (globalThis as typeof globalThis & { axe: typeof axe }).axe;
			const { violations } = await scan.run(root, {
				runOnly: {
					type: "tag",
					values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"],
				},
			});
			return violations.map(({ id, nodes }) => ({
				id,
				nodes: nodes.map((node) => node.failureSummary),
			}));
		}, selector);
		expect({ colorScheme, found }).toEqual({ colorScheme, found: [] });
	}
	await page.emulateMedia({ colorScheme: null, reducedMotion: null });
}
