// visual3d.overlap (#411, editor goal row 15) through the real daemon and CLI: the overlap check of a toon3d 3D
// stage file runs as a current job with no render and no document change. The kit's example passes; the same cut with
// Aiden placed under the desk fails with the desk and an Aiden part named; a bad request fails before any process.
// Needs node and a python3 of 3.11 or later (the check runs the 3D kit's cli.py, which runs the toon3d scene runner in
// packages/core/providers/visual/stage3d); skipped without them.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	cleanup,
	cli,
	REPO,
	type RunningDaemon,
	startDaemon,
	tempDir,
} from "./helpers.ts";

const EXAMPLE = join(
	REPO,
	"packages/core/providers/visual/stage3d/toon3d/kit/examples/vox-skit/cuts.json",
);
const python = Bun.which("python3");
const ready =
	Bun.which("node") !== null &&
	python !== null &&
	Bun.spawnSync([
		python,
		"-c",
		"import sys; sys.exit(0 if sys.version_info >= (3, 11) else 1)",
	]).exitCode === 0;
let root: string;
let daemon: RunningDaemon;
let project: string;

beforeAll(async () => {
	if (!ready) return;
	root = tempDir("fc-overlap.");
	daemon = await startDaemon(root);
	project = join(root, "short");
});

afterAll(async () => {
	await daemon?.stop();
	if (root) cleanup(root);
});

const run = (args: string[]) =>
	cli(daemon.dataDir, ["--project", project, ...args]);

async function check(params: object) {
	const started = await run([
		"job",
		"visual3d.overlap",
		"--params",
		JSON.stringify(params),
		"--json",
	]);
	expect(started.code).toBe(0);
	const done = await run([
		"job-status",
		started.json.job.id,
		"--wait",
		"--json",
	]);
	expect(done.json.job.status).toBe("done");
	return done.json.job.result;
}

