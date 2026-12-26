import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
	chmodSync,
	existsSync,
	linkSync,
	mkdirSync,
	mkdtempSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { holdersOf, scanPidGroups } from "./draft-holders.ts";

const root = mkdtempSync(join(tmpdir(), "fishcut-test-pid-groups-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

test("a partial PID match with exit 1 retains its holder when the other group has no match", async () => {
	const tool = join(root, "partial-match");
	writeFileSync(
		tool,
		[
			"#!/bin/sh",
			'case "$3" in',
			"  ^*) exit 1;;",
			"  *) printf 'p19999\\nctail\\n'; exit 1;;",
			"esac",
		].join("\n"),
	);
	chmodSync(tool, 0o700);
	expect(await scanPidGroups(tool, root, ["19999", "29999"])).toEqual([
		{ pid: "19999", command: "tail" },
	]);
});

test("a failed group cannot make a partial result authorize a write", async () => {
	const tool = join(root, "failed-scan");
	writeFileSync(
		tool,
		[
			"#!/bin/sh",
			'case "$3" in',
			"  ^*) exit 2;;",
			"  *) printf 'p19999\\nctail\\n'; exit 1;;",
			"esac",
		].join("\n"),
	);
	chmodSync(tool, 0o700);
	expect(await scanPidGroups(tool, root, ["19999"])).toBeUndefined();
});

test("a diagnostic with the normal no-match exit is an unknown scan", async () => {
	const tool = join(root, "warning-scan");
	writeFileSync(
		tool,
		"#!/bin/sh\necho 'could not inspect directory' >&2\nexit 1\n",
	);
	chmodSync(tool, 0o700);
	expect(await scanPidGroups(tool, root, ["19999"])).toBeUndefined();
});

describe.skipIf(process.platform !== "darwin" || !existsSync("/usr/sbin/lsof"))(
	"Apple lsof process groups",
	() => {
		const draft = join(root, "draft");
		const nested = join(draft, "nested");
		const file = join(nested, "file");
		const alias = join(root, "outside-link");
		const children: ReturnType<typeof Bun.spawn>[] = [];
		beforeAll(() => {
			mkdirSync(nested, { recursive: true });
			writeFileSync(file, new Uint8Array(4096));
			linkSync(file, alias);
		});
		afterAll(async () => {
			for (const c of children) c.kill();
			await Promise.all(children.map((c) => c.exited));
		});

		async function holder(code: string, path: string) {
			const child = Bun.spawn(
				[
					process.execPath,
					"-e",
					`${code}; console.log("ready"); setInterval(()=>{},10000)`,
					path,
				],
				{ stdout: "pipe", stderr: "inherit" },
			);
			children.push(child);
			const reader = child.stdout.getReader();
			try {
				const message = await reader.read();
				expect(new TextDecoder().decode(message.value).trim()).toBe("ready");
			} finally {
				reader.releaseLock();
			}
			return String(child.pid);
		}
		test("the complement covers late PIDs, open hard links, a nested working directory and a mapped-only file", async () => {
			const fd = await holder(
				'require("node:fs").openSync(process.argv[1],"r")',
				alias,
			);
			const sample = [fd];
			const cwd = await holder("process.chdir(process.argv[1])", nested);
			const map = await holder(
				"globalThis.kept=Bun.mmap(process.argv[1]); globalThis.kept[0]",
				file,
			);
			const reference = holdersOf(draft);
			expect(reference?.map((p) => p.pid)).toEqual(
				expect.arrayContaining([fd, cwd, map]),
			);
			const found = await scanPidGroups("/usr/sbin/lsof", draft, sample);
			expect(found?.filter((p) => [fd, cwd, map].includes(p.pid))).toEqual(
				reference?.filter((p) => [fd, cwd, map].includes(p.pid)),
			);
		}, 15_000);
	},
);
