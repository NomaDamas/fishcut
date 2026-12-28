import { afterEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
	existsSync,
	linkSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PROGRAM_ROOT } from "@fishcut/core/program-root";
import { parseSkill } from "@fishcut/core/skill-file";
import { BUNDLED_TEMPLATES, styleFrames } from "@fishcut/core/templates";
import { bundledReferenceFiles } from "../src/bundled-skill-content.ts";
import {
	bundledAssetMatcher,
	deletedBundledFrames,
	ensureBundledSkills,
	restoreBundledSkill,
	retiredBundledFrames,
} from "../src/bundled-skills.ts";

import { readSkillFile, readSkills } from "../src/skills.ts";

const temporary: string[] = [];
function dataDir() {
	const dir = mkdtempSync(join(tmpdir(), "fc-bundled-skills-"));
	temporary.push(dir);
	return dir;
}
afterEach(() => {
	for (const dir of temporary.splice(0))
		rmSync(dir, { recursive: true, force: true });
});

test("each bundled frame is a standalone skill with its own styles and presets", () => {
	const dir = dataDir();
	ensureBundledSkills(dir);
	const catalog = readSkills(dir);
	expect(catalog.diagnostics).toEqual([]);
	expect(catalog.skills).toHaveLength(BUNDLED_TEMPLATES.frames.length);
	expect(catalog.templates.frames).toEqual([]);
	expect(catalog.templates.styles).toEqual([]);
	expect(catalog.templates.textStyles).toEqual([]);
	expect(catalog.templates.bundled?.frames).toEqual(
		BUNDLED_TEMPLATES.frames.map((f) => f.id).sort(),
	);
	const matches = bundledAssetMatcher(dir);
	for (const frame of BUNDLED_TEMPLATES.frames) {
		const root = join(dir, "skills", frame.id);
		const read = (path: string) => readFileSync(join(root, path), "utf8");
		const readAsset = (path: string) => {
			const body = read(path);
			expect(matches(frame.id, path, body)).toBe(true);
			return JSON.parse(body);
		};
		expect(read("SKILL.md")).toStartWith(
			`---\nname: ${frame.id}\ndescription: `,
		);
		const styles = BUNDLED_TEMPLATES.styles.filter((style) =>
			styleFrames(style).includes(frame.id),
		);
		expect(readdirSync(root).sort()).toEqual(
			bundledReferenceFiles(frame, styles).length
				? ["SKILL.md", "assets", "references"]
				: ["SKILL.md", "assets"],
		);
		expect(readAsset(`assets/frames/${frame.id}.json`)).toEqual(frame);
		for (const style of BUNDLED_TEMPLATES.styles) {
			if (!styleFrames(style).includes(frame.id)) continue;
			const path = `assets/styles/${style.id}.json`;
			expect(read("SKILL.md")).toContain(path);
			expect(styleFrames(readAsset(path))).toEqual([frame.id]);
			expect(existsSync(join(root, `assets/posters/${style.id}.jpg`))).toBe(
				true,
			);
		}
		for (const preset of BUNDLED_TEMPLATES.textStyles) {
			if (preset.frame === frame.id)
				expect(readAsset(`assets/text-styles/${preset.id}.json`)).toEqual(
					preset,
				);
		}
	}
});

test("a second boot preserves edits, missing skills and the original install record", () => {
	const dir = dataDir();
	ensureBundledSkills(dir);
	const path = "assets/styles/dev-demo.json";
	const file = join(dir, "skills/letterbox", path);
	const original = readFileSync(file, "utf8");
	const edit = JSON.stringify({ ...JSON.parse(original), label: "Personal" });
	writeFileSync(file, edit);
	renameSync(join(dir, "skills/canvas"), join(dir, "archived"));
	ensureBundledSkills(dir);
	expect(readFileSync(file, "utf8")).toBe(edit);
	expect(existsSync(join(dir, "skills/canvas"))).toBe(false);
	const matches = bundledAssetMatcher(dir);
	expect(matches("letterbox", path, edit)).toBe(false);
	expect(matches("letterbox", path, original)).toBe(true);
	const catalog = readSkills(dir);
	expect(catalog.diagnostics).toEqual([]);
	expect(catalog.templates.styles.map((s) => s.label)).toEqual(["Personal"]);
	expect(bundledAssetMatcher(dataDir())("letterbox", path, original)).toBe(
		false,
	);
});

