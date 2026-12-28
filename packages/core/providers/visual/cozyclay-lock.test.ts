import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The studio lock the CozyClay 프리비즈 job holds itself (stage3d/cozyclay/studio_lock.py): exclusive, waits with a
// timeout and a clear error, and a crashed owner never blocks the next job.
const DIR = join(import.meta.dir, "stage3d", "cozyclay");

function py(code: string, env: Record<string, string>, timeoutMs = 20000) {
	return Bun.spawn(
		[
			"python3",
			"-I",
			"-c",
			`import sys; sys.path.insert(0, ${JSON.stringify(DIR)})\n${code}`,
		],
		{
			env: { ...process.env, ...env },
			stdout: "pipe",
			stderr: "pipe",
			timeout: timeoutMs,
		},
	);
}

function setup() {
	const dir = mkdtempSync(join(tmpdir(), "cclay-lock-"));
	return {
		dir,
		lock: join(dir, "studio.lock"),
		done: () => rmSync(dir, { recursive: true, force: true }),
	};
}

describe("cozyclay studio lock", () => {
	// 759c782df (#1471): each competing holder is excluded until its predecessor exits, including exceptional exits.
	test("repeated clean and failed jobs release the synthetic studio lock for the next job", async () => {
		const t = setup();
		try {
			const p = py(
				`from itertools import product
from pathlib import Path
from studio_lock import StudioLock, StudioLockTimeout
import os

for failures in product((False, True), repeat=3):
    for failed in failures:
        try:
            with StudioLock(timeout=0, log=lambda _: None) as holder:
                assert holder.path.read_text().splitlines()[0] == str(os.getpid())
                try:
                    with StudioLock(timeout=0, log=lambda _: None):
                        raise AssertionError("second holder entered")
                except StudioLockTimeout:
                    pass
                if failed:
                    raise ValueError("synthetic job failed")
        except ValueError:
            assert failed
        assert Path(os.environ["COZYCLAY_STUDIO_LOCK"]).read_text() == ""
`,
				{ COZYCLAY_STUDIO_LOCK: t.lock },
			);
			expect(await p.exited, await new Response(p.stderr).text()).toBe(0);
		} finally {
			t.done();
		}
	});
	test("a second holder waits until the first releases", async () => {
		const t = setup();
		try {
			const env = { COZYCLAY_STUDIO_LOCK: t.lock };
			const first = py(
				"import time; from studio_lock import StudioLock\nl=StudioLock(poll=0.1); l.acquire(); print('held', flush=True); time.sleep(1.5); l.release()",
				env,
			);
			const reader = first.stdout.getReader();
			await reader.read(); // 'held'
			const t0 = Date.now();
			const second = py(
				"from studio_lock import StudioLock\nl=StudioLock(poll=0.1); l.acquire(); print(round(l.waited,1)); l.release()",
				env,
			);
			expect(await second.exited).toBe(0);
			expect(Date.now() - t0).toBeGreaterThan(800);
			expect(await new Response(second.stderr).text()).toContain("waiting for");
			await first.exited;
		} finally {
			t.done();
		}
	});

	test("times out with the owner named", async () => {
		const t = setup();
		try {
			const env = { COZYCLAY_STUDIO_LOCK: t.lock };
			const first = py(
				"import time; from studio_lock import StudioLock\nStudioLock().acquire(); print('held', flush=True); time.sleep(3)",
				env,
			);
			await first.stdout.getReader().read();
			const second = py(
				"from studio_lock import StudioLock\nStudioLock(timeout=0.5, poll=0.1).acquire()",
				env,
			);
			expect(await second.exited).not.toBe(0);
			const err = await new Response(second.stderr).text();
			expect(err).toContain("StudioLockTimeout");
			expect(err).toContain(`pid ${first.pid}`);
			first.kill();
			await first.exited;
		} finally {
			t.done();
		}
	});

	test("a killed owner (and a leftover dead pid) is taken over", async () => {
		const t = setup();
		try {
			const env = { COZYCLAY_STUDIO_LOCK: t.lock };
			const first = py(
				"import time; from studio_lock import StudioLock\nStudioLock().acquire(); print('held', flush=True); time.sleep(30)",
				env,
			);
			await first.stdout.getReader().read();
			first.kill(9);
			await first.exited;
			expect(readFileSync(t.lock, "utf8")).toContain(String(first.pid));
			const second = py(
				"from studio_lock import StudioLock\nl=StudioLock(timeout=5, poll=0.1); l.acquire(); print('ok'); l.release()",
				env,
			);
			expect(await second.exited).toBe(0);
			expect(await new Response(second.stderr).text()).toContain(
				`stale lock of pid ${first.pid}`,
			);
			writeFileSync(t.lock, "999999\nghost\n");
			const third = py(
				"from studio_lock import StudioLock\nStudioLock(timeout=5).acquire()",
				env,
			);
			expect(await third.exited).toBe(0);
		} finally {
			t.done();
		}
	});
});
