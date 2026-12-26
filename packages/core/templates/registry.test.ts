import { describe, expect, test } from "bun:test";
import {
	cpSync,
	mkdirSync,
	mkdtempSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import {
	FRAMES,
	STEP_DEVICES,
	STEP_ROLES,
	STYLES,
	styleFrames,
	TEXT_COMBOS,
	TEXT_STYLE_PRESETS,
} from "./index.ts";
import { readRegistry } from "./registry.ts";

function temp(): string {
	return mkdtempSync(join(tmpdir(), "fishcut-registry-"));
}

function put(root: string, dir: string, name: string, value: unknown) {
	mkdirSync(join(root, dir), { recursive: true });
	writeFileSync(join(root, dir, `${name}.json`), JSON.stringify(value));
}

describe("template registry: one data file per id", () => {
	test("index.ts exposes exactly what the files hold", () => {
		const data = readRegistry();
		expect(FRAMES).toEqual(data.frames as never);
		expect(STYLES).toEqual(data.styles as never);
		expect(TEXT_STYLE_PRESETS).toEqual(data.textStyles as never);
		expect(TEXT_COMBOS).toEqual(data.textCombos as never);
		expect(data.textCombos.length).toBeGreaterThan(0);
		expect(data.frames.length).toBeGreaterThan(0);
	});

	test("fresh Bun processes and browser builds read their own JSON after a nested macro used the shared transpiler cache", () => {
		const root = temp();
		const env = {
			...process.env,
			BUN_RUNTIME_TRANSPILER_CACHE_PATH: join(root, "cache"),
		};
		const preset = (dir: string, id: string, label: string) =>
			put(dir, "text-styles", id, {
				schema: "fishcut.text-style",
				id,
				label,
				props: {},
			});
		const probe =
			'import { TEXT_STYLE_PRESETS } from "./catalog.ts"; console.log(JSON.stringify(TEXT_STYLE_PRESETS.map(x => x.label)));';
		const checkout = (name: string) => {
			const dir = join(root, name);
			mkdirSync(dir);
			for (const file of ["catalog.ts", "data-macro.ts", "registry.ts"])
				cpSync(join(import.meta.dir, file), join(dir, file));
			for (const file of ["structure-vocabulary.ts", "voice.ts"])
				symlinkSync(join(import.meta.dir, file), join(dir, file));
			preset(dir, "sample", name);
			writeFileSync(join(dir, "labels.ts"), probe);
			return dir;
		};
		const run = (cwd: string, args: string[]) => {
			const result = Bun.spawnSync([process.execPath, ...args], { cwd, env });
			expect(result.exitCode, result.stderr.toString()).toBe(0);
			return result.stdout.toString();
		};
		const labels = (cwd: string) => JSON.parse(run(cwd, ["labels.ts"]));
		// Execute the browser bundle without Bun, require or a filesystem.
		const browserLabels = (cwd: string) => {
			const bundle = run(cwd, [
				"build",
				"--target=browser",
				"--format=iife",
				"labels.ts",
			]);
			let labels: unknown;
			runInNewContext(bundle, {
				console: {
					log: (text: string) => {
						labels = JSON.parse(text);
					},
				},
			});
			return labels;
		};
		try {
			const first = checkout("first");
			const second = checkout("second");
			writeFileSync(
				join(first, "outer.ts"),
				'import { TEXT_STYLE_PRESETS } from "./catalog.ts"; export function count() { return TEXT_STYLE_PRESETS.length; }',
			);
			writeFileSync(
				join(first, "entry.ts"),
				'import { count } from "./outer.ts" with { type: "macro" }; console.log(count());',
			);
			// Bun 1.4.5 can reject a nested macro. Its cached output must never break
			// a later normal import of identical source in either checkout.
			const nested = Bun.spawnSync([process.execPath, "entry.ts"], {
				cwd: first,
				env,
			});
			if (nested.exitCode !== 0)
				expect(nested.stderr.toString()).toContain("MacroLoadError");
			expect(labels(first)).toEqual(["first"]);
			expect(labels(second)).toEqual(["second"]);
			expect(browserLabels(first)).toEqual(["first"]);
			preset(first, "sample", "edited");
			preset(first, "added", "new");
			expect(labels(first)).toEqual(["new", "edited"]);
			expect(browserLabels(first)).toEqual(["new", "edited"]);
			expect(browserLabels(second)).toEqual(["second"]);
			expect(labels(second)).toEqual(["second"]);
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	test("every script style names a frame that exists", () => {
		const frames = new Set(FRAMES.map((f) => f.id));
		for (const s of STYLES) expect(frames.has(s.frame)).toBe(true);
	});

	test("a fixture frame, style and text style file is listed without editing any index", () => {
		const root = temp();
		try {
			const real = join(import.meta.dir);
			cpSync(join(real, "frames"), join(root, "frames"), { recursive: true });
			cpSync(join(real, "styles"), join(root, "styles"), { recursive: true });
			cpSync(join(real, "text-styles"), join(root, "text-styles"), {
				recursive: true,
			});
			const before = readRegistry(root);
			put(root, "frames", "fixture-frame", {
				schema: "fishcut.frame",
				id: "fixture-frame",
				default_style: "fixture-style",
			});
			put(root, "styles", "fixture-style", {
				schema: "fishcut.style",
				id: "fixture-style",
				frame: "fixture-frame",
			});
			put(root, "text-styles", "fixture.text", {
				schema: "fishcut.text-style",
				id: "fixture.text",
				label: "x",
				props: {},
			});
			const after = readRegistry(root);
			const ids = (xs: unknown[]) =>
				xs.map((x) => (x as { id: string }).id).sort();
			expect(ids(after.frames)).toEqual(
				[...ids(before.frames), "fixture-frame"].sort(),
			);
			expect(ids(after.styles)).toEqual(
				[...ids(before.styles), "fixture-style"].sort(),
			);
			expect(ids(after.textStyles)).toEqual(
				[...ids(before.textStyles), "fixture.text"].sort(),
			);
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	test("every frame's default style declares that frame; a planted bad pair is refused with the file named", () => {
		for (const f of FRAMES) {
			const style = STYLES.find((s) => s.id === f.default_style);
			// its own frame or one it adds in `frames` (explainer on fullscreen)
			expect(style && styleFrames(style)).toContain(f.id);
		}
		expect(FRAMES.find((f) => f.id === "manim-dark")?.default_style).toBe(
			"diagram",
		);
		const root = temp();
		try {
			put(root, "styles", "made-for-a", {
				schema: "fishcut.style",
				id: "made-for-a",
				frame: "a",
			});
			put(root, "frames", "a", {
				schema: "fishcut.frame",
				id: "a",
				default_style: "made-for-a",
			});
			expect(readRegistry(root).frames.length).toBe(1);
			// manim-dark: default style explainer, which declares other frames
			put(root, "frames", "b", {
				schema: "fishcut.frame",
				id: "b",
				default_style: "made-for-a",
			});
			expect(() => readRegistry(root)).toThrow(
				'frames/b.json: default_style "made-for-a" does not declare frame "b"',
			);
			// a style that adds frames through `frames` declares them too
			put(root, "styles", "made-for-a", {
				schema: "fishcut.style",
				id: "made-for-a",
				frame: "a",
				frames: ["b"],
			});
			expect(readRegistry(root).frames.length).toBe(2);
			put(root, "frames", "b", {
				schema: "fishcut.frame",
				id: "b",
				default_style: "nope",
			});
			expect(() => readRegistry(root)).toThrow(
				'frames/b.json: default_style "nope" is not a script style',
			);
			put(root, "frames", "b", { schema: "fishcut.frame", id: "b" });
			expect(() => readRegistry(root)).toThrow(
				"frames/b.json: default_style must name a script style",
			);
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	test("text styles list by `order`, then by id", () => {
		const root = temp();
		try {
			for (const [id, order] of [
				["b", 2],
				["a", undefined],
				["c", 1],
			] as const)
				put(root, "text-styles", id, {
					schema: "fishcut.text-style",
					id,
					order,
				});
			expect(
				readRegistry(root).textStyles.map((x) => (x as { id: string }).id),
			).toEqual(["c", "b", "a"]);
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	test("a text combo needs layers with text, and a layer's preset must be a text style file", () => {
		const root = temp();
		try {
			put(root, "text-styles", "one.look", {
				schema: "fishcut.text-style",
				id: "one.look",
				label: "x",
				props: {},
			});
			const combo = (layers: unknown) => ({
				schema: "fishcut.text-combo",
				id: "combo.x",
				label: "x",
				layers,
			});
			put(root, "text-combos", "combo.x", combo([]));
			expect(() => readRegistry(root)).toThrow(
				"text-combos/combo.x.json: layers must list",
			);
			put(
				root,
				"text-combos",
				"combo.x",
				combo([{ text: "a", preset: "no.such" }]),
			);
			expect(() => readRegistry(root)).toThrow('preset "no.such"');
			put(
				root,
				"text-combos",
				"combo.x",
				combo([{ text: "a", preset: "one.look" }]),
			);
			expect(readRegistry(root).textCombos.length).toBe(1);
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	test("every script style step has a role and devices from the vocabulary (#1887)", () => {
		const roles = new Set(STEP_ROLES.map((r) => r.id));
		const devices = new Set(STEP_DEVICES.map((d) => d.id));
		expect(roles.size).toBe(12);
		expect(devices.size).toBe(11);
		expect(roles.has("other")).toBe(false);
		for (const style of STYLES) {
			expect(style.structure.length).toBeGreaterThan(0);
			for (const step of style.structure) {
				expect(roles.has(step.role)).toBe(true);
				for (const d of step.devices ?? []) expect(devices.has(d)).toBe(true);
			}
		}
	});

	test("a step without a role, with an unknown role or device, or a misplaced hook or loop is refused with the file named", () => {
		const root = temp();
		const style = (structure: unknown) =>
			put(root, "styles", "s", {
				schema: "fishcut.style",
				id: "s",
				frame: "f",
				structure,
			});
		const step = (id: string, role?: string, devices?: unknown) => ({
			id,
			...(role === undefined ? {} : { role }),
			...(devices === undefined ? {} : { devices }),
			label: id,
			rule: id,
		});
		try {
			style([step("a", "topic", ["hook"]), step("b", "payload")]);
			expect(readRegistry(root).styles.length).toBe(1);

			style([step("a", "topic"), step("b")]);
			expect(() => readRegistry(root)).toThrow(
				'styles/s.json: structure[1] "b": role is required',
			);
			// `other` is an annotation value, not a role
			style([step("a", "other")]);
			expect(() => readRegistry(root)).toThrow(
				'styles/s.json: structure[0] "a": role "other" is not one of',
			);
			style([step("a", "topic", ["no-such"])]);
			expect(() => readRegistry(root)).toThrow(
				'styles/s.json: structure[0] "a": devices "no-such" is not one of',
			);
			style([step("a", "topic", "hook")]);
			expect(() => readRegistry(root)).toThrow("devices must be a list");
			style([step("a", "topic", ["twist", "twist"])]);
			expect(() => readRegistry(root)).toThrow('devices lists "twist" twice');

			// hook: the first step, and steps that follow only hook steps (diagram's optional first step)
			style([
				step("a", "topic", ["hook", "promise"]),
				step("b", "topic", ["hook"]),
				step("c", "payload"),
			]);
			expect(readRegistry(root).styles.length).toBe(1);
			style([step("a", "topic"), step("b", "topic", ["hook"])]);
			expect(() => readRegistry(root)).toThrow(
				'styles/s.json: structure[1] "b": devices "hook" belongs on the first step',
			);
			style([
				step("a", "topic", ["hook"]),
				step("b", "payload"),
				step("c", "payload", ["hook"]),
			]);
			expect(() => readRegistry(root)).toThrow(
				'structure[2] "c": devices "hook"',
			);

			// loop: the last step only
			style([step("a", "problem", ["hook"]), step("b", "coda", ["loop"])]);
			expect(readRegistry(root).styles.length).toBe(1);
			style([step("a", "coda", ["loop"]), step("b", "payload")]);
			expect(() => readRegistry(root)).toThrow(
				'structure[0] "a": devices "loop" belongs on the last step',
			);
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	test("a missing folder is empty; a wrong schema, id or JSON is refused with the file named", () => {
		const root = temp();
		try {
			expect(readRegistry(root)).toEqual({
				frames: [],
				styles: [],
				textStyles: [],
				textCombos: [],
				imageStyles: [],
			});
			put(root, "frames", "one", { schema: "fishcut.style", id: "one" });
			expect(() => readRegistry(root)).toThrow("frames/one.json: schema");
			put(root, "frames", "one", { schema: "fishcut.frame", id: "two" });
			expect(() => readRegistry(root)).toThrow("frames/one.json: id");
			writeFileSync(join(root, "frames", "one.json"), "{");
			expect(() => readRegistry(root)).toThrow("not valid JSON");
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});
});