test("skip existing folders and never install through linked roots or skills", () => {
	const dir = dataDir();
	const outside = dataDir();
	const root = join(dir, "skills");
	mkdirSync(join(root, "letterbox"), { recursive: true });
	writeFileSync(join(root, "letterbox/SKILL.md"), "personal");
	symlinkSync(outside, join(root, "canvas"));
	ensureBundledSkills(dir);
	expect(readdirSync(join(root, "letterbox"))).toEqual(["SKILL.md"]);
	expect(readFileSync(join(root, "letterbox/SKILL.md"), "utf8")).toBe(
		"personal",
	);
	const other = dataDir();
	symlinkSync(outside, join(other, "skills"));
	ensureBundledSkills(other);
	expect(readdirSync(outside)).toEqual([]);
});

const sha = (body: string | Buffer) =>
	createHash("sha256").update(body).digest("hex");
const RECEIPT = ".bundled-skills.json";
const readRecord = (dir: string): Record<string, string | string[]> =>
	JSON.parse(readFileSync(join(dir, RECEIPT), "utf8"));
const writeRecord = (dir: string, record: unknown) =>
	writeFileSync(join(dir, RECEIPT), JSON.stringify(record));
const STYLE = "assets/styles/dev-demo.json";
const CANVAS_STYLE = "assets/styles/explainer.json";
const bundledFile = (dir: string, path: string, frame = "letterbox") =>
	readFileSync(join(dir, "skills", frame, path), "utf8");

/** What an older app would have left: the file holds `body`, and the record says the app wrote it. */
function olderApp(dir: string, frame: string, path: string, body: string) {
	writeFileSync(join(dir, "skills", frame, path), body);
	const record = readRecord(dir);
	record[`${frame}/${path}`] = sha(body);
	writeRecord(dir, record);
}

test("a start after an app update replaces untouched files and keeps touched ones", () => {
	const dir = dataDir();
	ensureBundledSkills(dir);
	const current = bundledFile(dir, STYLE);
	const poster = readFileSync(
		join(dir, "skills/letterbox/assets/posters/dev-demo.jpg"),
	);
	olderApp(dir, "letterbox", STYLE, `${current.trimEnd()} \n`);
	olderApp(
		dir,
		"letterbox",
		"SKILL.md",
		"---\nname: letterbox\ndescription: old\n---\n",
	);
	writeFileSync(
		join(dir, "skills/letterbox/assets/posters/dev-demo.jpg"),
		"old poster",
	);
	const record = readRecord(dir);
	record["letterbox/assets/posters/dev-demo.jpg"] = sha("old poster");
	writeRecord(dir, record);
	// a person's own edit in another frame
	const mine = JSON.stringify({
		...JSON.parse(bundledFile(dir, CANVAS_STYLE, "canvas")),
		label: "Mine",
	});
	writeFileSync(join(dir, "skills/canvas", CANVAS_STYLE), mine);
	const canvasStyle = bundledFile(dir, CANVAS_STYLE, "canvas");
	ensureBundledSkills(dir);
	expect(bundledFile(dir, STYLE)).toBe(current);
	expect(bundledFile(dir, "SKILL.md")).toContain("# ");
	expect(
		readFileSync(join(dir, "skills/letterbox/assets/posters/dev-demo.jpg")),
	).toEqual(poster);
	expect(canvasStyle).toBe(mine);
	const after = readRecord(dir);
	expect(after[`letterbox/${STYLE}`]).toBe(sha(current));
	expect(after["letterbox/SKILL.md"]).toBe(sha(bundledFile(dir, "SKILL.md")));
	// the engine and the agent now read the same bytes: nothing is left as an override
	const catalog = readSkills(dir);
	expect(catalog.diagnostics).toEqual([]);
	expect(catalog.templates.styles.map((s) => s.label)).toEqual(["Mine"]);
	expect(
		readdirSync(join(dir, "skills/letterbox/assets/styles")).filter((f) =>
			f.endsWith(".tmp"),
		),
	).toEqual([]);
});

