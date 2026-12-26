import { expect } from "bun:test";
import { join } from "node:path";
import { chromium } from "playwright";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";

// #2559: an agent reports its cuts as a table, and the AI 작업실 column leaves a reply about 270px.
browserTest(
	"a table in a reply breaks its cells between words, and only the table scrolls when a word is too long",
	async () => {
		const build = await Bun.build({
			entrypoints: [join(import.meta.dir, "reply-table-fixture.tsx")],
			target: "browser",
			tsconfig: join(import.meta.dir, "../tsconfig.json"),
		});
		if (!build.success) throw new Error(build.logs.join("\n"));
		const [script, style] = await Promise.all(
			[".js", ".css"].map((end) =>
				build.outputs.find((f) => f.path.endsWith(end))?.text(),
			),
		);
		if (!script || !style) throw new Error("missing bundle");
		const browser = await chromium.launch();
		try {
			const page = await browser.newPage();
			await page.setContent(
				'<div id="root" style="width:270px;font:14px sans-serif"></div>',
			);
			await page.addStyleTag({ content: style });
			await page.addScriptTag({ content: script });
			await page.locator("table").last().waitFor();
			for (const name of ["cuts", "korean", "unbroken"]) {
				const seen = await page
					.locator(`[data-reply="${name}"]`)
					.evaluate((reply) => {
						const split: string[] = [];
						for (const cell of reply.querySelectorAll("th, td")) {
							const text = cell.firstChild as Text;
							for (const word of text.data.matchAll(/\S+/g)) {
								const range = document.createRange();
								range.setStart(text, word.index);
								range.setEnd(text, word.index + word[0].length);
								const lines = [...range.getClientRects()].map((r) => r.top);
								if (new Set(lines).size > 1) split.push(word[0]);
							}
						}
						const table = reply.querySelector("table")?.parentElement;
						return {
							split,
							replyOverflow: reply.scrollWidth - reply.clientWidth,
							tableScrolls: table
								? table.scrollWidth > table.clientWidth
								: undefined,
						};
					});
				expect(seen, name).toEqual({
					split: [],
					replyOverflow: 0,
					tableScrolls: name === "unbroken",
				});
			}
		} finally {
			await browser.close();
		}
	},
);
