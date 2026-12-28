import { afterEach, expect, test } from "bun:test";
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
import { parseSkill } from "@fishcut/core/skill-file";
import {
	BUNDLED_TEMPLATES,
	frameSteps,
	startsComposition,
	styleFrames,
} from "@fishcut/core/templates";
import {
	bundledReferenceFiles,
	bundledSkillMarkdown,
} from "../src/bundled-skill-content.ts";
import { PRODUCTION_GUIDE_PATHS } from "../src/pi-production-guide.ts";

const temporary: string[] = [];
function folder() {
	const dir = mkdtempSync(join(tmpdir(), "fc-skill-content-"));
	temporary.push(dir);
	return dir;
}
afterEach(() => {
	for (const dir of temporary.splice(0))
		rmSync(dir, { recursive: true, force: true });
});

const stylesOf = (id: string) =>
	BUNDLED_TEMPLATES.styles.filter((s) => styleFrames(s).includes(id));
const presetsOf = (id: string) =>
	BUNDLED_TEMPLATES.textStyles.filter((p) => p.frame === id);
const GUIDES = "packages/core/templates/guides";
// The four registered guides (pi-production-guide.ts) that belong to a frame or a style folder.
const WINDOW = `${GUIDES}/frames/canvas/claude-code-window.md`;
const DESIGN = `${GUIDES}/frames/canvas/design.md`;
const LAYOUT = `${GUIDES}/frames/canvas/layout.md`;
const TAP_SKIT = `${GUIDES}/styles/tap-skit/README.md`;

test("every bundled frame has a parseable SKILL.md that lists its build steps in order", () => {
	for (const frame of BUNDLED_TEMPLATES.frames) {
		const styles = stylesOf(frame.id);
		const references = bundledReferenceFiles(frame, styles).map(
			(file) => file.relativePath,
		);
		const text = bundledSkillMarkdown(
			frame,
			styles,
			presetsOf(frame.id),
			references,
		);
		const skill = parseSkill(frame.id, text);
		expect(skill.name).toBe(frame.id);
		expect(skill.description).toStartWith(
			`Use the Fishcut ${frame.id} template for this layout. `,
		);
		expect([...skill.description].length).toBeLessThanOrEqual(1024);
		let from = text.indexOf("## Build steps");
		expect(from).toBeGreaterThan(0);
		for (const [index, step] of frameSteps(frame).entries()) {
			const line = `${index + 1}. ${step.label} (\`${step.id}\`): ${step.sends.map((s) => `\`${s}\``).join(", ")}`;
			const at = text.indexOf(line, from);
			expect(at).toBeGreaterThan(from - 1);
			from = at;
		}
		expect(text.indexOf("## Build steps")).toBeLessThan(
			text.indexOf("## Start a project"),
		);
		expect(text).toContain(`[the frame](assets/frames/${frame.id}.json)`);
		// the steps are what the CLI sends: the app chat takes only some of them
		expect(text).toContain("for the frame as shipped");
		for (const name of [
			"composition.*",
			"manim.render",
			"segment.add",
			"segment.set_anchors",
		])
			expect(text).toContain(`\`${name}\``);
		expect(text).toContain(
			`fishcut create [<folder>] --frame ${frame.id} --style <style>`,
		);
		expect(text).toContain(`start with \`${frame.default_style}\``);
		expect(text).toContain(
			`\`apply\` and \`{"type":"frame.apply","params":{"frame":"${frame.id}","style":"<style>"}}\``,
		);
		expect(text).toContain(
			"checks a project against the style's numeric rules and the frame",
		);
		expect(text).toContain("`structure`");
		expect(text).toContain("`numeric`");
		expect(text).toContain("`checklist`");
		for (const style of styles)
			expect(text).toContain(
				`- [${style.label}](assets/styles/${style.id}.json) - ${style.summary}`,
			);
		// the app chat starts a project with project_create, which cannot copy a starter composition
		const dir = frame.composition?.dir;
		if (startsComposition(frame)) {
			expect(dir).toBeString();
			expect(text).toContain(
				`copies the frame's starter composition into the project's \`${dir}/\` folder (job \`composition.start\`, not an undo step)`,
			);
			expect(text).toContain("applies the frame and style only");
			expect(text).toContain(
				`does not copy the starter composition into \`${dir}/\``,
			);
			expect(text).toContain("from the start window or with `fishcut create");
			expect(text).toContain(
				"a project made with `project_create` would lack it",
			);
			expect(text).not.toContain("hands off to the new project's chat");
		} else {
			expect(text).not.toContain("starter composition");
			expect(text).not.toContain("start window");
			expect(text).toContain(
				"`project_create` makes the project (it takes a name only) and hands off to the new project's chat",
			);
			expect(text).toContain(
				"Before calling `project_create`, write the frame and style you chose in your reply",
			);
			expect(text).toContain("not tool results such as this file");
		}
		// the References section lists exactly the reference files, and only when there are some
		expect(text.includes("## References")).toBe(references.length > 0);
		const links = [...text.matchAll(/\]\(([^)\s]+)\)/g)].map((m) => m[1]);
		expect(links.filter((l) => l?.startsWith("references/"))).toEqual(
			references,
		);
	}
	// the frames with a starter composition: the HyperFrames frames, not list-card (built later from its inputs)
	const starting = BUNDLED_TEMPLATES.frames
		.filter(startsComposition)
		.map((f) => f.id);
	expect(starting).toContain("canvas");
	expect(starting).toContain("product-stage");
	expect(starting).not.toContain("list-card");
});

