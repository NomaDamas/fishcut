// Who has a draft open, when `lsof` gives no answer (#1416): unknown is not "nobody" (docs/decisions.md 2026-11-17
// 「초안 프로젝트 쓰기 길의 경계」). A PATH without `lsof` stands for a Mac where it is missing; a fake `lsof` that is
// killed stands for one that ran out of time.
import { afterAll, describe, expect, test } from "bun:test";
import {
	chmodSync,
	mkdirSync,
	mkdtempSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { draftHolders, draftOpenState } from "./draft-sync.ts";

const root = mkdtempSync(join(tmpdir(), "fc-draft-holders-unknown."));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const empty = join(root, "empty-bin");
mkdirSync(empty);
const killed = join(root, "killed-bin");
mkdirSync(killed);
writeFileSync(join(killed, "lsof"), "#!/bin/sh\nkill -TERM $$\n");
chmodSync(join(killed, "lsof"), 0o755);

/** Runs `fn` with only `bin` on PATH. */
async function withPath<T>(bin: string, fn: () => T | Promise<T>): Promise<T> {
	const old = process.env.PATH;
	process.env.PATH = bin;
	try {
		return await fn();
	} finally {
		process.env.PATH = old;
	}
}

describe("lsof gives no answer: nobody knows who has the draft open", () => {
	for (const [what, bin] of [
		["lsof is missing", empty],
		["lsof is killed (out of time)", killed],
	] as const) {
		test(`${what}: the daemon's lookup answers unknown, not nobody`, async () => {
			expect(await withPath(bin, () => draftHolders(root))).toBeUndefined();
		});

		test(`${what}: a write's own check refuses as unchecked`, async () => {
			const state = await withPath(bin, () => draftOpenState(root));
			expect(state.open).toBe(true);
			expect(state.unchecked).toBe(true);
		});
	}
});
