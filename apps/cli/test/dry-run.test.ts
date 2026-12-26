import { expect, test } from "bun:test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { run } from "../src/cli.ts";

// d6cad9dbb: dry run rejection must survive output-option ordering for all unsupported command families.
test("unsupported dry runs are rejected before daemon and file operations", async () => {
	const missing = join(tmpdir(), `fishcut-dry-run-${crypto.randomUUID()}`);
	const options = ["--no-start", "--socket", missing];
	for (const args of [
		["publish", "app", "clear", "youtube", ...options],
		["publish", "upload", "sample", ...options],
		["undo", ...options],
		["stop", ...options],
		["workspace", "status"],
		["capcut", "link", missing, "--project", missing],
		["capcut", "import", missing, "--out", missing],
		["capcut", "write", missing, "--out", missing],
		["capcut", "resources", missing],
		["stage", "start", "facts"],
	]) {
		for (const flags of [
			["--dry-run", "--json"],
			["--json", "--dry-run"],
		]) {
			const output: string[] = [];
			const code = await run([...args, ...flags], {
				cwd: missing,
				out: (line) => output.push(line),
				err: () => {},
				stdin: async () => "",
			});
			expect(code).toBe(1);
			expect(JSON.parse(output.join("")).error).toMatchObject({
				code: "usage",
				message: expect.stringContaining("dry-run"),
			});
		}
	}
});