test("a deleted file stays deleted and a new style is added to a frame the person kept", () => {
	const dir = dataDir();
	ensureBundledSkills(dir);
	rmSync(join(dir, "skills/letterbox", STYLE));
	// pretend the app had no fact-narration style yet: drop its file and its record
	const newPath = "assets/styles/fact-narration.json";
	rmSync(join(dir, "skills/letterbox", newPath));
	const record = readRecord(dir);
	delete record[`letterbox/${newPath}`];
	writeRecord(dir, record);
	ensureBundledSkills(dir);
	expect(existsSync(join(dir, "skills/letterbox", STYLE))).toBe(false);
	expect(existsSync(join(dir, "skills/letterbox", newPath))).toBe(true);
	expect(readRecord(dir)[`letterbox/${newPath}`]).toBeString();
});

test("a frame the app adds is seeded, and a skill the person deleted is not", () => {
	const dir = dataDir();
	ensureBundledSkills(dir);
	// an older app that shipped no `canvas` yet
	const record = readRecord(dir);
	for (const key of Object.keys(record))
		if (key.startsWith("canvas/")) delete record[key];
	record[".frames"] = (record[".frames"] as string[]).filter(
		(id) => id !== "canvas",
	);
	writeRecord(dir, record);
	rmSync(join(dir, "skills/canvas"), { recursive: true });
	rmSync(join(dir, "skills/letterbox"), { recursive: true });
	ensureBundledSkills(dir);
	expect(existsSync(join(dir, "skills/canvas/SKILL.md"))).toBe(true);
	expect(readRecord(dir)["canvas/SKILL.md"]).toBeString();
	expect(existsSync(join(dir, "skills/letterbox"))).toBe(false);
});

test("a SKILL.md the record has no hash for is never claimed or overwritten (#2681)", () => {
	const dir = dataDir();
	ensureBundledSkills(dir);
	const record = readRecord(dir);
	delete record["letterbox/SKILL.md"];
	writeRecord(dir, record);
	writeFileSync(join(dir, "skills/letterbox/SKILL.md"), "older text");
	for (let start = 0; start < 2; start++) {
		ensureBundledSkills(dir);
		expect(bundledFile(dir, "SKILL.md")).toBe("older text");
		expect(readRecord(dir)["letterbox/SKILL.md"]).toBeUndefined();
	}
});

test("an untouched copy of a frame the app no longer ships is kept and reported", () => {
	const dir = dataDir();
	ensureBundledSkills(dir);
	const retired = join(dir, "skills/canvas");
	renameSync(retired, join(dir, "skills/old-frame"));
	const record = readRecord(dir);
	for (const key of Object.keys(record))
		if (key.startsWith("canvas/"))
			record[`old-frame/${key.slice("canvas/".length)}`] = record[
				key
			] as string;
	for (const key of Object.keys(record))
		if (key.startsWith("canvas/")) delete record[key];
	record[".frames"] = [
		...(record[".frames"] as string[]).filter((id) => id !== "canvas"),
		"old-frame",
	];
	writeRecord(dir, record);
	ensureBundledSkills(dir);
	expect(retiredBundledFrames(dir)).toEqual(["old-frame"]);
	expect(existsSync(join(dir, "skills/old-frame/SKILL.md"))).toBe(true);
	writeFileSync(join(dir, "skills/old-frame/SKILL.md"), "mine");
	expect(retiredBundledFrames(dir)).toEqual([]);
});

