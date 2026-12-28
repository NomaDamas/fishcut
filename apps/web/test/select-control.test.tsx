import { expect, test } from "bun:test";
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
