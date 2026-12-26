import { afterEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
	cpSync,
	existsSync,
	linkSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { BUNDLED_TEMPLATES } from "@fishcut/core/templates";
import { installSkill } from "../src/skill-install.ts";
import { changeSkill } from "../src/skill-management.ts";
import { readApprovedRenderer } from "../src/skill-renderer/approval.ts";
import { readSkills } from "../src/skills.ts";

const temporary: string[] = [];
const folder = () => {
	const dir = mkdtempSync(join(tmpdir(), "fc-skill-install-"));
	temporary.push(dir);
	return dir;
};
afterEach(() => {
	for (const dir of temporary.splice(0))
		rmSync(dir, { recursive: true, force: true });
});

function put(root: string, path: string, body: string) {
	const file = join(root, path);
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, body);
}
const skillMd = (name: string) =>
	`---\nname: ${name}\ndescription: Test ${name}\n---\nSteps.\n`;
/** A source folder named `name`, like a skill a person downloaded. */
function source(name: string, files: Record<string, string> = {}) {
	const dir = join(folder(), name);
	put(dir, "SKILL.md", skillMd(name));
	for (const [path, body] of Object.entries(files)) put(dir, path, body);
	return dir;
}
function frameSkill(name: string) {
	const frame = BUNDLED_TEMPLATES.frames.find((f) => f.id === "letterbox");
	const style = BUNDLED_TEMPLATES.styles.find((s) => s.id === "dev-demo");
	if (!frame || !style) throw new Error("Missing bundled template");
	return source(name, {
		[`assets/frames/${name}.json`]: JSON.stringify({ ...frame, id: name }),
		"assets/styles/dev-demo.json": JSON.stringify({ ...style, frame: name }),
	});
}
const nothingLeft = (data: string) =>
	expect(
		readdirSync(data).filter((f) => f.startsWith(".skill-install")),
	).toEqual([]);

test("installs a plain skill with its other files and lists it", () => {
	const data = folder();
	const from = source("notes", {
		"references/guide.md": "guide",
		"scripts/run.sh": "#!/bin/sh\n",
	});
	const done = installSkill(data, from);
	expect(done).toMatchObject({
		name: "notes",
		description: "Test notes",
		files: 3,
	});
	expect(
		readFileSync(join(data, "skills/notes/references/guide.md"), "utf8"),
	).toBe("guide");
	expect(readSkills(data).skills).toEqual([
		{ name: "notes", description: "Test notes" },
	]);
	nothingLeft(data);
});

test("installs a frame skill whose template data passes the same checks as discovery", () => {
	const data = folder();
	installSkill(data, frameSkill("my-layout"));
	const catalog = readSkills(data);
	expect(catalog.diagnostics).toEqual([]);
	expect(catalog.templates.frames.map((f) => f.id)).toEqual(["my-layout"]);
	expect(catalog.templates.styles.map((s) => s.frame)).toEqual(["my-layout"]);
});

const script = "scripts/renderer.js";
// A throw at module load proves that neither installation nor approval runs skill code.
const js = 'throw new Error("must not run on install");';
const sha256 = createHash("sha256").update(js).digest("hex");
function rendererSkill() {
	const from = frameSkill("my-renderer");
	put(from, script, js);
	return from;
}

test("a disabled renderer cannot run, and recovery does not imply approval", () => {
	const data = folder();
	const from = rendererSkill();
	const name = "my-renderer";
	installSkill(data, from, true, true);
	changeSkill(data, name, "disable");
	expect(() => readApprovedRenderer(data, name)).toThrow("disabled");
	changeSkill(data, name, "enable");
	expect(readApprovedRenderer(data, name).sha256).toBe(sha256);
	const archived = changeSkill(data, name, "remove");
	if (!archived.archived_path) throw new Error("Missing archive");
	renameSync(archived.archived_path, join(data, "skills", name));
	expect(() => readApprovedRenderer(data, name)).toThrow("not approved");
	changeSkill(data, name, "remove");
	installSkill(data, from);
	expect(() => readApprovedRenderer(data, name)).toThrow("not approved");
});

