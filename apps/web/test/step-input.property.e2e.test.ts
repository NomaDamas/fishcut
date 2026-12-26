import { expect } from "bun:test";
import { join } from "node:path";
import { chromium } from "playwright";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";

// 7eae559ab: a click both picks a previously unpicked step and toggles its controlled checkbox exactly once.
browserTest(
	"the first pointer activation of an unpicked step applies the checkbox change",
	async () => {
		const build = await Bun.build({
			entrypoints: [join(import.meta.dir, "step-input-fixture.tsx")],
			target: "browser",
			tsconfig: join(import.meta.dir, "../tsconfig.json"),
		});
		const script = build.outputs.find((f) => f.path.endsWith(".js"));
		if (!build.success || !script) throw Error(build.logs.join("\n"));
		const bundle = await script.text();
		const browser = await chromium.launch();
		try {
			const page = await browser.newPage();
			await page.route("http://fixture.test/**", (route) => {
				const js = new URL(route.request().url()).pathname === "/app.js";
				return route.fulfill({
					contentType: js ? "application/javascript" : "text/html",
					body: js
						? bundle
						: '<div id="root"></div><script src="/app.js"></script>',
				});
			});
			await page.goto("http://fixture.test/");
			await page.getByRole("checkbox").first().waitFor();
			for (const status of ["done", "blocked", "todo", "stale"])
				for (const initial of [false, true]) {
					const row = page.getByTestId(`step-${status}-${initial}`);
					const field = row.getByRole("checkbox");
					const state = row.locator("output");
					expect(await state.getAttribute("data-picked")).toBe("false");
					await field.click();
					await row.locator('output[data-picked="true"]').waitFor();
					expect(await field.isChecked()).toBe(!initial);
					expect(await state.getAttribute("data-checked")).toBe(
						String(!initial),
					);
				}
		} finally {
			await browser.close();
		}
	},
);