test("links, a damaged record and a moved skills folder stop the refresh", () => {
	const dir = dataDir();
	const outside = dataDir();
	ensureBundledSkills(dir);
	// a file turned into a link is not followed or replaced
	const style = join(dir, "skills/letterbox", STYLE);
	const target = join(outside, "secret.json");
	writeFileSync(target, "outside");
	olderApp(dir, "letterbox", STYLE, "old");
	rmSync(style);
	symlinkSync(target, style);
	// a folder turned into a link is not written through either
	rmSync(join(dir, "skills/fullscreen/assets/styles"), { recursive: true });
	symlinkSync(outside, join(dir, "skills/fullscreen/assets/styles"));
	const record = readRecord(dir);
	for (const key of Object.keys(record))
		if (key.startsWith("fullscreen/assets/styles/")) delete record[key];
	writeRecord(dir, record);
	ensureBundledSkills(dir);
	expect(readFileSync(target, "utf8")).toBe("outside");
	expect(readdirSync(outside)).toEqual(["secret.json"]);

	// a damaged record proves nothing: nothing is seeded and nothing is replaced
	const damaged = dataDir();
	ensureBundledSkills(damaged);
	rmSync(join(damaged, "skills/canvas"), { recursive: true });
	writeFileSync(join(damaged, RECEIPT), "{");
	ensureBundledSkills(damaged);
	expect(existsSync(join(damaged, "skills/canvas"))).toBe(false);
	expect(readFileSync(join(damaged, RECEIPT), "utf8")).toBe("{");

	// a record whose skills folder was moved away is a lasting choice
	const moved = dataDir();
	ensureBundledSkills(moved);
	renameSync(join(moved, "skills"), join(moved, "archived"));
	ensureBundledSkills(moved);
	expect(existsSync(join(moved, "skills"))).toBe(false);
});

test("a folder that existed before the frame was offered is never synced or filled in", () => {
	const dir = dataDir();
	const mine = join(dir, "skills/letterbox");
	mkdirSync(join(mine, "assets/frames"), { recursive: true });
	writeFileSync(join(mine, "SKILL.md"), "personal");
	// byte-identical to the bundled file, which must not make the folder look seeded
	const bundled = dataDir();
	ensureBundledSkills(bundled);
	const frame = "assets/frames/letterbox.json";
	writeFileSync(join(mine, frame), bundledFile(bundled, frame));
	const listing = () => readdirSync(mine, { recursive: true }).sort();
	const before = listing();
	for (let start = 0; start < 3; start++) ensureBundledSkills(dir);
	expect(listing()).toEqual(before);
	expect(readFileSync(join(mine, "SKILL.md"), "utf8")).toBe("personal");
	expect(
		Object.keys(readRecord(dir)).filter((k) => k.startsWith("letterbox/")),
	).toEqual([]);
	expect(existsSync(join(dir, "skills/canvas/SKILL.md"))).toBe(true);
});

// ---- guidance in the skill: SKILL.md text and references/ (#2242), shipped through the same reconcile ----

function filesUnder(root: string, prefix = ""): string[] {
	return readdirSync(join(root, prefix), { withFileTypes: true }).flatMap(
		(entry) =>
			entry.isDirectory()
				? filesUnder(root, `${prefix}${entry.name}/`)
				: [`${prefix}${entry.name}`],
	);
}
const guide = (path: string) =>
	readFileSync(
		join(PROGRAM_ROOT, "packages/core/templates/guides", path),
		"utf8",
	);

