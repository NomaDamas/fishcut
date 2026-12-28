import { afterAll, beforeAll, expect, test } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { ffmpegMissing } from "@fishcut/core/ffmpeg";
import { BUNDLED_TEMPLATES } from "@fishcut/core/templates";
import { Daemon } from "../src/daemon.ts";
import { findElectron } from "../src/export/electron.ts";
import { runProductionCli } from "../src/pi-production-cli.ts";
import type { Project } from "../src/project.ts";
import { installSkill } from "../src/skill-install.ts";
import { bindScene, captureRuntime } from "../src/skill-renderer/scene.ts";

const root = realpathSync(mkdtempSync("/tmp/fc-skill-render-"));
const dataDir = join(root, "data");
const name = "demo-science";
const model = "skill-renderer";
const source = `globalThis.fishcutRender=({canvas,scene,cut,frame})=>{
const c=canvas.getContext("2d");
c.fillStyle=scene.color;
c.fillRect(0,0,cut.width+frame,32);
}`;
const stage = {
	w: 64,
	h: 96,
	fps: 30,
	color: "red",
	cuts: [
		{ id: "one", width: 24, frames: 6, params: { tint: "coral" } },
		{ id: "two", width: 40, frames: 3 },
	],
} as const;
let daemon: Daemon;
let project: Project;
const invoke = (args: string[], local = true, target = project) =>
	runProductionCli(
		target,
		daemon.socketPath,
		args,
		undefined,
		undefined,
		undefined,
		local,
	);
const render = (params: object, local = true, target = project) =>
	invoke(
		["job", "visual3d.render", "--params", JSON.stringify(params), "--wait"],
		local,
		target,
	);
const renderer = join(dataDir, "skills", name, "scripts/renderer.js");
const scenePath = join(dataDir, "skills", name, "assets/scenes");
const screen = () =>
	project.doc.tracks.find((t) => t.id === "trk_screen")?.segments;
let supported = !ffmpegMissing();
try {
	findElectron();
} catch {
	supported = false;
}
if (!supported && process.env.FISHCUT_E2E_REQUIRE === "1")
	throw Error("Skill render test requires Electron and FFmpeg.");

beforeAll(async () => {
	const folder = join(root, name);
	const frame = BUNDLED_TEMPLATES.frames.find((f) => f.id === "fullscreen");
	const style = BUNDLED_TEMPLATES.styles.find((s) => s.id === "what-if");
	if (!frame || !style) throw Error("Missing fixtures");
	for (const path of [
		"assets/frames",
		"assets/styles",
		"assets/scenes",
		"scripts",
	])
		mkdirSync(join(folder, path), { recursive: true });
	mkdirSync(dataDir);
	writeFileSync(
		join(folder, "SKILL.md"),
		`---\nname: ${name}\ndescription: A test skill\n---\n`,
	);
	writeFileSync(
		join(folder, "assets/frames", `${name}.json`),
		JSON.stringify({ ...frame, id: name, default_style: style.id }),
	);
	writeFileSync(
		join(folder, "assets/styles", `${style.id}.json`),
		JSON.stringify({ ...style, frame: name }),
	);
	writeFileSync(join(folder, "assets/scenes/demo.json"), JSON.stringify(stage));
	writeFileSync(join(folder, "scripts/renderer.js"), source);
	installSkill(dataDir, folder, true, true);
	daemon = Daemon.launch({
		dataDir,
		socket: join(root, "s"),
		projectsRoot: join(root, "projects"),
		channelSync: { auto: false },
		gitSha: "fixture",
	});
	project = daemon.projects.open(join(root, "project"), {
		create: true,
		name: "demo",
	}).project;
	expect(await render({ model, scene: "demo" })).toMatchObject({
		ok: false,
		code: "bad_params",
	});
	const applied = await invoke([
		"apply",
		JSON.stringify({
			type: "frame.apply",
			params: { frame: name, style: style.id },
		}),
	]);
	expect(applied, JSON.stringify(applied)).toMatchObject({ ok: true });
	expect(project.doc.frame).toBe(name);
}, 20000);
afterAll(async () => {
	await daemon?.stop();
	rmSync(root, { recursive: true, force: true });
});

test("invalid inputs and remote requests are rejected before adding placeholders", async () => {
	const before = project.doc;
	expect(await render({ model, scene: "demo" }, false)).toMatchObject({
		ok: false,
		code: "production_cli_error",
	});
	for (const params of [
		{ model, scene: "../demo" },
		{ model, scene: "demo", cuts: "input.json" },
		{ model: "blocks-eevee", scene: "demo" },
		{ model: "blocks-eevee", cuts: "input.json", skill: name },
		{ model, scene: "demo", skill: "../demo" },
		{ model },
	])
		expect(await render(params)).toMatchObject({
			ok: false,
			code: "production_cli_error",
		});
	const bad = join(scenePath, "bad.json");
	for (const data of [
		{ h: 31 },
		{ modules: ["local"] },
		{ w: 65536 },
		{ fps: 65 },
		{ skill_renderer: { name } },
		{ cuts: [{ id: "a", frames: 7201 }] },
	]) {
		writeFileSync(bad, JSON.stringify({ ...stage, ...data }));
		expect(await render({ model, scene: "bad" })).toMatchObject({
			ok: false,
			code: "bad_cut",
		});
	}
	symlinkSync(bad, join(scenePath, "link.json"));
	expect(await render({ model, scene: "link" })).toMatchObject({
		ok: false,
		code: "not_found",
	});
	expect(project.doc).toEqual(before);
}, 30000);

