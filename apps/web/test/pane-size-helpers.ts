import type { Page } from "playwright";

/** Drive the actual splitter until it reports the requested limit; its right and left handles grow in opposite directions. */
export async function reachPaneLimit(
	page: Page,
	side: "left" | "right",
	limit: "min" | "max",
): Promise<void> {
	const grip = page.getByTestId(`${side}-resizer`);
	const key =
		(side === "left") === (limit === "max") ? "ArrowRight" : "ArrowLeft";
	await grip.focus();
	for (let i = 0; i < 60; i++) {
		const atLimit = await grip.evaluate((el, bound) => {
			const now = el.getAttribute("aria-valuenow");
			return now !== null && now === el.getAttribute(`aria-value${bound}`);
		}, limit);
		if (atLimit) return;
		await grip.press(key);
		await page.evaluate(
			() =>
				new Promise<void>((resolve) => requestAnimationFrame(() => resolve())),
		);
	}
	throw new Error(
		`${side} splitter did not reach its ${limit}: ${await grip.getAttribute("aria-valuenow")} of ${await grip.getAttribute(`aria-value${limit}`)}`,
	);
}
