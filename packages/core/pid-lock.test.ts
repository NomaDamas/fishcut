import { expect, test } from "bun:test";
import {
	existsSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("competing processes recover a dead owner's PID lock once and it can be reacquired after a hard stop", async () => {
	const root = mkdtempSync(join(tmpdir(), "fishcut-pid-lock-"));
	const path = join(root, "workspace.lock");
	const start = join(root, "start");
	const child = `
		import {writeFileSync, existsSync} from "node:fs";
		import {acquirePidLock, releasePidLock} from ${JSON.stringify(join(import.meta.dir, "pid-lock.ts"))};
		const [path,start,ready,result]=process.argv.slice(1);
		writeFileSync(ready,"");
		while (!existsSync(start)) await Bun.sleep(2);
		const owner = acquirePidLock(path, false);
		writeFileSync(result, owner === undefined ? "mine" : String(owner));
		if (owner === undefined) await Bun.sleep(20_000);
	`;
	const waitFor = async (files: string[]) => {
		const deadline = Date.now() + 6000;
		while (!files.every(existsSync)) {
			if (Date.now() > deadline)
				throw new Error("PID lock contenders did not finish");
			await Bun.sleep(4);
		}
	};
	const processes: Bun.Subprocess[] = [];
	try {
		writeFileSync(path, "2147483646");
		const ready: string[] = [],
			results: string[] = [];
		for (let i = 0; i < 8; i++) {
			const r = join(root, `ready-${i}`),
				value = join(root, `result-${i}`);
			ready.push(r);
			results.push(value);
			processes.push(
				Bun.spawn([process.execPath, "-e", child, path, start, r, value], {
					stdout: "ignore",
					stderr: "inherit",
				}),
			);
		}
		await waitFor(ready);
		writeFileSync(start, "");
		await waitFor(results);
		const holders = results.map((f) => readFileSync(f, "utf8"));
		const winner = holders.indexOf("mine");
		expect(holders.filter((h) => h === "mine")).toHaveLength(1);
		expect(new Set(holders.filter((h) => h !== "mine"))).toEqual(
			new Set([String(processes[winner]?.pid)]),
		);
		processes[winner]?.kill("SIGKILL");
		await processes[winner]?.exited;
		const { acquirePidLock, releasePidLock } = await import("./pid-lock.ts");
		expect(acquirePidLock(path, false)).toBeUndefined();
		releasePidLock(path);
		expect(existsSync(path)).toBe(false);
	} finally {
		for (const p of processes) if (p.exitCode === null) p.kill("SIGKILL");
		await Promise.all(processes.map((p) => p.exited));
		rmSync(root, { recursive: true, force: true });
	}
}, 10_000);
