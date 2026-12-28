// The table of Korean failure sentences (#1743) against its source of truth. The daemon has no list of its codes:
// each `apiError(status, "code", ...)`, `new DraftSyncError("code", ...)` and the like names its own, so the table is
// held to the call sites. A code that no call site raises (a typo, a code the daemon dropped) fails here, and a
// sentence that shows the code or an English word fails here, so the screen never prints either.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import {
	CLIENT_FAILURE_SENTENCES,
	ERROR_SENTENCES,
	errorSentence,
} from "../src/shared/lib/error-sentences.ts";

const ROOT = join(import.meta.dir, "../../..");

/** Every `.ts` the daemon and core ship (tests excluded), as [path, text]. */
function sources(): [string, string][] {
	const found: [string, string][] = [];
	for (const dir of ["apps/server/src", "packages/core"]) {
		for (const path of new Bun.Glob("**/*.ts").scanSync({
			cwd: join(ROOT, dir),
			absolute: true,
		})) {
			if (path.endsWith(".test.ts") || path.includes("node_modules")) continue;
			found.push([relative(ROOT, path), readFileSync(path, "utf8")]);
		}
	}
	return found;
}

/** `apiError(409, "code", ...)` and the error classes whose first argument is the code. */
const RAISED = [
	/\bapiError\(\s*[^,()"'`]+,\s*"([a-z][a-z0-9_]*)"/g,
	/\b(?:ProviderError|PublishError|BundleError|FollowError|DraftSyncError)\(\s*"([a-z][a-z0-9_]*)"/g,
	/\berrorBody\(\s*"([a-z][a-z0-9_]*)"/g,
];

function raisedCodes(): Set<string> {
	const codes = new Set<string>();
	for (const [, text] of sources())
		for (const pattern of RAISED)
			for (const match of text.matchAll(pattern))
				if (match[1] !== undefined) codes.add(match[1]);
	return codes;
}

describe("ERROR_SENTENCES", () => {
	const raised = raisedCodes();

	test("the scan reads the daemon's call sites (it finds codes the table does not hold too)", () => {
		expect(raised.size).toBeGreaterThan(100);
		expect(raised.has("bad_params")).toBe(true);
		expect(raised.has("draft_open")).toBe(true);
	});

	test("every code in the table is raised by the daemon or core", () => {
		const unknown = Object.keys(ERROR_SENTENCES).filter((c) => !raised.has(c));
		expect(unknown).toEqual([]);
	});

	test("a sentence is Korean and shows no code or identifier", () => {
		const all: [string, string][] = Object.entries({
			...ERROR_SENTENCES,
			...CLIENT_FAILURE_SENTENCES,
		});
		for (const [code, sentence] of all) {
			expect(sentence, code).toMatch(/[가-힣]/);
			// no snake_case word (a code or a field), no placeholder, no leftover template
			expect(sentence, code).not.toMatch(/[a-z]+_[a-z0-9_]+/);
			expect(sentence, code).not.toMatch(/[${}]/);
			expect(sentence, code).not.toContain(code);
			// a sentence ends like one
			expect(sentence, code).toMatch(/[.)]$/);
			expect(sentence, code).toBe(sentence.trim());
		}
	});

	test("the table does not name an environment variable or a command of the CLI", () => {
		for (const [code, sentence] of Object.entries<string>(ERROR_SENTENCES)) {
			expect(sentence, code).not.toMatch(/\b[A-Z][A-Z0-9]*_[A-Z0-9_]+\b/);
			expect(sentence, code).not.toMatch(/\bbun\b|\.\/fishcut|--[a-z]/);
		}
	});

	test("a code whose sentence names a folder the person needs stays with the daemon's own sentence (#1857)", () => {
		// the daemon raises it, and its sentence names the backup that holds the files as they were
		expect(raised.has("draft_rollback_failed")).toBe(true);
		expect(errorSentence("draft_rollback_failed")).toBeUndefined();
	});

	test("the codes the screen answers itself are not in the table", () => {
		// the generic ones carry a different sentence at every call site, so one line would drop what matters
		for (const code of ["bad_params", "not_found", "batch_rejected"])
			expect(errorSentence(code), code).toBeUndefined();
	});
});

describe("errorSentence", () => {
	test("a daemon code and a page-made failure name give their sentence", () => {
		expect(errorSentence("project_not_found")).toBe(
			"이 폴더에 프로젝트가 없습니다.",
		);
		expect(errorSentence("microphone_denied")).toBe(
			CLIENT_FAILURE_SENTENCES.microphone_denied,
		);
	});

	test("an unknown code, and a name every object has, give nothing", () => {
		expect(errorSentence("no_such_code")).toBeUndefined();
		expect(errorSentence("constructor")).toBeUndefined();
		expect(errorSentence("toString")).toBeUndefined();
		expect(errorSentence("__proto__")).toBeUndefined();
	});
});