test("guide files are seeded as tracked references and every SKILL.md link is a file the agent can read", () => {
	const dir = dataDir();
	ensureBundledSkills(dir);
	const record = readRecord(dir);
	for (const frame of BUNDLED_TEMPLATES.frames) {
		const root = join(dir, "skills", frame.id);
		const text = readFileSync(join(root, "SKILL.md"), "utf8");
		expect(parseSkill(frame.id, text).name).toBe(frame.id);
		const links = [...text.matchAll(/\]\(([^)\s]+)\)/g)].map((m) => m[1] ?? "");
		expect(links).toContain(`assets/frames/${frame.id}.json`);
		for (const link of links) {
			expect(existsSync(join(root, link))).toBe(true);
			expect(readSkillFile(dir, frame.id, link)).toBe(
				readFileSync(join(root, link), "utf8"),
			);
		}
		const references = filesUnder(root).filter((f) =>
			f.startsWith("references/"),
		);
		expect(references.sort()).toEqual(
			links.filter((l) => l.startsWith("references/")).sort(),
		);
		expect(text.includes("## References")).toBe(references.length > 0);
		expect(existsSync(join(root, "references"))).toBe(references.length > 0);
		// the install record vouches for every file the app wrote, SKILL.md and references included
		for (const path of filesUnder(root))
			expect(record[`${frame.id}/${path}`]).toBe(
				sha(readFileSync(join(root, path))),
			);
		// never the personal prompt logs or the approved originals, in a checkout that has them
		for (const path of filesUnder(root)) {
			expect(path).not.toContain("prompts");
			expect(path).not.toContain("/refs/");
		}
	}
	const root = (id: string) => join(dir, "skills", id);
	for (const name of ["claude-code-window", "design", "layout"])
		expect(
			readFileSync(join(root("canvas"), `references/frame/${name}.md`), "utf8"),
		).toBe(guide(`frames/canvas/${name}.md`));
	expect(
		readFileSync(
			join(root("fullscreen-top-text"), "references/styles/tap-skit/README.md"),
			"utf8",
		),
	).toBe(guide("styles/tap-skit/README.md"));
	// a frame without guides keeps the seed it had: SKILL.md and assets only
	expect(readdirSync(root("list-card")).sort()).toEqual(["SKILL.md", "assets"]);
	// references are not template data: the catalog scan does not read them
	const before = readSkills(dir);
	expect(before.diagnostics).toEqual([]);
	writeFileSync(join(root("canvas"), "references/frame/layout.md"), "mine");
	expect(readSkills(dir)).toBe(before);
});

/** What an app before #2242 left behind: a shorter SKILL.md, which the install record hashes, and no references/. */
function asBeforeGuidance(dir: string) {
	const record = readRecord(dir);
	for (const frame of BUNDLED_TEMPLATES.frames) {
		const root = join(dir, "skills", frame.id);
		rmSync(join(root, "references"), { recursive: true, force: true });
		const old = `# ${frame.label}\n`;
		writeFileSync(join(root, "SKILL.md"), old);
		for (const key of Object.keys(record))
			if (key.startsWith(`${frame.id}/references/`)) delete record[key];
		record[`${frame.id}/SKILL.md`] = sha(old);
	}
	writeRecord(dir, record);
}

test("a data folder seeded before the guidance gets the new SKILL.md and references when untouched", () => {
	const dir = dataDir();
	ensureBundledSkills(dir);
	const current = new Map(
		BUNDLED_TEMPLATES.frames.map((f) => [
			f.id,
			bundledFile(dir, "SKILL.md", f.id),
		]),
	);
	asBeforeGuidance(dir);
	expect(bundledFile(dir, "SKILL.md")).not.toContain("## Build steps");
	ensureBundledSkills(dir);
	for (const frame of BUNDLED_TEMPLATES.frames) {
		const expected = current.get(frame.id) ?? "";
		expect(expected).toContain("## Build steps");
		expect(bundledFile(dir, "SKILL.md", frame.id)).toBe(expected);
		expect(readRecord(dir)[`${frame.id}/SKILL.md`]).toBe(sha(expected));
	}
	expect(bundledFile(dir, "SKILL.md")).toContain("## Build steps");
	for (const name of ["claude-code-window", "design", "layout"]) {
		const path = `references/frame/${name}.md`;
		expect(bundledFile(dir, path, "canvas")).toBe(
			guide(`frames/canvas/${name}.md`),
		);
		expect(readRecord(dir)[`canvas/${path}`]).toBe(
			sha(guide(`frames/canvas/${name}.md`)),
		);
	}
	expect(existsSync(join(dir, "skills/letterbox/references"))).toBe(false);
	expect(readSkills(dir).diagnostics).toEqual([]);
});

