// The export tests that draw through the Electron page skip without Electron or the pinned ffmpeg, except under
// FISHCUT_E2E_REQUIRE=1 (the Proof's switch, scripts/proof/e2e/tools.ts): then a missing program fails the run, so a
// green run there means they really drew. Each file runs in its own `bun test` with Electron pointed at nothing.
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { locateElectron } from "../../desktop/electron/locations.ts";

const REPO = join(import.meta.dir, "../../..");
const FILES = [
	"apps/server/test/export-lut.test.ts",
	"apps/server/test/export-adjust-layer.test.ts",
	"apps/server/test/export-compound.test.ts",
	"apps/server/test/export-curves-wheels.test.ts",
	"apps/server/test/export-container-tag.test.ts",
];

// 5eb367961 (#947): only the shared desktop Electron install can satisfy a checkout's export runtime.
test("standalone checkouts resolve the same pinned install layout regardless of legacy Electron packages", () => {
	for (const shared of [false, true]) {
		for (const legacy of [false, true]) {
			const root = mkdtempSync(join(tmpdir(), "fishcut-electron-layout-"));
			try {
				for (const [path, present] of [
					["apps/desktop/electron/node_modules/electron", shared],
					["editor/node_modules/electron", legacy],
				] as const) {
					if (!present) continue;
					const dir = join(root, path);
					mkdirSync(join(dir, "dist"), { recursive: true });
					writeFileSync(join(dir, "path.txt"), "fake-electron");
					writeFileSync(join(dir, "dist", "fake-electron"), "");
				}
				const got = locateElectron(root, {} as NodeJS.ProcessEnv);
				expect(got.ok).toBe(shared);
				if (got.ok)
					expect(got.path).toBe(
						join(
							root,
							"apps/desktop/electron/node_modules/electron/dist/fake-electron",
						),
					);
			} finally {
				rmSync(root, { recursive: true, force: true });
			}
		}
	}
});

function runWithoutElectron(file: string, require: boolean) {
	const r = Bun.spawnSync([process.execPath, "test", file], {
		cwd: REPO,
		env: {
			...process.env,
			FISHCUT_ELECTRON: join(REPO, "no-such-electron"),
			FISHCUT_E2E_REQUIRE: require ? "1" : "",
		},
		stdout: "pipe",
		stderr: "pipe",
	});
	const out = `${r.stdout.toString()}${r.stderr.toString()}`;
	const skipped = Number(/^\s*(\d+) skip$/m.exec(out)?.[1] ?? 0);
	return { code: r.exitCode, skipped, out };
}

for (const file of FILES)
	test(`${file}: a missing Electron fails under FISHCUT_E2E_REQUIRE=1 and only skips without it`, () => {
		const required = runWithoutElectron(file, true);
		expect({ code: required.code === 0, skipped: required.skipped }).toEqual({
			code: false,
			skipped: 0,
		});
		const optional = runWithoutElectron(file, false);
		expect(optional.code).toBe(0);
		expect(optional.skipped).toBeGreaterThan(0);
	});
