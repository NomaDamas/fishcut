// `templates image-styles` (glossary 그림체 프리셋) reads the repository's template files and needs no daemon, so an agent
// can print the prompt it hands to `codex exec` before anything is running. The text is the same imageStylePrompt the
// `image.generate` job sends.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { imageStylePrompt } from "@fishcut/core/templates/image-style";
import { cleanup, cli, tempDir } from "./helpers.ts";

let root: string;
beforeAll(() => {
	root = tempDir("fc-image-styles.");
});
afterAll(() => cleanup(root));

test("templates image-styles lists the presets and starts no daemon", async () => {
	const r = await cli(root, [
		"templates",
		"image-styles",
		"--no-start",
		"--json",
	]);
	expect(r.code).toBe(0);
	expect(r.json.image_styles.map((s: { id: string }) => s.id)).toEqual([
		"hand-drawn",
		"cartoon",
		"clay",
		"editorial-flat",
	]);
	expect(r.json.image_styles[0]).toMatchObject({
		label: "손그림",
		label_en: "Hand-drawn",
	});
	const text = await cli(root, ["templates", "image-styles"]);
	expect(text.stdout).toContain("clay");
	expect(text.stdout).toContain("클레이");
	expect(existsSync(join(root, "daemon.json"))).toBe(false);
});

test("templates image-styles <id> --scene prints the composed prompt as plain text, and as JSON", async () => {
	const scene = "a tiny runner far behind on a track";
	const expected = imageStylePrompt("cartoon", scene);
	const text = await cli(root, [
		"templates",
		"image-styles",
		"cartoon",
		"--scene",
		scene,
	]);
	expect(text.code).toBe(0);
	expect(text.stdout.trimEnd()).toBe(expected);
	const json = await cli(root, [
		"templates",
		"image-styles",
		"cartoon",
		"--scene",
		scene,
		"--json",
	]);
	expect(json.json).toEqual({
		ok: true,
		image_style: "cartoon",
		prompt: expected,
	});
});

test("an unknown id and a missing --scene are usage errors that point back to the list", async () => {
	const unknown = await cli(root, [
		"templates",
		"image-styles",
		"watercolor",
		"--scene",
		"x",
		"--json",
	]);
	expect(unknown.code).not.toBe(0);
	expect(unknown.json.error.message).toContain("unknown image style");
	const missing = await cli(root, [
		"templates",
		"image-styles",
		"clay",
		"--json",
	]);
	expect(missing.code).not.toBe(0);
	expect(missing.json.error.message).toContain("--scene");
});
