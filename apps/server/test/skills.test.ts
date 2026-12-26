import { afterAll, expect, test } from "bun:test";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
	BUNDLED_TEMPLATES,
	FRAMES,
	STYLES,
	setSkillTemplates,
	styleFrames,
	TEXT_EFFECT_PRESETS,
	TEXT_STYLE_PRESETS,
} from "@fishcut/core/templates";
import {
	ensureBundledSkills,
	restoreBundledSkill,
} from "../src/bundled-skills.ts";
import {
	type RouteContext,
	refreshSkillTemplates,
	route,
} from "../src/routes.ts";
import { changeSkill, skillDetail } from "../src/skill-management.ts";
import { readSkillFile, readSkills } from "../src/skills.ts";

const root = mkdtempSync(join(tmpdir(), "fc-skills-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
function put(data: string, path: string, body: string) {
	const file = join(data, "skills", path);
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, body, { mode: 0o700 });
}
function skill(data: string, name: string) {
	put(
		data,
		`${name}/SKILL.md`,
		`---
name: ${name}
description: >
  multiline
  description
metadata:
  author: test
---
Instructions`,
	);
}

test("generic Agent Skills need no Fishcut metadata and scripts are inert", () => {
	const data = join(root, "generic");
	expect(readSkills(data).skills).toEqual([]);
	expect(existsSync(data)).toBeFalse();
	skill(data, "plain");
	put(data, "plain/scripts/run.sh", `#!/bin/sh\ntouch '${data}/ran'`);
	put(data, "plain/references/sub/test.md", "hello");
	put(data, "plain/assets/styles/test.json", "arbitrary");
	put(data, "plain/other", "extra");
	const catalog = readSkills(data);
	expect(catalog.skills).toEqual([
		{ name: "plain", description: "multiline description" },
	]);
	expect(catalog.diagnostics).toEqual([]);
	expect(readSkills(data)).toBe(catalog);
	expect(readSkillFile(data, "plain")).toContain("Instructions");
	expect(readSkillFile(data, "plain", "references/sub/test.md")).toBe("hello");
	expect(existsSync(join(data, "ran"))).toBeFalse();
});

test("malformed skills, links, traversal and large files are isolated", () => {
	const data = join(root, "bad");
	skill(data, "normal");
	skill(data, "bad--id");
	put(data, "wrong/SKILL.md", "---\nname: different\ndescription: ok\n---");
	put(data, "large/SKILL.md", "a".repeat(300000));
	put(data, "normal/references/binary.md", "ab\x00c");
	symlinkSync(data, join(data, "skills", "link"));
	symlinkSync(data, join(data, "skills", "normal", "references", "outside"));
	symlinkSync(
		join(data, "skills", "normal", "SKILL.md"),
		join(data, "skills", "normal", "references", "link.md"),
	);
	const catalog = readSkills(data);
	expect(catalog.skills.map((s) => s.name)).toEqual(["normal"]);
	expect(catalog.diagnostics.length).toBe(4);
	expect(JSON.stringify(catalog.diagnostics)).not.toContain(root);
	for (const path of [
		"/etc/file.md",
		"references/../SKILL.md",
		"references/link.md",
		"references/outside/skills/normal/SKILL.md",
		"scripts/test.md",
		"references/binary.md",
	]) {
		expect(() => readSkillFile(data, "normal", path)).toThrow(
			"Skill file unavailable",
		);
	}
	expect(() => readSkillFile(data, "../normal")).toThrow();
});

const frame = BUNDLED_TEMPLATES.frames.find((f) => f.id === "letterbox");
const style = BUNDLED_TEMPLATES.styles.find((s) => s.id === "dev-demo");
test("frame scoped style ids, invalidation and rejection of untrusted composition paths", () => {
	const data = join(root, "custom");
	for (const name of ["alpha", "beta"]) {
		skill(data, name);
		put(
			data,
			`${name}/assets/frames/${name}.json`,
			JSON.stringify({ ...frame, id: name }),
		);
		put(
			data,
			`${name}/assets/styles/dev-demo.json`,
			JSON.stringify({ ...style, frame: name }),
		);
	}
	const first = readSkills(data);
	expect(first.diagnostics).toEqual([]);
	expect(first.templates.styles.map((s) => s.frame)).toEqual(["alpha", "beta"]);
	put(
		data,
		"alpha/assets/frames/alpha.json",
		JSON.stringify({
			...frame,
			id: "alpha",
			composition: { tool: "scripts/run.sh" },
		}),
	);
	const next = readSkills(data);
	expect(next.templates.frames.map((f) => f.id)).toEqual(["beta"]);
	expect(next.skills.length).toBe(2);
	expect(next.diagnostics.length).toBe(1);
	put(
		data,
		"beta/assets/styles/dev-demo.json",
		JSON.stringify({ ...style, frame: "alpha" }),
	);
	expect(readSkills(data).templates.frames).toEqual([]);
});

test("only edits to seeded assets enter the overlay", () => {
	const data = join(root, "seed");
	ensureBundledSkills(data);
	const seeded = readSkills(data).templates;
	expect(seeded.frames).toEqual([]);
	expect(seeded.styles).toEqual([]);
	expect(seeded.textStyles).toEqual([]);
	expect(seeded.bundled?.frames).toEqual(
		BUNDLED_TEMPLATES.frames.map((f) => f.id).sort(),
	);
	expect(seeded.bundled?.styles.length).toBe(
		BUNDLED_TEMPLATES.styles.reduce((n, s) => n + styleFrames(s).length, 0),
	);
	for (const f of BUNDLED_TEMPLATES.frames) {
		put(
			data,
			`${f.id}/assets/frames/${f.id}.json`,
			JSON.stringify({ ...f, label: "updated" }),
		);
	}
	const edited = readSkills(data);
	expect(edited.diagnostics).toEqual([]);
	expect(edited.templates.frames.length).toBe(BUNDLED_TEMPLATES.frames.length);
	expect(edited.templates.styles).toEqual([]);
	expect(edited.templates.bundled?.frames).toEqual([]);
});

test("local text presets must be present and cannot supply font files", () => {
	const data = join(root, "presets");
	skill(data, "custom");
	put(
		data,
		"custom/assets/frames/custom.json",
		JSON.stringify({
			...frame,
			id: "custom",
			subtitle: { preset: "custom.subtitle" },
		}),
	);
	put(
		data,
		"custom/assets/styles/dev-demo.json",
		JSON.stringify({ ...style, frame: "custom" }),
	);
	expect(readSkills(data).templates.frames).toHaveLength(0);
	const preset = {
		id: "custom.subtitle",
		schema: "fishcut.text-style",
		label: "Caption",
	};
	const path = "custom/assets/text-styles/custom.subtitle.json";
	put(
		data,
		path,
		JSON.stringify({ ...preset, props: { font_file: "/tmp/test.ttf" } }),
	);
	expect(readSkills(data).templates.frames).toHaveLength(0);
	put(data, path, JSON.stringify({ ...preset, props: { font_size: 52 } }));
	expect(readSkills(data).templates.textStyles).toHaveLength(1);
	put(
		data,
		"custom/assets/frames/custom.json",
		JSON.stringify({ ...frame, id: "custom", manim: { dir: "../../" } }),
	);
	expect(readSkills(data).templates.frames).toHaveLength(0);
});

test("normalize decomposed names for the Pi catalog and retain the installed folder spelling", () => {
	const data = join(root, "unicode");
	const name = "한글".repeat(11);
	const dir = name.normalize("NFD");
	skill(data, dir);
	expect(readSkills(data).skills.map((s) => s.name)).toEqual([name]);
	expect(readSkillFile(data, name)).toContain("Instructions");
	skill(data, "alpha");
	skill(data, "ａｌｐｈａ");
	expect(readSkills(data).skills.map((s) => s.name)).toEqual([name]);
	expect(() => readSkillFile(data, "alpha")).toThrow();
});

test("optional metadata fields do not grant permissions or accept malformed values", () => {
	const data = join(root, "metadata");
	for (const [name, field] of [
		[
			"compatible",
			'compatibility: Fishcut\nmetadata:\n  version: "1"\nallowed-tools: Bash',
		],
		["list", "metadata: [x]"],
		["long", `compatibility: ${"a".repeat(501)}`],
		["object", "metadata:\n  key: {tool: true}"],
	]) {
		put(
			data,
			`${name}/SKILL.md`,
			`---\nname: ${name}\ndescription: Test\n${field}\n---\nContent`,
		);
	}
	expect(readSkills(data).skills.map((s) => s.name)).toEqual(["compatible"]);
	expect(readSkills(data).diagnostics.length).toBe(3);
});
test("a single skill cannot insert duplicate style pairs or change another frame's text style", () => {
	const data = join(root, "conflict");
	skill(data, "demo");
	put(
		data,
		"demo/assets/frames/demo.json",
		JSON.stringify({ ...frame, id: "demo" }),
	);
	const path = "demo/assets/styles/dev-demo.json";
	put(
		data,
		path,
		JSON.stringify({ ...style, frame: "demo", frames: ["demo"] }),
	);
	expect(readSkills(data).diagnostics).toHaveLength(1);
	put(data, path, JSON.stringify({ ...style, frame: "demo" }));
	expect(readSkills(data).diagnostics).toEqual([]);
	put(
		data,
		"demo/assets/text-styles/letterbox.subtitle.json",
		JSON.stringify({
			id: "letterbox.subtitle",
			schema: "fishcut.text-style",
			label: "Alien",
			props: { font_size: 43 },
		}),
	);
	expect(readSkills(data).templates.textStyles).toEqual([]);
	expect(readSkills(data).diagnostics).toHaveLength(1);
});

test("disable hides overlays and agent files while preserving edits and management data", () => {
	const data = join(root, "manage");
	ensureBundledSkills(data);
	put(
		data,
		"letterbox/assets/frames/letterbox.json",
		JSON.stringify({ ...frame, label: "My layout" }),
	);
	const active = readSkills(data);
	expect(active.templates.frames[0]?.label).toBe("My layout");
	expect(changeSkill(data, "letterbox", "disable")).toEqual({
		name: "letterbox",
		enabled: false,
	});
	const off = readSkills(data);
	expect(off.skills.some((s) => s.name === "letterbox")).toBeFalse();
	expect(off.templates.frames).toEqual([]);
	expect(off.installed.find((s) => s.name === "letterbox")).toMatchObject({
		enabled: false,
		frame: "letterbox",
		styles: expect.arrayContaining(["dev-demo"]),
	});
	expect(() => readSkillFile(data, "letterbox")).toThrow();
	ensureBundledSkills(data);
	expect(
		readSkills(data).skills.some((s) => s.name === "letterbox"),
	).toBeFalse();
	expect(skillDetail(data, "letterbox").textStyles).toContain(
		"letterbox.subtitle",
	);
	changeSkill(data, "letterbox", "enable");
	expect(readSkills(data).templates.frames[0]?.label).toBe("My layout");
	changeSkill(data, "letterbox", "remove");
	ensureBundledSkills(data);
	expect(existsSync(join(data, "skills/letterbox"))).toBeFalse();
});

test("management never follows links or traversal and never loses a previous archive", () => {
	const data = join(root, "manage-paths");
	skill(data, "notes");
	put(data, "notes/references/example.md", "plain");
	const target = join(data, "skills/notes");
	symlinkSync(target, join(data, "skills/linked"));
	symlinkSync(root, join(target, "outside"));
	symlinkSync(join(target, "SKILL.md"), join(target, "other.md"));
	expect(skillDetail(data, "notes").files).toEqual([
		"SKILL.md",
		"references/example.md",
	]);
	for (const name of ["linked", "../notes", "..", "/etc", "notes/references"]) {
		expect(() => skillDetail(data, name)).toThrow();
		expect(() => changeSkill(data, name, "remove")).toThrow();
	}
	changeSkill(data, "notes", "disable");
	const first = changeSkill(data, "notes", "remove");
	expect(first.archived_path).toBeTruthy();
	expect(existsSync(join(first.archived_path ?? "", "SKILL.md"))).toBeTrue();
	skill(data, "notes");
	expect(readSkillFile(data, "notes")).toContain("Instructions");
	const second = changeSkill(data, "notes", "remove");
	expect(second.archived_path).not.toBe(first.archived_path);
	expect(existsSync(join(first.archived_path ?? "", "SKILL.md"))).toBeTrue();
	const unsafe = join(root, "unsafe");
	skill(unsafe, "note");
	symlinkSync(root, join(unsafe, "removed-skills"));
	expect(() => changeSkill(unsafe, "note", "remove")).toThrow();
	expect(readSkillFile(unsafe, "note")).toContain("Instructions");
	symlinkSync(root, join(unsafe, ".disabled-skills"));
	expect(() => changeSkill(unsafe, "note", "disable")).toThrow();
	expect(() => readSkillFile(unsafe, "note")).toThrow();
	expect(readSkills(unsafe).skills).toHaveLength(0);
});

test("directory is socket only, checks the original name and never opens SKILL.md", async () => {
	const dataDir = join(root, "directory");
	const dir = join(dataDir, "skills/notes");
	mkdirSync(dir, { recursive: true });
	symlinkSync(join(root, "missing"), join(dir, "SKILL.md"));
	symlinkSync(dir, join(dataDir, "skills/alias"));
	const ctx = { jobs: { dataDir } } as RouteContext;
	const request = (path: string, local = true, body?: { name: string }) =>
		route(
			new Request(
				`http://localhost/api/skills/${path}`,
				body ? { method: "POST", body: JSON.stringify(body) } : undefined,
			),
			ctx,
			local,
			false,
			true,
		);
	const path = "directory?name=notes";
	expect((await request(path, false)).status).toBe(403);
	expect(await (await request(path)).json()).toEqual({
		ok: true,
		name: "notes",
		path: dir,
	});
	expect((await request("detail?name=notes")).status).toBe(422);
	expect((await request("directory?name=alias")).status).toBe(404);
	expect((await request("directory?name=..")).status).toBe(400);
	const name = "ⓝotes";
	expect(name.normalize("NFKC")).toBe("notes");
	for (const query of ["directory", "detail"])
		expect(
			(await request(`${query}?name=${encodeURIComponent(name)}`)).status,
		).toBe(400);
	for (const action of ["enable", "disable", "remove"])
		expect((await request(action, true, { name })).status).toBe(400);
	expect(existsSync(dir)).toBeTrue();
});

test("skills/ is the single source of truth for active templates, including 0-template state", async () => {
	const dataDir = join(root, "single-source");
	ensureBundledSkills(dataDir);
	const ctx = { jobs: { dataDir } } as RouteContext;
	const getTemplates = async () =>
		(await (
			await route(
				new Request("http://localhost/api/templates?skills=1"),
				ctx,
				true,
				false,
				true,
			)
		).json()) as {
			frames: { id: string }[];
			styles: { id: string; frames: string[] }[];
		};
	const sharedPresets = BUNDLED_TEMPLATES.textStyles.filter(
		(p) => p.frame === undefined,
	);
	const sharedEffects = sharedPresets.filter((p) => p.group === "effect");
	try {
		const initial = await getTemplates();
		expect(initial.frames.map((f) => f.id)).toEqual(
			BUNDLED_TEMPLATES.frames.map((f) => f.id),
		);

		// Disable letterbox -> removed from active FRAMES/STYLES and /api/templates
		changeSkill(dataDir, "letterbox", "disable");
		const disabled = await getTemplates();
		expect(disabled.frames.map((f) => f.id)).not.toContain("letterbox");
		expect(disabled.styles.map((s) => s.id)).not.toContain("dev-demo");
		expect(FRAMES.some((f) => f.id === "letterbox")).toBeFalse();
		expect(STYLES.some((s) => s.id === "dev-demo")).toBeFalse();

		// Re-enable letterbox -> restored
		changeSkill(dataDir, "letterbox", "enable");
		const reenabled = await getTemplates();
		expect(reenabled.frames.map((f) => f.id)).toContain("letterbox");
		expect(reenabled.styles.map((s) => s.id)).toContain("dev-demo");

		// Remove letterbox -> stays gone after ensureBundledSkills, restored by restoreBundledSkill
		changeSkill(dataDir, "letterbox", "remove");
		ensureBundledSkills(dataDir);
		const removed = await getTemplates();
		expect(removed.frames.map((f) => f.id)).not.toContain("letterbox");
		expect(removed.styles.map((s) => s.id)).not.toContain("dev-demo");
		restoreBundledSkill(dataDir, "letterbox");
		const restored = await getTemplates();
		expect(restored.frames.map((f) => f.id)).toContain("letterbox");

		// Disable or remove ALL bundled skills -> 0 frames, 0 styles, shared text presets preserved
		for (const f of BUNDLED_TEMPLATES.frames)
			changeSkill(dataDir, f.id, "disable");
		refreshSkillTemplates(dataDir);
		const zero = await getTemplates();
		expect(zero.frames).toEqual([]);
		expect(zero.styles).toEqual([]);
		expect(FRAMES).toEqual([]);
		expect(STYLES).toEqual([]);
		expect(TEXT_STYLE_PRESETS).toEqual(sharedPresets);
		expect(TEXT_EFFECT_PRESETS).toEqual(sharedEffects);
	} finally {
		setSkillTemplates({ frames: [], styles: [], textStyles: [] });
	}
});