test("text styles and references are listed only when there are some", () => {
	const frame = BUNDLED_TEMPLATES.frames.find((f) => f.id === "list-card");
	if (!frame) throw new Error("list-card is bundled");
	const styles = stylesOf(frame.id);
	const bare = bundledSkillMarkdown(frame, styles, [], []);
	const full = bundledSkillMarkdown(
		frame,
		styles,
		[{ id: "list-card.title", label: "제목" }],
		["references/frame/a.md", "references/styles/top-list/b.json"],
	);
	expect(bare).not.toContain("## Text styles");
	expect(bare).not.toContain("## References");
	// the optional sections are the only difference, and they come last
	const shared = bare.slice(0, bare.indexOf("\n## Script styles"));
	expect(shared.length).toBeGreaterThan(0);
	expect(full.startsWith(shared)).toBe(true);
	expect(full).toContain("- [제목](assets/text-styles/list-card.title.json)");
	expect(full).toContain(
		"## References\n\nRead these with `fishcut_guide` (`skill` and `path`) when the work needs them.\n\n- [references/frame/a.md](references/frame/a.md)\n- [references/styles/top-list/b.json](references/styles/top-list/b.json)\n",
	);
	expect(full.indexOf("## Text styles")).toBeLessThan(
		full.indexOf("## References"),
	);
});

function put(root: string, path: string, body: string | Buffer) {
	const file = join(root, path);
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, body);
}

/** A program folder with the four registered guides and, when `decoys`, what a checkout may keep beside them. */
function program(decoys = true) {
	const root = folder();
	for (const path of [WINDOW, DESIGN, LAYOUT, TAP_SKIT])
		put(root, path, `guide ${path}`);
	if (decoys) {
		put(root, `${GUIDES}/frames/canvas/unregistered.md`, "not registered");
		put(root, `${GUIDES}/frames/canvas/prompts/2026-12-03.json`, "[]");
		put(root, `${GUIDES}/frames/canvas/prompts/x.JSON`, "[]");
		put(root, `${GUIDES}/frames/letterbox/layout.md`, "not registered");
		put(root, `${GUIDES}/styles/tap-skit/notes.md`, "not registered");
		put(root, `${GUIDES}/styles/tap-skit/prompts/2026-12-03.json`, "[]");
		put(root, `${GUIDES}/styles/dev-demo/refs/approved-a/script.md`, "private");
		put(root, `${GUIDES}/styles/dev-demo/refs/prompts/2026-12-09.json`, "[]");
	}
	return root;
}
const paths = (frame: string, styles: string[], root: string): string[] =>
	bundledReferenceFiles(
		{ id: frame },
		styles.map((id) => ({ id })),
		root,
	).map((file) => file.relativePath);

