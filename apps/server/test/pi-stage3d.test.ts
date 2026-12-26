import { afterAll, beforeAll, expect, test } from "bun:test";
import {
	mkdtempSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { ffmpegMissing } from "@fishcut/core/ffmpeg";
import { Daemon } from "../src/daemon.ts";
import {
	productionCliHelp,
	runProductionCli,
} from "../src/pi-production-cli.ts";
import type { Project } from "../src/project.ts";

const root = realpathSync(mkdtempSync("/tmp/fc-pi-3d-"));
const prior = process.env.FISHCUT_PROVIDER_MODULES;
let daemon: Daemon;
let project: Project;
const local = (args: string[]) =>
	runProductionCli(
		project,
		daemon.socketPath,
		args,
		undefined,
		undefined,
		undefined,
		true,
	);
const run = (type: string, params: object) =>
	local(["job", type, "--params", JSON.stringify(params), "--wait"]);
const render = (cuts: string, model = "fake-stage3d-model") =>
	run("visual3d.render", { model, cuts });
beforeAll(() => {
	process.env.FISHCUT_PROVIDER_MODULES = join(
		import.meta.dir,
		"../../../packages/core/providers/test/fake-stage3d.ts",
	);
	daemon = Daemon.launch({
		dataDir: join(root, "data"),
		socket: join(root, "s"),
		projectsRoot: join(root, "projects"),
		channelSync: { auto: false },
		gitSha: "fixture",
	});
	project = daemon.projects.open(join(root, "project"), {
		create: true,
		name: "3D fixture",
	}).project;
	const stage = {
		w: 64,
		h: 96,
		fps: 30,
		cuts: [
			{ id: "cup", frames: 6, prop: "mug", stage: "void", motion: "present" },
		],
	};
	const content = JSON.stringify(stage);
	writeFileSync(
		join(project.dir, "modules.json"),
		JSON.stringify({ ...stage, modules: ["custom-kit"] }),
	);
	writeFileSync(join(project.dir, "cuts.json"), content);
	writeFileSync(join(root, "outside.json"), content);
	symlinkSync(join(root, "outside.json"), join(project.dir, "linked.json"));
});
afterAll(async () => {
	await daemon?.stop();
	if (prior === undefined) delete process.env.FISHCUT_PROVIDER_MODULES;
	else process.env.FISHCUT_PROVIDER_MODULES = prior;
	rmSync(root, { recursive: true, force: true });
});

test("3D is opt-in for Pi help and command parsing before any socket access", async () => {
	const absent = join(root, "no-daemon.sock");
	expect(productionCliHelp()).not.toContain("visual3d.");
	for (const args of [[], ["help"], ["--help"]]) {
		expect(await runProductionCli(project, absent, args)).toEqual({
			ok: true,
			help: productionCliHelp(),
		});
		expect(await local(args)).toEqual({
			ok: true,
			help: productionCliHelp(true),
		});
	}
	for (const [job, params] of [
		["visual3d.render", { cuts: "cuts.json" }],
		["visual3d.regenerate_cut", { segment_id: "s" }],
	] as const) {
		expect(productionCliHelp(true)).toContain(job);
		const data = JSON.stringify({ ...params, model: "fake-stage3d-model" });
		for (const opts of [
			["--params", data],
			[`--params=${data}`, "--wait"],
		]) {
			expect(
				await runProductionCli(project, absent, ["job", job, ...opts]),
			).toMatchObject({
				ok: false,
				code: "production_cli_error",
				message: expect.stringContaining("not available"),
			});
		}
	}
});

test("Pi rejects non-project paths, incompatible models and arbitrary cut fields before placing a placeholder", async () => {
	const original = project.doc;
	for (const path of [
		"../outside.json",
		join(root, "outside.json"),
		"https://example.org/cuts.json",
		"cuts.py",
	])
		expect(await render(path)).toMatchObject({
			ok: false,
			code: "production_cli_error",
		});
	expect(await render("modules.json")).toMatchObject({
		ok: false,
		code: "bad_cut",
	});
	expect(await render("linked.json")).toMatchObject({
		ok: false,
		code: "bad_params",
	});
	expect(await render("cuts.json", "unknown-model")).toMatchObject({
		ok: false,
		code: "production_cli_error",
	});
	expect(
		await run("visual3d.regenerate_cut", {
			segment_id: "s",
			model: "fake-stage3d-model",
			cut: { file: "outside.json" },
		}),
	).toMatchObject({ ok: false, code: "production_cli_error" });
	expect(project.doc).toEqual(original);
}, 20_000);

test.skipIf(ffmpegMissing() !== undefined)(
	"Pi gets a usable cut receipt, then switches the renderer of that segment through the daemon",
	async () => {
		const first = await render("cuts.json");
		expect(first, JSON.stringify(first)).toMatchObject({
			ok: true,
			job: {
				status: "done",
				result: {
					items: [
						{
							id: "cup",
							applied: true,
							duration_us: 200000,
						},
					],
				},
			},
		});
		const receipt = (
			first as {
				job: {
					id: string;
					result: { items: { asset_id: string; segment_id: string }[] };
				};
			}
		).job;
		const [cut] = receipt.result.items;
		if (!cut) throw new Error("missing cut receipt");
		expect(cut.segment_id).toMatch(/^seg_/);
		expect(cut.asset_id).toMatch(/^asset_/);
		const second = await run("visual3d.regenerate_cut", {
			segment_id: cut.segment_id,
			model: "fake-stage3d-alt-model",
			cut: { seed: 2 },
		});
		expect(second, JSON.stringify({ first, second })).toMatchObject({
			ok: true,
			job: { status: "done" },
		});
		const segment = project.doc.tracks
			.flatMap((t) => t.segments)
			.find((s) => s.id === cut.segment_id);
		expect(segment?.asset_id).not.toBe(cut.asset_id);
		const asset = project.doc.assets.find((a) => a.id === segment?.asset_id);
		expect(asset?.provenance).toMatchObject({
			provider: "fake-stage3d-alt",
			params: { model: "fake-stage3d-alt-model", cut: { seed: 2 } },
		});
		expect(second).toMatchObject({
			ok: true,
			job: {
				status: "done",
				result: {
					items: [
						{
							id: "cup",
							applied: true,
							asset_id: asset?.id,
							segment_id: cut.segment_id,
						},
					],
				},
			},
		});
		const restricted = (args: string[]) =>
			runProductionCli(project, daemon.socketPath, args);
		expect(await restricted(["jobs"])).toMatchObject({ ok: true, jobs: [] });
		for (const action of ["job-status", "job-cancel"]) {
			expect(await restricted([action, receipt.id])).toMatchObject({
				ok: false,
				code: "production_cli_error",
			});
		}
		const history = await local(["job-status", receipt.id]);
		expect(history).toMatchObject({
			ok: true,
			job: {
				status: "done",
				result: { total: 1, items: [{ id: "cup", applied: false }] },
			},
		});
		for (const reply of [first, second, history]) {
			expect(JSON.stringify(reply)).not.toContain(root);
			expect(JSON.stringify(reply)).not.toContain("media/3d/");
		}
	},
	30_000,
);