test("a SKILL.md the person edited is not replaced", () => {
	{
		const dir = dataDir();
		ensureBundledSkills(dir);
		asBeforeGuidance(dir);
		const mine = `${bundledFile(dir, "SKILL.md")}\nMy notes.\n`;
		writeFileSync(join(dir, "skills/letterbox/SKILL.md"), mine);
		const hash = readRecord(dir)["letterbox/SKILL.md"];
		ensureBundledSkills(dir);
		ensureBundledSkills(dir);
		expect(bundledFile(dir, "SKILL.md")).toBe(mine);
		expect(readRecord(dir)["letterbox/SKILL.md"]).toBe(hash);
		// the other frames were untouched and move on
		expect(bundledFile(dir, "SKILL.md", "canvas")).toContain("## Build steps");
	}
	// In a frame that has guides the references still arrive beside the edited SKILL.md (a new file in a frame the
	// person kept is added, as a new style is), and that SKILL.md is not rewritten to link them.
	{
		const dir = dataDir();
		ensureBundledSkills(dir);
		asBeforeGuidance(dir);
		const mine = `${bundledFile(dir, "SKILL.md", "canvas")}\nMy notes.\n`;
		writeFileSync(join(dir, "skills/canvas/SKILL.md"), mine);
		const hash = readRecord(dir)["canvas/SKILL.md"];
		ensureBundledSkills(dir);
		expect(bundledFile(dir, "SKILL.md", "canvas")).toBe(mine);
		expect(readRecord(dir)["canvas/SKILL.md"]).toBe(hash);
		expect(mine).not.toContain("references/");
		expect(bundledFile(dir, "references/frame/layout.md", "canvas")).toBe(
			guide("frames/canvas/layout.md"),
		);
	}
	// a SKILL.md edited after the current text was written is kept, and so is an edited reference
	const dir = dataDir();
	ensureBundledSkills(dir);
	const skill = join(dir, "skills/canvas/SKILL.md");
	const reference = join(dir, "skills/canvas/references/frame/layout.md");
	const before = readRecord(dir);
	writeFileSync(skill, "mine");
	writeFileSync(reference, "also mine");
	ensureBundledSkills(dir);
	expect(readFileSync(skill, "utf8")).toBe("mine");
	expect(readFileSync(reference, "utf8")).toBe("also mine");
	expect(readRecord(dir)).toEqual(before);
});

test("a deleted skill, reference folder or reference file does not come back", () => {
	const dir = dataDir();
	ensureBundledSkills(dir);
	asBeforeGuidance(dir);
	const record = readRecord(dir);
	rmSync(join(dir, "skills/canvas"), { recursive: true });
	ensureBundledSkills(dir);
	expect(existsSync(join(dir, "skills/canvas"))).toBe(false);
	for (const key of Object.keys(record))
		if (key.startsWith("canvas/"))
			expect(readRecord(dir)[key]).toBe(record[key]);
	// the new references arrive in the folders the person kept, and a later delete is final
	const kept = join(dir, "skills/fullscreen-top-text/references");
	expect(existsSync(kept)).toBe(true);
	rmSync(kept, { recursive: true });
	ensureBundledSkills(dir);
	expect(existsSync(kept)).toBe(false);
	const other = dataDir();
	ensureBundledSkills(other);
	const folder = join(other, "skills/canvas/references/frame");
	rmSync(join(folder, "design.md"));
	ensureBundledSkills(other);
	expect(existsSync(join(folder, "design.md"))).toBe(false);
	expect(existsSync(join(folder, "layout.md"))).toBe(true);
});