test("only registered guides are copied, mapped to the frame and style folders and sorted", () => {
	const root = program();
	expect(paths("canvas", ["explainer", "tap-skit"], root)).toEqual([
		"references/frame/claude-code-window.md",
		"references/frame/design.md",
		"references/frame/layout.md",
		"references/styles/tap-skit/README.md",
	]);
	const files = bundledReferenceFiles({ id: "canvas" }, [], root);
	expect(files.map((f) => f.sourcePath)).toEqual(
		[WINDOW, DESIGN, LAYOUT].map((p) => join(root, p)),
	);
	for (const file of files)
		expect(file.body).toBe(readFileSync(file.sourcePath, "utf8"));
	expect(paths("fullscreen-top-text", ["tap-skit"], root)).toEqual([
		"references/styles/tap-skit/README.md",
	]);
	// a frame whose guide folders hold only unregistered files, approved originals or prompt logs gets nothing
	expect(paths("letterbox", ["dev-demo"], root)).toEqual([]);
	expect(paths("fullscreen", ["explainer"], root)).toEqual([]);
});

test("a link anywhere on the path stops the copy, a link as the file only skips that file", () => {
	const real = program(false);
	// the folder at `parent/name` is a link to the real one, and everything else is missing
	const linked = (parent: string, name: string, target: string) => {
		const root = folder();
		mkdirSync(join(root, parent), { recursive: true });
		symlinkSync(join(real, target), join(root, parent, name));
		return root;
	};
	for (const [parent, name] of [
		["packages/core/templates", "guides"],
		[GUIDES, "frames"],
		[GUIDES, "styles"],
	] as const)
		expect(
			paths("canvas", ["tap-skit"], linked(parent, name, `${parent}/${name}`)),
		).toEqual([]);
	// a real guides folder whose frame folder and style folder are links
	const folders = folder();
	mkdirSync(join(folders, GUIDES, "frames"), { recursive: true });
	mkdirSync(join(folders, GUIDES, "styles"), { recursive: true });
	symlinkSync(
		join(real, GUIDES, "frames/canvas"),
		join(folders, GUIDES, "frames/canvas"),
	);
	symlinkSync(
		join(real, GUIDES, "styles/tap-skit"),
		join(folders, GUIDES, "styles/tap-skit"),
	);
	expect(paths("canvas", ["tap-skit"], folders)).toEqual([]);
	// the last component: one link is skipped and the other guides still arrive
	const root = program(false);
	rmSync(join(root, DESIGN));
	symlinkSync(join(real, DESIGN), join(root, DESIGN));
	expect(paths("canvas", ["tap-skit"], root)).toEqual([
		"references/frame/claude-code-window.md",
		"references/frame/layout.md",
		"references/styles/tap-skit/README.md",
	]);
	// the program folder itself may be reached through a link (a temporary folder on macOS is)
	const alias = folder();
	symlinkSync(real, join(alias, "program"));
	expect(paths("canvas", [], join(alias, "program"))).toHaveLength(3);
});

test("a registered guide that is missing from the program folder leaves only itself out", () => {
	const root = program(false);
	rmSync(join(root, WINDOW));
	rmSync(join(root, TAP_SKIT));
	expect(paths("canvas", ["tap-skit"], root)).toEqual([
		"references/frame/design.md",
		"references/frame/layout.md",
	]);
	// a public export without the guides, or a program folder that is not there at all
	const bare = folder();
	expect(paths("canvas", ["tap-skit"], bare)).toEqual([]);
	expect(paths("canvas", ["tap-skit"], join(bare, "absent"))).toEqual([]);
	// a file where a folder should be
	const file = folder();
	put(file, "packages", "x");
	expect(paths("canvas", ["tap-skit"], file)).toEqual([]);
	// a folder where a guide should be
	const dir = folder();
	mkdirSync(join(dir, WINDOW), { recursive: true });
	expect(paths("canvas", [], dir)).toEqual([]);
});

