// checkStage3dOverlap (#411, #2281): it runs the 3D kit's cli.py with python3 from PATH, the way the EEVEE path of
// stage3d-cli.ts does, so it needs no ./fishcut (fishcut.app has none). A fake python3 shows what the kit gets and what
// each exit means; the real kit runs when a python3 of 3.11 or later and node are on PATH. The daemon job is
// apps/cli/test/stage3d-overlap.e2e.test.ts.
import { afterAll, describe, expect, test } from "bun:test";
import {
	chmodSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { ProviderError } from "../provider.ts";
import { checkStage3dOverlap } from "./stage3d-overlap.ts";

const roots: string[] = [];
afterAll(() => {
	for (const r of roots) rmSync(r, { recursive: true, force: true });
});
function root(): string {
	const r = realpathSync(mkdtempSync(join(tmpdir(), "fc-overlap.")));
	roots.push(r);
	return r;
}

/** A python3 stand-in: writes its argv and folder to $FAKE_PY_OUT, prints $FAKE_PY_STDOUT and $FAKE_PY_STDERR, exits $FAKE_PY_EXIT. */
const FAKE = `#!/usr/bin/env bun
import { writeFileSync } from "node:fs";
const e = process.env;
writeFileSync(e.FAKE_PY_OUT, JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd() }));
process.stdout.write(e.FAKE_PY_STDOUT ?? "");
process.stderr.write(e.FAKE_PY_STDERR ?? "");
process.exit(Number(e.FAKE_PY_EXIT ?? 0));
`;

function fake(r: string, extra: Record<string, string>) {
	const bin = join(r, "bin");
	mkdirSync(bin, { recursive: true });
	writeFileSync(join(bin, "python3"), FAKE);
	chmodSync(join(bin, "python3"), 0o755);
	return {
		PATH: `${bin}:${dirname(process.execPath)}`,
		FAKE_PY_OUT: join(r, "call.json"),
		...extra,
	};
}

function cutsFile(r: string): string {
	const file = join(r, "project", "3d", "cuts.json");
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, "{}");
	return file;
}

async function errorOf(p: Promise<unknown>): Promise<ProviderError> {
	try {
		await p;
	} catch (error) {
		if (error instanceof ProviderError) return error;
		throw error;
	}
	throw new Error("no error");
}

describe("checkStage3dOverlap", () => {
	test("runs python3 from PATH on the kit's cli.py next to the cuts file and reads its report", async () => {
		const r = root();
		const file = cutsFile(r);
		const fail = {
			cut: "s1",
			a: "desk",
			b: "aiden:head",
			worst: 0.2,
			worst_frame: 4,
			first: 2,
			last: 9,
			frames: 8,
		};
		const report = await checkStage3dOverlap(
			{ file, only: ["s1"], step: 3 },
			{
				env: fake(r, {
					FAKE_PY_EXIT: "1",
					FAKE_PY_STDOUT: JSON.stringify({
						fails: [fail],
						cuts: [{ cut: "s1" }],
					}),
				}),
			},
		);
		expect(report).toEqual({ ok: false, fails: [fail], cuts: [{ cut: "s1" }] });
		const call = JSON.parse(readFileSync(join(r, "call.json"), "utf8"));
		expect(call.argv[0]).toEndWith("/stage3d/kit/cli.py");
		expect(call.argv.slice(1)).toEqual([
			"overlap",
			file,
			"--json",
			"--step",
			"3",
			"--only",
			"s1",
		]);
		expect(call.cwd).toBe(dirname(file));
	});

	test("without python3 on PATH it fails as tool_missing and says what to install", async () => {
		const r = root();
		const empty = join(r, "empty");
		mkdirSync(empty);
		const e = await errorOf(
			checkStage3dOverlap({ file: cutsFile(r) }, { env: { PATH: empty } }),
		);
		expect(e.code).toBe("tool_missing");
		expect(e.message).toContain("python3 is not on PATH");
		expect(e.message).toContain("stage3d/kit/cli.py");
		expect(e.message).toContain("Python 3.11 or later");
	});

	test("a check that could not run, or printed no report, names what the kit said", async () => {
		const r = root();
		const file = cutsFile(r);
		const notRun = await errorOf(
			checkStage3dOverlap(
				{ file },
				{
					env: fake(r, {
						FAKE_PY_EXIT: "2",
						FAKE_PY_STDERR:
							"node is not on PATH: the scene checks run the cut's modules in Node\n",
					}),
				},
			),
		);
		expect(notRun.code).toBe("overlap_failed");
		expect(notRun.message).toContain("did not run (exit 2)");
		expect(notRun.message).toContain("node is not on PATH");
		// an older python3: the kit stops before reading anything (exit 1, no report)
		const older = await errorOf(
			checkStage3dOverlap(
				{ file },
				{
					env: fake(r, {
						FAKE_PY_EXIT: "1",
						FAKE_PY_STDERR: "fishcut 3d needs Python 3.11 or later\n",
					}),
				},
			),
		);
		expect(older.code).toBe("overlap_failed");
		expect(older.message).toContain("fishcut 3d needs Python 3.11 or later");
	});
});

const python = Bun.which("python3");
const ready =
	Bun.which("node") !== null &&
	python !== null &&
	Bun.spawnSync([
		python,
		"-c",
		"import sys; sys.exit(0 if sys.version_info >= (3, 11) else 1)",
	]).exitCode === 0;

test.skipIf(!ready)(
	"the real kit finds nothing overlapping in its vox-skit example",
	async () => {
		const example = join(
			import.meta.dir,
			"stage3d/toon3d/kit/examples/vox-skit/cuts.json",
		);
		const report = await checkStage3dOverlap({
			file: example,
			only: ["s1"],
			step: 5,
		});
		expect(report.ok).toBe(true);
		expect(report.cuts.map((c) => c.cut)).toEqual(["s1"]);
	},
	60_000,
);
