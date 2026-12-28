import { describe, expect, test } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { PROGRAM_ROOT } from "@fishcut/core/program-root";
import {
	GUIDE_PAGE_LENGTH,
	listProductionGuides,
	paginateGuide,
	readProductionGuide,
	readProductionSkill,
} from "../src/pi-production-guide.ts";

describe("Pi production guides", () => {
	test("reads the canonical skill whole and links to the workflow and production references", () => {
		const first = readProductionGuide({ topic: "skill" });
		const canonical = readFileSync(join(PROGRAM_ROOT, first.path), "utf8");
		// The reader pages long files and links are computed per page, so read every page, whatever the length.
		const pages = Array.from({ length: first.pages }, (_, index) =>
			readProductionGuide({ topic: "skill", page: index + 1 }),
		);
		expect(pages.map(({ content }) => content).join("")).toBe(canonical);
		expect(readProductionSkill()).toEqual({
			path: first.path,
			content: canonical,
		});
		const links = pages.flatMap((part) => part.links);
		expect(links).toContainEqual({
			path: ".agents/skills/fishcut/references/WORKFLOW.md",
		});
		expect(links).toContainEqual({
			path: ".agents/skills/fishcut/references/voice-and-timing.md",
		});
		expect(listProductionGuides().map(({ topic }) => topic)).toEqual(
			expect.arrayContaining([
				"workflow",
				"brief",
				"script",
				"research",
				"assets",
				"voice",
				"visuals",
				"review",
			]),
		);
		expect(readProductionGuide().topic).toBe("workflow");
	});

	test("routes the workflow to public frame, script-style and synthetic example sources", () => {
		const workflow = readProductionGuide();
		const catalogLink = workflow.links.find(
			({ path }) => path === "packages/core/templates/README.md",
		);
		expect(catalogLink).toBeDefined();
		const catalog = readProductionGuide({ path: catalogLink?.path });
		const canvasLink = catalog.links.find(
			({ path }) => path === "packages/core/templates/frames/canvas.json",
		);
		const skitLink = catalog.links.find(
			({ path }) => path === "packages/core/templates/styles/tap-skit.json",
		);
		expect(canvasLink).toBeDefined();
		expect(skitLink).toBeDefined();
		const canvas = readProductionGuide({ path: canvasLink?.path });
		const skit = readProductionGuide({ path: skitLink?.path });
		expect(JSON.parse(canvas.content).id).toBe("canvas");
		expect(JSON.parse(skit.content).id).toBe("tap-skit");
		expect(catalog.links).toContainEqual({
			path: "packages/core/templates/guides/frames/canvas/layout.md",
		});
		expect(canvas.links).toContainEqual({
			path: "packages/core/templates/guides/frames/canvas/layout.md",
		});
		expect(skit.links).toContainEqual({
			path: "packages/core/templates/guides/styles/tap-skit/README.md",
		});
		const script = readProductionGuide({ topic: "script" });
		expect(script.links).toContainEqual({
			path: ".agents/skills/fishcut/references/default-script.md",
		});
		const outline = readProductionGuide({ topic: "script-outline" });
		const privateExample = outline.links.find(
			({ availability }) => availability === "private",
		);
		expect(privateExample?.alternative).toContain("script_screen.txt");
		expect(privateExample?.reason).toContain("synthetic, not approved");
		expect(() => readProductionGuide({ path: privateExample?.path })).toThrow(
			"Private approved example excluded",
		);
		expect(
			readProductionGuide({ path: privateExample?.alternative }).content,
		).toContain("터미널 한 줄로 쇼츠 만들기");
	});

	test("returns bounded pages of real Markdown in order", () => {
		expect(GUIDE_PAGE_LENGTH).toBe(32_000);
		const first = readProductionGuide({ topic: "assets" });
		expect(first.pages).toBeGreaterThanOrEqual(1);
		const pages = Array.from({ length: first.pages }, (_, index) =>
			readProductionGuide({ path: first.path, page: index + 1 }),
		);
		expect(pages[0]).toEqual(first);
		for (const part of pages) {
			expect(part.content.length).toBeGreaterThan(0);
			expect(part.content.length).toBeLessThanOrEqual(GUIDE_PAGE_LENGTH);
		}
		expect(pages.map(({ content }) => content).join("")).toBe(
			readFileSync(join(PROGRAM_ROOT, first.path), "utf8"),
		);
		const longText = "x".repeat(GUIDE_PAGE_LENGTH + 500);
		const paged = paginateGuide(longText);
		expect(paged.length).toBe(2);
		expect(paged[0]?.length).toBe(GUIDE_PAGE_LENGTH);
		expect(paged[1]?.length).toBe(500);
		expect(paged.join("")).toBe(longText);
		expect(() =>
			readProductionGuide({ path: first.path, page: first.pages + 1 }),
		).toThrow("page");
		expect(() => readProductionGuide({ page: 1.5 })).toThrow("page");
	});

	// 21c721eaa: the complete skill for the system prompt remains independent of the interactive guide's page size.
	test("whole-skill reads and reassembled pages preserve text across page boundaries", () => {
		const fixture = mkdtempSync(join(tmpdir(), "fc-guide-skill."));
		const path = ".agents/skills/fishcut/SKILL.md";
		try {
			mkdirSync(dirname(join(fixture, path)), { recursive: true });
			for (const length of [
				1, 9999, 10000, 10001, 31999, 32000, 32001, 64501,
			]) {
				for (const separator of ["", "\n", "\n\n"]) {
					const unit = `항목${separator}`;
					const text =
						unit.repeat(Math.ceil(length / unit.length)).slice(0, length) +
						"끝";
					writeFileSync(join(fixture, path), text);
					const first = readProductionGuide({ topic: "skill" }, fixture);
					const pages = Array.from(
						{ length: first.pages },
						(_, i) =>
							readProductionGuide({ topic: "skill", page: i + 1 }, fixture)
								.content,
					);
					expect(pages.join(""), `length ${length}`).toBe(text);
					expect(readProductionSkill(fixture)).toEqual({ path, content: text });
				}
			}
		} finally {
			rmSync(fixture, { recursive: true, force: true });
		}
	});

	test("rejects absolute, encoded, traversal and nonproduction inputs", () => {
		const path = ".agents/skills/fishcut/references/WORKFLOW.md";
		for (const invalid of [
			`./${path}`,
			`/${path}`,
			`.agents/skills/fishcut/references/../references/WORKFLOW.md`,
			`.agents/skills/fishcut/references/%2e%2e/references/WORKFLOW.md`,
			"docs/decisions.md",
			"docs/production/WORKFLOW.md",
			".agents/skills/fishcut/scripts/fishcut.py",
			".env",
		]) {
			expect(() => readProductionGuide({ path: invalid })).toThrow(
				"Unknown production guide path",
			);
		}
		expect(() => readProductionGuide({ topic: "constructor" })).toThrow(
			"Unknown production guide topic",
		);
		expect(() => readProductionGuide({ topic: "skill", path })).toThrow(
			"Choose one",
		);
	});

	test("refuses symlinked files and symlinked parent directories", () => {
		const fixture = mkdtempSync(join(tmpdir(), "fc-guide-files."));
		try {
			const normal = join(fixture, "normal");
			const linked = join(fixture, "linked");
			const external = join(fixture, "external");
			const path = ".agents/skills/fishcut/references/WORKFLOW.md";
			mkdirSync(dirname(join(normal, path)), { recursive: true });
			mkdirSync(join(external, "skills/fishcut/references"), {
				recursive: true,
			});
			mkdirSync(linked);
			const target = join(external, "skills/fishcut/references/WORKFLOW.md");
			writeFileSync(target, "not the canonical guide");
			symlinkSync(target, join(normal, path));
			symlinkSync(external, join(linked, ".agents"));
			for (const root of [normal, linked])
				expect(() => readProductionGuide({ path }, root)).toThrow(
					"without symlinks",
				);
		} finally {
			rmSync(fixture, { recursive: true, force: true });
		}
	});
});
