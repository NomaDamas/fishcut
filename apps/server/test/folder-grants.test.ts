// 저장 위치 grants (#1164): a grant canonicalizes the picked folder, works once, dies after its time, and anything the
// daemon did not hand out is refused; missing, not a folder and not writable get one answer.
import { afterAll, describe, expect, test } from "bun:test";
import {
	chmodSync,
	mkdirSync,
	mkdtempSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	FOLDER_GRANT_TTL_MS,
	FolderGrants,
	usableFolder,
} from "../src/export/folder-grants.ts";

const dir = mkdtempSync(join(tmpdir(), "fishcutgrants."));
afterAll(() => {
	chmodSync(join(dir, "locked"), 0o700);
	rmSync(dir, { recursive: true, force: true });
});
const out = join(dir, "out");
mkdirSync(out);
symlinkSync(out, join(dir, "link"));
writeFileSync(join(dir, "file"), "x");
mkdirSync(join(dir, "locked"));
chmodSync(join(dir, "locked"), 0o500);

describe("folder grants", () => {
	// b8a631d60: each folder selected in a native picker retains its own grant,
	// independently of the order of positive, authorized export requests.
	test("generated folder selections stay bound to their chosen destinations", () => {
		for (const reversed of [false, true]) {
			const clock = 100_000;
			const grants = new FolderGrants(() => clock);
			const issued = Array.from({ length: 4 }, (_, i) => {
				const path = join(dir, `destination-${i}`);
				mkdirSync(path, { recursive: true });
				return { expected: realpathSync(path), ...grants.grant(path) };
			});
			if (reversed) issued.reverse();
			for (const e of issued) expect(grants.consume(e.token)).toBe(e.expected);
		}
	});
	test("a grant is for the canonical folder and works once", () => {
		const g = new FolderGrants();
		const a = g.grant(join(dir, "link"));
		expect(a.folder).toBe(realpathSync(out));
		expect(a.token).toMatch(/^[0-9a-f]{64}$/);
		expect(g.consume(a.token)).toBe(realpathSync(out));
		expect(g.consume(a.token)).toBeNull();
	});

	test("forged, wrong-typed and late tokens are refused, and a late one is gone too", () => {
		let now = 1_000;
		const g = new FolderGrants(() => now);
		const a = g.grant(out);
		for (const forged of [
			"0".repeat(64),
			"",
			a.token.slice(1),
			42,
			null,
			undefined,
		])
			expect(g.consume(forged)).toBeNull();
		now += FOLDER_GRANT_TTL_MS + 1;
		expect(g.consume(a.token)).toBeNull();
		now = 1_000;
		expect(g.consume(a.token)).toBeNull();
	});

	test("missing, a file and a folder this user cannot write get the same answer", () => {
		const answers = [
			join(dir, "gone"),
			join(dir, "file"),
			join(dir, "locked"),
		].map((p) => {
			try {
				usableFolder(p);
				return "accepted";
			} catch (e) {
				return (e as Error).message;
			}
		});
		expect(new Set(answers).size).toBe(1);
		expect(answers[0]).not.toContain(dir);
	});
});
