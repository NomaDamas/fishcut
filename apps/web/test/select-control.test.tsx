import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { Select } from "../src/shared/ui/Select.tsx";

test("the shared select owns the product select control class", () => {
	const html = renderToStaticMarkup(
		<Select
			aria-label="테마"
			value="dark"
			onPick={() => {}}
			options={[["dark", "어두운 화면"]]}
		/>,
	);

	expect(html).toContain('class="select-control select-overlay"');
	expect(html).toContain('aria-haspopup="listbox"');
	expect(html).toContain(
		'class="select-face" aria-hidden="true" role="button" tabindex="-1"',
	);
	expect(html).toContain(
		'<option value="dark" selected="">어두운 화면</option>',
	);
});

test("selects with custom children mirror their native options into the popover", () => {
	const html = renderToStaticMarkup(
		<Select
			aria-label="모델"
			value="default"
			onPick={() => {}}
			options={[["model", "모델"]]}
		>
			<option value="default">기본</option>
		</Select>,
	);

	expect(html).toContain('class="select-control select-overlay"');
	expect(html).toContain("select-face");
	expect(html).toContain('<option value="default" selected="">기본</option>');
	expect(html).toContain('<option value="model">모델</option>');
});

test("the class a caller gives is on the box that holds the real select, so a hidden box takes it off the Tab order (#2951)", () => {
	const html = renderToStaticMarkup(
		<Select
			className="settings-mobile-nav"
			aria-label="설정 구역"
			value="appearance"
			onPick={() => {}}
			options={[["appearance", "화면"]]}
		/>,
	);

	expect(html).toMatch(/^<div class="select-root settings-mobile-nav">/);
	expect(html.match(/settings-mobile-nav/g)).toHaveLength(1);
});

test("no stylesheet sizes or draws the real select, which lies unseen over the box: that look goes on .select-root (#2951)", () => {
	// what a rule may still say of the element itself: the page's font, the native drag region, the focus of any control
	const MAY = new Set([
		"font",
		"color",
		"-webkit-app-region",
		"outline",
		"outline-offset",
		"box-shadow",
	]);
	const src = join(import.meta.dir, "../src");
	const wrong: string[] = [];
	for (const file of new Bun.Glob("**/*.css").scanSync(src)) {
		// the control's own sheet places the real select over its box
		if (file.endsWith("shared/ui/Select.module.css")) continue;
		const css = readFileSync(join(src, file), "utf8").replace(
			/\/\*[\s\S]*?\*\//g,
			"",
		);
		for (const [, selector = "", body = ""] of css.matchAll(
			/([^{};]+)\{([^{}]*)\}/g,
		)) {
			if (
				!/(?<![\w.#-])select(?![\w-])/.test(
					selector.replace(/:has\([^)]*\)/g, ""),
				)
			)
				continue;
			const says = body
				.split(";")
				.map((line) => line.split(":")[0]?.trim() ?? "")
				.filter((name) => name && !MAY.has(name));
			if (says.length > 0)
				wrong.push(
					`${file}: ${selector.trim().replace(/\s+/g, " ")} { ${says.join(", ")} }`,
				);
		}
	}
	expect(wrong).toEqual([]);
});
