// Who has a draft open (#1376): `lsof` lists the processes with files under the draft folder. Another `lsof` of the
// same folder running at that moment (the daemon's lookup for the next request, a CLI checking the draft) shows up
// too, with the folder's directories open while it walks them; it is not a program editing the draft. A fake `lsof`
// on PATH answers here, with plainly fake process ids.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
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

let root: string;
let oldPath: string | undefined;

beforeAll(() => {
	root = mkdtempSync(join(tmpdir(), "fc-draft-holders."));
	const bin = join(root, "bin");
	const fake = join(bin, "lsof");
	// process 111 is another lsof of the folder, 222 a program with a file of the draft open
	mkdirSync(bin);
	writeFileSync(
		fake,
		[
			"#!/bin/sh",
			'case "$1" in',
			"  -t) printf '111\\n222\\n' ;;",
			"  *) printf 'p111\\nclsof\\nf3\\np222\\nctail\\nf4\\n' ;;",
			"esac",
			"",
		].join("\n"),
	);
	chmodSync(fake, 0o755);
	oldPath = process.env.PATH;
	process.env.PATH = `${bin}:${oldPath ?? ""}`;
});

afterAll(() => {
	process.env.PATH = oldPath;
	rmSync(root, { recursive: true, force: true });
});

describe("an lsof running at the same time is not a holder of the draft", () => {
	test("the lookup the daemon runs before a write", async () => {
		expect(await draftHolders(root)).toEqual([{ pid: "222", command: "tail" }]);
	});

	test("the lookup a write makes itself", () => {
		const state = draftOpenState(root);
		expect(state.open).toBe(true);
		expect(state.reasons).toEqual([
			"process 222 (tail) has files of this draft open",
		]);
	});
});