test("only an explicit opt-in binds this installation to the exact renderer bytes", () => {
	const data = folder();
	const from = rendererSkill();
	const read = () => readApprovedRenderer(data, "my-renderer");
	const installed = join(data, "skills/my-renderer");
	put(from, ".skill-renderers/my-renderer.json", JSON.stringify({ sha256 }));
	expect(installSkill(data, from).renderer_sha256).toBeUndefined();
	expect(read).toThrow("--allow-renderer");
	rmSync(installed, { recursive: true });
	expect(installSkill(data, from, true, true).renderer_sha256).toBe(sha256);
	expect(read()).toEqual({ source: js, sha256 });
	put(installed, script, `${js}\n`);
	expect(read).toThrow("changed");
	put(installed, script, js);
	const previous = join(data, "previous");
	renameSync(installed, previous);
	cpSync(previous, installed, { recursive: true });
	expect(read).toThrow();
	rmSync(installed, { recursive: true });
	installSkill(data, from);
	expect(read).toThrow("--allow-renderer");
	nothingLeft(data);
});

test("renderer opt-in requires a valid template and bounded, nonempty UTF-8 script", () => {
	const data = folder();
	const from = frameSkill("my-renderer");
	const install = () => installSkill(data, from, true, true);
	expect(() =>
		installSkill(data, source("notes", { [script]: js }), true, true),
	).toThrow("a frame and script style");
	expect(install).toThrow("renderer.js");
	put(from, script, " ");
	expect(install).toThrow("renderer.js");
	writeFileSync(join(from, script), Buffer.from([255]));
	expect(install).toThrow("renderer.js");
	expect(existsSync(join(data, "skills/my-renderer"))).toBe(false);
	nothingLeft(data);
	put(from, script, "// renderer\n".repeat(30_000));
	const large = install();
	expect(readApprovedRenderer(data, large.name).source.length).toBeGreaterThan(
		256 * 1024,
	);
});

test("renderer approval does not follow substituted files, scripts folders or receipt folders", () => {
	const data = folder();
	const from = rendererSkill();
	installSkill(data, from, true, true);
	const renderer = join(data, "skills/my-renderer", script);
	const read = () => readApprovedRenderer(data, "my-renderer");
	expect(() => readApprovedRenderer(data, "../my-renderer")).toThrow();
	rmSync(renderer);
	symlinkSync(join(from, script), renderer);
	expect(read).toThrow();
	rmSync(renderer);
	linkSync(join(from, script), renderer);
	expect(read).toThrow();
	rmSync(renderer);
	put(data, "skills/my-renderer/scripts/renderer.js", js);
	const dir = dirname(renderer);
	renameSync(dir, `${dir}-orig`);
	symlinkSync(`${dir}-orig`, dir);
	expect(read).toThrow();
	rmSync(dir);
	renameSync(`${dir}-orig`, dir);
	expect(read().sha256).toBe(sha256);
	const receipts = join(data, ".skill-renderers");
	renameSync(receipts, `${receipts}-orig`);
	symlinkSync(`${receipts}-orig`, receipts);
	expect(read).toThrow();
});

test("skips the .git folder of a clone and names the skill after SKILL.md when asked", () => {
	const data = folder();
	const from = source("whatever-clone-name");
	writeFileSync(join(from, "SKILL.md"), skillMd("from-skill-md"));
	put(from, ".git/HEAD", "ref: refs/heads/main");
	expect(() => installSkill(data, from)).toThrow("equal to the folder name");
	installSkill(data, from, false);
	expect(existsSync(join(data, "skills/from-skill-md/SKILL.md"))).toBe(true);
	expect(existsSync(join(data, "skills/from-skill-md/.git"))).toBe(false);
});

