import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { checkTree, DATA_SVG } from "../lib/ui-icon-check.ts";
import { cleanTemps, REPO_ROOT, tempDir } from "./helpers.ts";

afterAll(cleanTemps);

const web = (files: Record<string, string>) => {
	const root = tempDir("fishcuticons.");
	for (const [p, t] of Object.entries(files)) {
		const path = join(root, "apps/web/src", p);
		mkdirSync(dirname(path), { recursive: true });
		writeFileSync(path, t);
	}
	return root;
};
const brief = (root: string) =>
	checkTree(root).violations.map((v) => `${v.file}:${v.line} ${v.rule}`);

describe("UI icons", () => {
	test("the real tree passes", () => {
		expect(checkTree(REPO_ROOT).violations).toEqual([]);
	});

	test("a hand-drawn <svg> icon is rejected; a comment that names <svg> is not", () => {
		const root = web({
			"widgets/x/ui/X.tsx": `// draws no <svg> by hand\nexport const X = () => (\n\t<svg viewBox="0 0 16 16"><path d="M0 0" /></svg>\n);\n`,
		});
		expect(brief(root)).toEqual([
			"apps/web/src/widgets/x/ui/X.tsx:3 no-inline-svg",
		]);
	});

	test("a data picture file passes at its count and fails with one more <svg>", () => {
		const [file, { count }] = Object.entries(DATA_SVG)[0] ?? ["", { count: 0 }];
		const svg = "\t<svg />\n";
		expect(
			brief(
				web({
					[file]: `export const A = () => (\n<>\n${svg.repeat(count)}</>\n);\n`,
				}),
			),
		).toEqual([]);
		expect(
			brief(
				web({
					[file]: `export const A = () => (\n<>\n${svg.repeat(count + 1)}</>\n);\n`,
				}),
			),
		).toHaveLength(count + 1);
	});

	test('createElement("svg") and an <svg> after a // inside a string are rejected', () => {
		const root = web({
			"widgets/x/ui/X.tsx": `import { createElement } from "react";\nexport const X = () => createElement("svg", { viewBox: "0 0 1 1" });\nconst u = "https://x"; export const Y = () => <svg />;\n`,
		});
		expect(brief(root)).toEqual([
			"apps/web/src/widgets/x/ui/X.tsx:2 no-inline-svg",
			"apps/web/src/widgets/x/ui/X.tsx:3 no-inline-svg",
		]);
	});

	test("any react-icons set passes in icons.tsx; react-icons elsewhere, or IconBase and GenIcon, are rejected", () => {
		const root = web({
			"shared/ui/icons.tsx": `import { LuPlay } from "react-icons/lu";\nimport { SiYoutube } from "react-icons/si";\nimport type { IconType } from "react-icons";\nimport { IconBase } from "react-icons";\nimport { GenIcon } from "react-icons/lib";\n`,
			"widgets/y/ui/Y.tsx": `import { LuX } from "react-icons/lu";\n`,
		});
		expect(brief(root).sort()).toEqual([
			"apps/web/src/shared/ui/icons.tsx:4 react-icons-sets",
			"apps/web/src/shared/ui/icons.tsx:5 react-icons-sets",
			"apps/web/src/widgets/y/ui/Y.tsx:1 one-icon-module",
		]);
	});

	test("symbol characters used as icons are rejected; text symbols, sizes and comments are not", () => {
		const icons = [
			"<span>▶</span>",
			"<b>▲ 높음</b>",
			"<i>‹ ◆ ›</i>",
			'<Tile glyph="◎" />',
			"<button>×</button>",
			"<button>+</button>",
			'<button>{"×"}</button>',
			'<button>\n\t{open ? "−" : "+"}\n</button>',
			'<span>{"▶"}</span>',
			'<i>{done ? "✓" : "✕"}</i>',
			'<b>{"✖"}</b>',
			'<i>{done && "✓"}</i>',
			'<i>{label || "✕"}</i>',
			'<i>{label ?? "▶"}</i>',
			'<i>{a && b ? x : "◆"}</i>',
			"<a>\n\t← 돌아가기\n</a>",
		];
		const text = [
			"<p>{w} × {h}</p>",
			'<p title="1080 × 1920" />',
			'<p title="앱 설정 (⌘,)" />',
			"<small>조각 / ↑↓로 이동</small>",
			'<p>{n >= 0 ? "+" : ""}{n}</p>',
			'<b onClick={() => { add("+"); }}>더하기</b>',
			'<p>{w}{" × "}{h}</p>',
			'<p>{d < 0 ? "−" : ""}{Math.abs(d)} dB</p>',
			'<p title="−3 dB" />',
			'<i>{op === "+" ? <PlusIcon /> : <MinusIcon />}</i>',
			'<i>{sign === "−"}</i>',
			'<i>{names.join(" + ")}</i>',
			'<i>{"+" + extra}</i>',
			'<i>{(n > 0 ? "+" : "−") + Math.abs(n)}</i>',
			'<i>{a?.b ?? "+x"}</i>',
			'<i>{sign === "−" && <MinusIcon />}</i>',
			'<i>{"+" === k || ok}</i>',
			'<i>{f("+") && name}</i>',
			"// ◆ marks a keyframe",
			"{/* ▶ plays */}",
		];
		const file = (lines: string[]) =>
			`export const A = () => (\n<>\n${lines.join("\n")}\n</>\n);\n`;
		const bad = brief(web({ "widgets/g/ui/G.tsx": file(icons) }));
		expect(bad.every((v) => v.endsWith("no-glyph-icon"))).toBe(true);
		expect(new Set(bad.map((v) => v.split(" ")[0])).size).toBe(icons.length);
		expect(brief(web({ "widgets/t/ui/T.tsx": file(text) }))).toEqual([]);
		// a function body after a return type that ends in `>`, with `<` after it, is not a JSX expression
		expect(
			brief(
				web({
					"widgets/f/ui/F.tsx": `function sign(ok: boolean): Set<string> { return new Set([ok ? "+" : "−"]); }\n<b>{[...sign(true)]}</b>;\nfunction one(ok: boolean): Array<string> { return [ok ? "+" : "−"] }\nfunction two(ok: boolean): Promise<string> { return ok ? Promise.resolve("+") : Promise.resolve("−") }\n<i />;\nconst three = (ok: boolean): Array<string> => { return ok ? ["+"] : ["−"] };\n<i />;\n`,
				}),
			),
		).toEqual([]);
	});

	test("the class word btn outside Button.tsx is rejected; other names with the letters pass", () => {
		const bad = [
			'<button className="btn insp-action">분석</button>',
			'<label className="btn insp-action">파일</label>',
			// a template class list: `btn ${extra}`
			"<a className={`btn $" + "{extra}`}>링크</a>",
			'<a className={on ? "btn btn-primary" : "x"}>링크</a>',
			"<b className='look btn'>b</b>",
			// markup in a string, a variable a className reads later, a classList call, an object of classes
			"<i dangerouslySetInnerHTML={{ __html: '<b class=\"btn\">x</b>' }} />",
			'{(() => { const look = "btn insp-action"; return <b className={look} />; })()}',
			'<b ref={(e) => e?.classList.add("btn")} />',
			'<b className={cx({ btn: true }, "btn")} />',
		];
		const good = [
			'<p className="btn-like my-btn insp-btn btnish">x</p>',
			"<p className={buttonClass({ className: extra })}>x</p>",
			'<p data-kind="btn">x</p>',
			'<p aria-label="btn" title="a btn-like name">x</p>',
			'// className="btn" in a comment',
			'<Button className="insp-action">x</Button>',
		];
		const file = (lines: string[]) =>
			`export const A = () => (\n<>\n${lines.join("\n")}\n</>\n);\n`;
		const root = web({
			"widgets/b/ui/B.tsx": file(bad),
			"widgets/g/ui/G.tsx": file(good),
			"shared/ui/Button.tsx": `export const B = () => <button className={["btn", s.button].join(" ")} />;\n`,
		});
		const hits = brief(root);
		expect(
			hits.every((v) => v.startsWith("apps/web/src/widgets/b/ui/B.tsx:")),
		).toBe(true);
		expect(hits.filter((v) => v.endsWith("btn-class"))).toHaveLength(
			bad.length,
		);
	});
});
