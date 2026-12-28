// What the local providers ask of the machine (local.ts).
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { onPath } from "./local.ts";

const path = process.env.PATH;
let dir: string | undefined;
afterEach(() => {
	process.env.PATH = path;
	if (dir) rmSync(dir, { recursive: true, force: true });
	dir = undefined;
});

test("a program is looked for in the PATH as it is now, which is the one it is started with", () => {
	dir = mkdtempSync(join(tmpdir(), "fishcut-on-path."));
	const program = join(dir, "fishcut-test-tool");
	writeFileSync(program, "#!/bin/sh\n", { mode: 0o755 });
	expect(onPath("fishcut-test-tool")).toBeUndefined();
	process.env.PATH = `${dir}:${path}`;
	expect(onPath("fishcut-test-tool")).toBe(program);
	process.env.PATH = "";
	expect(onPath("sh")).toBeUndefined();
});