test("never replaces or merges into an installed skill", () => {
	const data = folder();
	const from = source("notes");
	installSkill(data, from);
	put(join(data, "skills/notes"), "mine.md", "mine");
	expect(() => installSkill(data, from)).toThrow("already installed");
	expect(readdirSync(join(data, "skills/notes")).sort()).toEqual([
		"SKILL.md",
		"mine.md",
	]);
	// the same name in another Unicode form is the same skill
	const loose = join(data, "skills/한글");
	mkdirSync(loose);
	expect(() => installSkill(data, source("한글".normalize("NFD")))).toThrow(
		"already installed",
	);
	nothingLeft(data);
});

test("refuses links, hard links, special files and oversize files and leaves nothing behind", () => {
	const data = folder();
	const outside = join(folder(), "outside.md");
	writeFileSync(outside, "outside");
	const linked = source("with-link");
	symlinkSync(outside, join(linked, "link.md"));
	expect(() => installSkill(data, linked)).toThrow("no links");
	const hard = source("with-hard-link");
	linkSync(outside, join(hard, "hard.md"));
	expect(() => installSkill(data, hard)).toThrow("no links");
	const big = source("with-big-file");
	writeFileSync(join(big, "big.bin"), Buffer.alloc(8 * 1024 * 1024 + 1));
	expect(() => installSkill(data, big)).toThrow("MiB");
	const asLink = join(folder(), "as-link");
	symlinkSync(source("target-skill"), asLink);
	expect(() => installSkill(data, asLink)).toThrow("not a folder");
	expect(existsSync(join(data, "skills"))).toBe(false);
	nothingLeft(data);
});

test("refuses what discovery would reject", () => {
	const data = folder();
	const cases: [string, () => string, string][] = [
		[
			"a missing SKILL.md",
			() => {
				const dir = join(folder(), "empty");
				mkdirSync(dir);
				return dir;
			},
			"no readable SKILL.md",
		],
		[
			"a name that differs from the folder",
			() => {
				const dir = source("renamed");
				writeFileSync(join(dir, "SKILL.md"), skillMd("other"));
				return dir;
			},
			"equal to the folder name",
		],
		[
			"a frame whose id is not the skill name",
			() => {
				const dir = frameSkill("my-layout");
				const file = join(dir, "assets/frames/my-layout.json");
				writeFileSync(
					file,
					readFileSync(file, "utf8").replace('"my-layout"', '"other"'),
				);
				return dir;
			},
			"Invalid Fishcut frame",
		],
		[
			"an asset that is not JSON",
			() => {
				const dir = frameSkill("my-layout");
				writeFileSync(join(dir, "assets/styles/dev-demo.json"), "not json");
				return dir;
			},
			"Invalid Fishcut frame",
		],
		["a default skill name", () => source("letterbox"), "default skill name"],
	];
	for (const [, make, message] of cases)
		expect(() => installSkill(data, make())).toThrow(message);
	expect(() => installSkill(data, "relative/path")).toThrow("absolute");
	expect(existsSync(join(data, "skills"))).toBe(false);
	nothingLeft(data);
});

test("installer counts the same non-hidden entries as discovery", () => {
	const data = folder();
	for (let i = 0; i < 127; i++) {
		const name = `local-${i}`;
		put(data, `skills/${name}/SKILL.md`, skillMd(name));
	}
	put(data, "skills/.DS_Store", "ignored");
	put(data, "skills/.hidden/SKILL.md", "ignored");
	installSkill(data, source("last"));
	expect(readSkills(data).skills).toHaveLength(128);
	expect(() => installSkill(data, source("extra"))).toThrow("128");
});

test("a raw symbol cannot alias a skill name through Unicode normalization", () => {
	const data = folder();
	const clone = source("clone");
	put(clone, "SKILL.md", skillMd("ⓝotes"));
	expect(() => installSkill(data, clone, false)).toThrow();
	const local = source("ⓝotes");
	put(local, "SKILL.md", skillMd("notes"));
	expect(() => installSkill(data, local)).toThrow();
	expect(existsSync(join(data, "skills/notes"))).toBeFalse();
});
