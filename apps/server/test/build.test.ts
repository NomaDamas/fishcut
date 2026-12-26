// The source stamp (#1014): content of the daemon's files, so a dirty tree counts; tests, docs, dependencies and
// dot files do not.
import { afterAll, describe, expect, test } from "bun:test";
import {
	cpSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	buildIdentity,
	gitSha,
	isPromptRecord,
	sourceStamp,
} from "../src/build.ts";

const root = mkdtempSync(join(tmpdir(), "fc-stamp."));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const put = (rel: string, text: string) => {
	mkdirSync(join(root, rel, ".."), { recursive: true });
	writeFileSync(join(root, rel), text);
};
const env = {};

describe("sourceStamp", () => {
	put("apps/server/src/a.ts", "export const a = 1;\n");
	put("packages/core/x/b.ts", "export const b = 1;\n");
	put("bun.lock", "{}\n");

	test("changes with the daemon's code and lock, not with tests, docs, node_modules, dist or dot files", () => {
		const first = sourceStamp(root, env);
		expect(first).toMatch(/^[0-9a-f]{16}$/);
		for (const rel of [
			"apps/server/test/a.test.ts",
			"apps/server/src/a.test.ts",
			"apps/server/README.md",
			"packages/core/node_modules/dep/index.js",
			"packages/core/dist/out.js",
			"packages/core/x/__pycache__/b.cpython-315.pyc",
			"apps/server/.DS_Store",
			"apps/web/src/page.tsx",
		]) {
			put(rel, `// ${rel}\n`);
			expect(sourceStamp(root, env)).toBe(first);
		}
		put("apps/server/src/a.ts", "export const a = 2;\n");
		const second = sourceStamp(root, env);
		expect(second).not.toBe(first);
		put("packages/core/x/c.json", "{}\n");
		const third = sourceStamp(root, env);
		expect(third).not.toBe(second);
		put("bun.lock", "{ }\n");
		expect(sourceStamp(root, env)).not.toBe(third);
	});

	test("prompt records do not split checkout and packed identities, while runtime inputs still change them", () => {
		const packed = mkdtempSync(join(tmpdir(), "fc-record-stamp."));
		try {
			cpSync(root, packed, { recursive: true });
			writeFileSync(
				join(packed, "build.json"),
				JSON.stringify({ git_sha: "abc123", bun: "1.4.4" }),
			);
			const before = sourceStamp(root, env);
			for (const record of [
				"packages/core/templates/guides/styles/dev-demo/prompts/2026-11-14.json",
				"packages/core/templates/guides/styles/dev-demo/prompts/2026-11-14.json.tmp",
				// a prompt-log hook's dated record outside the guides (#1812)
				"packages/core/templates/prompts/2026-11-23.json",
				"apps/server/src/prompts/2026-11-16.json.tmp",
				"packages/core/templates/guides/styles/dev-demo/refs/approved-topic-first/source.json",
			]) {
				put(record, '{"conversation":"local notes"}');
				expect(sourceStamp(root, env)).toBe(before);
				put(record, '{"conversation":"updated notes"}');
				expect(sourceStamp(root, env)).toBe(before);
			}
			expect(sourceStamp(packed, env)).toBe(before);
			expect(buildIdentity(packed, env)).toEqual({
				git_sha: "abc123",
				source_stamp: before,
			});
			for (const runtime of [
				"packages/core/templates/guides/styles/dev-demo/settings.json",
				"packages/core/templates/guides/styles/dev-demo/prompts/loader.ts",
				"packages/core/providers/prompts/model.json",
				"packages/core/templates/prompts/notes.json",
			]) {
				const previous = sourceStamp(root, env);
				put(runtime, "{}");
				expect(sourceStamp(root, env)).not.toBe(previous);
				const added = sourceStamp(root, env);
				put(runtime, '{ "changed": true }');
				expect(sourceStamp(root, env)).not.toBe(added);
			}
		} finally {
			rmSync(packed, { recursive: true, force: true });
		}
	});

	test("follows file and directory symlinks when stamping runtime inputs", () => {
		const target = mkdtempSync(join(tmpdir(), "fc-stamp-links."));
		const fileLink = join(root, "apps/server/src/linked-runtime.ts");
		const dirLink = join(root, "packages/core/linked-runtime");
		try {
			writeFileSync(
				join(target, "linked-file.ts"),
				"export const linked = 1;\n",
			);
			mkdirSync(join(target, "directory"));
			writeFileSync(join(target, "directory/value.json"), '{"value":1}\n');
			symlinkSync(join(target, "linked-file.ts"), fileLink);
			symlinkSync(join(target, "directory"), dirLink, "dir");
			const first = sourceStamp(root, env);
			writeFileSync(
				join(target, "linked-file.ts"),
				"export const linked = 2;\n",
			);
			expect(sourceStamp(root, env)).not.toBe(first);
			const second = sourceStamp(root, env);
			writeFileSync(join(target, "directory/value.json"), '{"value":2}\n');
			expect(sourceStamp(root, env)).not.toBe(second);
		} finally {
			unlinkSync(fileLink);
			unlinkSync(dirLink);
			rmSync(target, { recursive: true, force: true });
		}
	});

	test("the stamp leaves out the same dated prompt records .gitignore does (#1812)", () => {
		const ignore = readFileSync(
			join(import.meta.dir, "../../../.gitignore"),
			"utf8",
		).split("\n");
		const dated = "**/prompts/[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9].json";
		expect(ignore).toContain(dated);
		expect(ignore).toContain(`${dated}.tmp`);
		for (const path of [
			"prompts/2026-11-25.json",
			"packages/core/templates/prompts/2026-11-23.json",
			"apps/web/src/prompts/2026-11-16.json.tmp",
		])
			expect(isPromptRecord(path)).toBe(true);
		for (const path of [
			"packages/core/providers/prompts/model.json",
			"packages/core/templates/prompts/2026-11-23.ts",
			"packages/core/templates/prompts/2026-11-23.json.bak",
		])
			expect(isPromptRecord(path)).toBe(false);
	});

	test("FISHCUT_BUILD_SHA and FISHCUT_BUILD_STAMP override (tests fake an old build)", () => {
		expect(
			buildIdentity(root, { FISHCUT_BUILD_SHA: "s", FISHCUT_BUILD_STAMP: "t" }),
		).toEqual({ git_sha: "s", source_stamp: "t" });
	});
});

describe("gitSha of a packed program folder (fishcut.app, no git)", () => {
	test("reads the sha the folder was staged from (build.json); FISHCUT_BUILD_SHA still wins", () => {
		const packed = mkdtempSync(join(tmpdir(), "fc-packed."));
		try {
			expect(gitSha(packed, {})).toBe("unknown");
			writeFileSync(
				join(packed, "build.json"),
				JSON.stringify({ git_sha: "abc123", bun: "1.4.4" }),
			);
			expect(gitSha(packed, {})).toBe("abc123");
			expect(gitSha(packed, { FISHCUT_BUILD_SHA: "env" })).toBe("env");
			// a file without the fields is not a build file
			writeFileSync(join(packed, "build.json"), "{}");
			expect(gitSha(packed, {})).toBe("unknown");
		} finally {
			rmSync(packed, { recursive: true, force: true });
		}
	});
});