function snapshot(dir: string) {
	const state: Record<string, string> = {};
	for (const path of readdirSync(dir, { recursive: true }) as string[]) {
		const stat = statSync(join(dir, path), { bigint: true });
		state[path] =
			`${stat.isDirectory() ? "d" : "f"}:${stat.ino}:${stat.mtimeNs}:${stat.size}`;
	}
	return state;
}

test("a start that has nothing to change writes nothing, for a new and for an updated folder", () => {
	for (const updated of [false, true]) {
		const dir = dataDir();
		ensureBundledSkills(dir);
		if (updated) {
			asBeforeGuidance(dir);
			ensureBundledSkills(dir);
		}
		const record = readFileSync(join(dir, RECEIPT), "utf8");
		const before = snapshot(dir);
		ensureBundledSkills(dir);
		ensureBundledSkills(dir);
		expect(readFileSync(join(dir, RECEIPT), "utf8")).toBe(record);
		expect(snapshot(dir)).toEqual(before);
	}
});

test("an app update replaces an untouched reference and leaves a reference it stopped shipping", () => {
	const dir = dataDir();
	ensureBundledSkills(dir);
	const path = "references/frame/layout.md";
	const current = bundledFile(dir, path, "canvas");
	// an older app shipped other bytes for this guide, and one guide the app no longer ships
	olderApp(dir, "canvas", path, "older guide");
	olderApp(dir, "canvas", "references/frame/retired.md", "no longer shipped");
	ensureBundledSkills(dir);
	expect(bundledFile(dir, path, "canvas")).toBe(current);
	expect(readRecord(dir)[`canvas/${path}`]).toBe(sha(current));
	// the rule of #2237 for a shipped file that disappears: nothing is deleted and the record keeps its hash
	const retired = "references/frame/retired.md";
	expect(bundledFile(dir, retired, "canvas")).toBe("no longer shipped");
	expect(readRecord(dir)[`canvas/${retired}`]).toBe(sha("no longer shipped"));
	expect(bundledFile(dir, "SKILL.md", "canvas")).not.toContain("retired.md");
});

test("a linked or malformed record never claims files, reseeds frames or rewrites itself", () => {
	const data = dataDir();
	mkdirSync(join(data, "skills"));
	const file = join(data, RECEIPT);
	for (const record of [
		{},
		{ ".frames": ["../canvas"] },
		{ "letterbox/../SKILL.md": sha("old") },
		{ "letterbox/assets//old.json": sha("old") },
		{ "letterbox/assets\\old.json": sha("old") },
		{ "letterbox/SKILL.md": "broken" },
	]) {
		writeRecord(data, record);
		ensureBundledSkills(data);
		expect(readFileSync(file, "utf8")).toBe(JSON.stringify(record));
		expect(readdirSync(join(data, "skills"))).toEqual([]);
	}
	writeRecord(data, { "letterbox/SKILL.md": sha("old") });
	linkSync(file, join(data, "copy"));
	ensureBundledSkills(data);
	expect(statSync(file).nlink).toBe(2);
	expect(readdirSync(join(data, "skills"))).toEqual([]);
	expect(bundledAssetMatcher(data)("letterbox", "SKILL.md", "old")).toBe(false);
});