test("authorization is rechecked between preparation and the cache, including for regeneration", async () => {
	const selection = { dataDir, name };
	const prepared = bindScene(selection, stage);
	const before = project.doc;
	expect(() =>
		bindScene(
			selection,
			{
				...prepared,
				skill_renderer: { name: "other", sha256: "a".repeat(64) },
			},
			true,
		),
	).toThrow("original skill");
	writeFileSync(renderer, `${source}\n`);
	try {
		expect(() => captureRuntime(dataDir, prepared)).toThrow("changed");
		expect(await render({ model, scene: "demo" })).toMatchObject({
			ok: false,
			code: "skill_renderer_denied",
		});
		expect(project.doc).toEqual(before);
	} finally {
		writeFileSync(renderer, source);
	}
}, 20000);

test.skipIf(!supported)(
	"local Pi renders scene cuts, regenerates one, and undoes without executing project scripts",
	async () => {
		const result = await render({ model, scene: "demo" });
		expect(result, JSON.stringify(result)).toMatchObject({
			ok: true,
			job: {
				status: "done",
				result: {
					track_id: "trk_screen",
					items: [
						{ id: "one", applied: true, duration_us: 200000 },
						{ id: "two", applied: true, duration_us: 100000 },
					],
				},
			},
		});
		const initial = screen();
		expect(initial).toHaveLength(2);
		const first = initial?.[0];
		if (!first) throw Error("Missing segment");
		const asset = project.doc.assets.find((a) => a.id === first.asset_id);
		expect(asset).toMatchObject({
			kind: "video",
			provenance: {
				provider: model,
				params: { model, stage3d: { skill_renderer: { name } } },
			},
		});
		expect(JSON.stringify(project.doc)).not.toContain("fishcutRender");
		const regen = [
			"job",
			"visual3d.regenerate_cut",
			"--params",
			JSON.stringify({ model, segment_id: first.id }),
			"--wait",
		];
		const next = await invoke(regen);
		expect(next, JSON.stringify(next)).toMatchObject({
			ok: true,
			job: { status: "done" },
		});
		expect(screen()?.[0]?.asset_id).not.toBe(first.asset_id);
		expect(
			project.doc.assets.find((a) => a.id === screen()?.[0]?.asset_id)
				?.provenance?.params?.cut,
		).toMatchObject({ params: { tint: "coral" } });
		expect(screen()?.[1]).toEqual(initial?.[1]);
		project.undo();
		expect(screen()).toEqual(initial);
		project.undo();
		expect(screen()).toHaveLength(0);
		writeFileSync(join(project.dir, "input.json"), JSON.stringify(stage));
		const custom = await render({ model, cuts: "input.json" });
		expect(custom, JSON.stringify(custom)).toMatchObject({
			ok: true,
			job: { status: "done" },
		});
		expect(screen()).toHaveLength(2);
	},
	60000,
);

test.skipIf(!supported)(
	"a video of another frame takes the scene on a track above and draws it again by the recorded skill",
	async () => {
		const other = daemon.projects.open(join(root, "other"), {
			create: true,
			name: "other",
		}).project;
		const applied = await invoke(
			[
				"apply",
				JSON.stringify({
					type: "frame.apply",
					params: { frame: "letterbox" },
				}),
			],
			true,
			other,
		);
		expect(applied, JSON.stringify(applied)).toMatchObject({ ok: true });
		const before = other.doc;
		// the video's own frame has no scenes, and an unknown skill draws nothing
		for (const skill of [undefined, "missing-skill"])
			expect(
				await render({ model, scene: "demo", skill }, true, other),
			).toMatchObject({ ok: false, code: "not_found" });
		expect(other.doc).toEqual(before);

		const result = await render(
			{ model, scene: "demo", skill: name },
			true,
			other,
		);
		expect(result, JSON.stringify(result)).toMatchObject({
			ok: true,
			job: { status: "done" },
		});
		const track = other.doc.tracks.find((t) => t.name === "3D");
		expect(track?.segments).toHaveLength(2);
		expect(
			other.doc.tracks.find((t) => t.id === "trk_screen")?.segments,
		).toHaveLength(0);
		const cut = track?.segments[0];
		if (!cut) throw Error("Missing segment");
		const again = await invoke(
			[
				"job",
				"visual3d.regenerate_cut",
				"--params",
				JSON.stringify({ model, segment_id: cut.id }),
				"--wait",
			],
			true,
			other,
		);
		expect(again, JSON.stringify(again)).toMatchObject({
			ok: true,
			job: { status: "done" },
		});
		expect(
			other.doc.tracks.find((t) => t.name === "3D")?.segments[0]?.asset_id,
		).not.toBe(cut.asset_id);
	},
	60000,
);