test("a guide the skill reader would refuse is skipped and the others still arrive", () => {
	const root = program(false);
	put(root, WINDOW, "a".repeat(256 * 1024 + 1));
	put(root, DESIGN, "a\0b");
	put(root, TAP_SKIT, Buffer.from([0xff, 0xfe, 0x41]));
	expect(paths("canvas", ["tap-skit"], root)).toEqual([
		"references/frame/layout.md",
	]);
	// the limit itself is served, and a byte order mark is kept as it is
	put(root, WINDOW, "a".repeat(256 * 1024));
	const bom = Buffer.concat([
		Buffer.from([0xef, 0xbb, 0xbf]),
		Buffer.from("bom"),
	]);
	put(root, DESIGN, bom);
	const files = bundledReferenceFiles({ id: "canvas" }, [], root);
	expect(files.map((f) => f.relativePath)).toEqual([
		"references/frame/claude-code-window.md",
		"references/frame/design.md",
		"references/frame/layout.md",
	]);
	expect(Buffer.from(files[1]?.body ?? "", "utf8")).toEqual(bom);
});

test("the checkout guides reach the frame that owns them, whatever else the checkout keeps", () => {
	const all = BUNDLED_TEMPLATES.frames.map((frame) => ({
		frame,
		files: bundledReferenceFiles(frame, stylesOf(frame.id)),
	}));
	const byFrame = Object.fromEntries(
		all.map(({ frame, files }) => [frame.id, files]),
	);
	expect(byFrame.canvas?.map((f) => f.relativePath)).toEqual([
		"references/frame/claude-code-window.md",
		"references/frame/design.md",
		"references/frame/layout.md",
	]);
	expect(byFrame["fullscreen-top-text"]?.map((f) => f.relativePath)).toEqual([
		"references/styles/tap-skit/README.md",
	]);
	for (const [id, files] of Object.entries(byFrame))
		if (id !== "canvas" && id !== "fullscreen-top-text")
			expect(files).toEqual([]);
	for (const { files } of all)
		for (const file of files)
			expect(file.body).toBe(readFileSync(file.sourcePath, "utf8"));
	// every registered guide of a frame or style folder reaches a skill: one with a mistyped folder would not
	const reached = new Set(
		all.flatMap(({ files }) => files.map((f) => f.sourcePath)),
	);
	const registered = PRODUCTION_GUIDE_PATHS.filter(
		(path) =>
			path.startsWith(`${GUIDES}/frames/`) ||
			path.startsWith(`${GUIDES}/styles/`),
	);
	expect(registered.length).toBeGreaterThan(0);
	for (const path of registered)
		expect(reached.has(join(PROGRAM_ROOT, path))).toBe(true);
});

test("a skill folder can hold every reference path: servable names, no collisions, sorted", () => {
	for (const frame of BUNDLED_TEMPLATES.frames) {
		const files = bundledReferenceFiles(frame, stylesOf(frame.id)).map(
			(f) => f.relativePath,
		);
		expect(files).toEqual([...files].sort());
		// no two names that one case-insensitive disk would write as one file
		expect(
			new Set(files.map((f) => f.normalize("NFKC").toLowerCase())).size,
		).toBe(files.length);
		for (const path of files) {
			expect(path).toMatch(/^references\/[\p{L}\p{N}._/-]+$/u);
			expect(path).toMatch(/\.(?:md|txt|csv|json|ya?ml|tsv|toml)$/i);
			const parts = path.split("/");
			expect(parts.length).toBeLessThanOrEqual(16);
			for (const part of parts) expect(part.startsWith(".")).toBe(false);
		}
	}
});