test("a deleted default skill is listed and restore installs the current copy without touching the others", () => {
	const dir = dataDir();
	ensureBundledSkills(dir);
	expect(deletedBundledFrames(dir)).toEqual([]);
	const edited = join(dir, "skills/canvas/SKILL.md");
	writeFileSync(edited, "mine\n");
	rmSync(join(dir, "skills/letterbox"), { recursive: true });
	ensureBundledSkills(dir);
	expect(deletedBundledFrames(dir)).toEqual(["letterbox"]);
	expect(existsSync(join(dir, "skills/letterbox"))).toBe(false);

	restoreBundledSkill(dir, "letterbox");
	expect(deletedBundledFrames(dir)).toEqual([]);
	const files = bundledFile(dir, "SKILL.md");
	expect(files).toBeString();
	const record = readRecord(dir);
	expect(record["letterbox/SKILL.md"]).toBe(sha(files));
	expect(record[".frames"]).toContain("letterbox");
	expect(readSkills(join(dir, "skills")).diagnostics).toEqual([]);
	// another skill the person edited is left alone, and the next start changes nothing
	expect(readFileSync(edited, "utf8")).toBe("mine\n");
	const before = snapshot(dir);
	ensureBundledSkills(dir);
	expect(snapshot(dir)).toEqual(before);
});

test("restore replaces the old record entries, so a skill deleted again can be restored again", () => {
	const dir = dataDir();
	ensureBundledSkills(dir);
	const record = readRecord(dir);
	record["letterbox/assets/frames/letterbox.json"] = "0".repeat(64);
	record["letterbox/assets/stale.json"] = "1".repeat(64);
	writeRecord(dir, record);
	rmSync(join(dir, "skills/letterbox"), { recursive: true });
	restoreBundledSkill(dir, "letterbox");
	const after = readRecord(dir);
	expect(after["letterbox/assets/stale.json"]).toBeUndefined();
	expect(after["letterbox/assets/frames/letterbox.json"]).toBe(
		sha(
			readFileSync(join(dir, "skills/letterbox/assets/frames/letterbox.json")),
		),
	);
	rmSync(join(dir, "skills/letterbox"), { recursive: true });
	restoreBundledSkill(dir, "letterbox");
	expect(existsSync(join(dir, "skills/letterbox/SKILL.md"))).toBe(true);
});

test("restore refuses a folder that exists, a name that is not a default skill, and a record it cannot trust", () => {
	const dir = dataDir();
	ensureBundledSkills(dir);
	expect(() => restoreBundledSkill(dir, "letterbox")).toThrow("already exists");
	expect(() => restoreBundledSkill(dir, "notes")).toThrow(
		"not a default skill",
	);
	expect(() => restoreBundledSkill(dir, "../x")).toThrow("not a default skill");
	// a link or a plain file with the name is not replaced
	rmSync(join(dir, "skills/canvas"), { recursive: true });
	writeFileSync(join(dir, "skills/canvas"), "file");
	expect(() => restoreBundledSkill(dir, "canvas")).toThrow("already exists");
	expect(readFileSync(join(dir, "skills/canvas"), "utf8")).toBe("file");
	rmSync(join(dir, "skills/canvas"));
	symlinkSync(dir, join(dir, "skills/canvas"));
	expect(() => restoreBundledSkill(dir, "canvas")).toThrow("already exists");
	rmSync(join(dir, "skills/canvas"));
	// a frame the record never saw is not a deleted skill
	const record = readRecord(dir);
	for (const key of Object.keys(record))
		if (key.startsWith("canvas/")) delete record[key];
	record[".frames"] = (record[".frames"] as string[]).filter(
		(id) => id !== "canvas",
	);
	writeRecord(dir, record);
	expect(() => restoreBundledSkill(dir, "canvas")).toThrow("never installed");
	expect(deletedBundledFrames(dir)).toEqual([]);
	// a damaged or missing record proves nothing
	writeFileSync(join(dir, RECEIPT), "{");
	expect(() => restoreBundledSkill(dir, "canvas")).toThrow("damaged");
	expect(deletedBundledFrames(dir)).toEqual([]);
	rmSync(join(dir, RECEIPT));
	expect(() => restoreBundledSkill(dir, "canvas")).toThrow("damaged");
});