describe.skipIf(!ready)("visual3d.overlap through the daemon", () => {
	test("the kit example passes, Aiden under the desk fails, the document does not change", async () => {
		expect(
			(await cli(daemon.dataDir, ["create", project, "--json"])).code,
		).toBe(0);
		mkdirSync(join(project, "3d"));
		const cuts = JSON.parse(readFileSync(EXAMPLE, "utf8"));
		writeFileSync(join(project, "3d/cuts.json"), JSON.stringify(cuts));
		const before = readFileSync(join(project, "document.json"), "utf8");

		const ok = await check({ cuts: "3d/cuts.json", step: 3 });
		expect(ok.ok).toBe(true);
		expect(ok.fails).toEqual([]);
		expect(ok.cuts.map((c: { cut: string }) => c.cut)).toEqual([
			"s1",
			"s2",
			"s3",
			"s4",
		]);
		expect(ok.cuts_file).toBe("3d/cuts.json");

		// the planted defect (packages/core/providers/visual/stage3d/tests/test_3d_kit_overlap.py): his chest and head go through the desk top
		const s1 = cuts.cuts.find((c: { id: string }) => c.id === "s1");
		const aiden = s1.actors.find((a: { id: string }) => a.id === "aiden");
		Object.assign(aiden.params.motion, {
			place: "",
			at_x: -0.2,
			at_y: 0.3,
			at_z: -0.9,
		});
		writeFileSync(join(project, "3d/desk.json"), JSON.stringify(cuts));
		const bad = await check({ cuts: "3d/desk.json", only: ["s1"], step: 5 });
		expect(bad.ok).toBe(false);
		expect(bad.cuts.map((c: { cut: string }) => c.cut)).toEqual(["s1"]);
		expect(
			bad.fails.some(
				(f: { cut: string; a: string; b: string }) =>
					f.cut === "s1" &&
					[f.a, f.b].includes("desk") &&
					`${f.a}${f.b}`.includes("aiden:"),
			),
		).toBe(true);

		// a check is not an edit
		expect(readFileSync(join(project, "document.json"), "utf8")).toBe(before);
		const shown = await run(["show", "--json"]);
		expect(shown.json.project.undo).toEqual([]);

		// refused before any process: a path out of the project, an unknown cut, a bad step
		for (const [params, text] of [
			[{ cuts: "../x.json" }, "portable path"],
			[{ cuts: "3d/cuts.json", only: ["s9"] }, "has no cut s9"],
			[{ cuts: "3d/cuts.json", step: 0 }, "positive integer"],
		] as const) {
			const refused = await run([
				"job",
				"visual3d.overlap",
				"--params",
				JSON.stringify(params),
				"--json",
			]);
			expect(refused.json.error.code).toBe("bad_params");
			expect(refused.json.error.message).toContain(text);
		}
	}, 120_000);

	// #2311: a project's own module (the cuts file's `modules`) is code from whoever made the project. The daemon's check
	// runs it in the kit's macOS sandbox (stage3d/toon3d/scene.sb): it still draws, but a write, a program and a
	// node:sqlite file all fail, so nothing lands next to it. Elsewhere the kit refuses project modules.
	test.skipIf(process.platform !== "darwin")(
		"a project module runs in the sandbox: the check passes and the module's writes do not land",
		async () => {
			const dir = join(project, "3d", "modules");
			const marks = ["fs.txt", "child.txt", "sqlite.db"].map((n) =>
				join(project, n),
			);
			const prop = join(dir, "props", "sign-board");
			const motion = join(dir, "motions", "place-at");
			mkdirSync(prop, { recursive: true });
			mkdirSync(motion, { recursive: true });
			const label = (en: string) => ({ ko: en, en });
			writeFileSync(
				join(prop, "module.json"),
				JSON.stringify({
					id: "sign-board",
					kind: "prop",
					name: label("Sign board"),
					description: label("A prop of the project's own"),
					size: { w: 0.4, d: 0.05, h: 0.3 },
					provides: ["set-piece"],
					params: {},
				}),
			);
			const host = "console.log.constructor('return process')()";
			writeFileSync(
				join(prop, "module.js"),
				[
					`const P = ${host};`,
					"const req = (n) => P.getBuiltinModule(n);",
					`try { req('node:fs').writeFileSync(${JSON.stringify(marks[0])}, 'x'); } catch {}`,
					`try { req('node:child_process').execFileSync('/usr/bin/touch', [${JSON.stringify(marks[1])}]); } catch {}`,
					`try { new (req('node:sqlite').DatabaseSync)(${JSON.stringify(marks[2])}).exec('create table t(x)'); } catch {}`,
					"function build(kit) {",
					"  const m = new kit.THREE.Mesh(new kit.THREE.BoxGeometry(0.4, 0.3, 0.05));",
					"  m.userData.collider = 'sign_board';",
					"  kit.scene.add(m);",
					"  return m;",
					"}",
				].join("\n"),
			);
			writeFileSync(
				join(motion, "module.json"),
				JSON.stringify({
					id: "place-at",
					kind: "motion",
					name: label("Placed"),
					description: label("Puts the prop at 2.5, 1.5"),
					params: {},
				}),
			);
			writeFileSync(
				join(motion, "module.js"),
				"function build(kit) {\n  const m = kit.spawn();\n  m.position.set(2.5, 1.2, 1.5);\n  return () => {};\n}\n",
			);
			const cuts = JSON.parse(readFileSync(EXAMPLE, "utf8"));
			cuts.modules = ["modules"];
			cuts.cuts[0].actors.push({
				id: "sign",
				prop: "sign-board",
				motion: "place-at",
			});
			writeFileSync(join(project, "3d/project.json"), JSON.stringify(cuts));
			const report = await check({
				cuts: "3d/project.json",
				only: [cuts.cuts[0].id],
				step: 6,
			});
			expect(report.ok).toBe(true);
			// the module ran: its prop is in the checked set
			expect(report.cuts[0].set).toContain("sign_board");
			expect(marks.filter((m) => existsSync(m))).toEqual([]);
		},
		120_000,
	);
});
