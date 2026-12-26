// Synthetic RGBA from a separate process, real pinned VP9 alpha encoding and decoding.
import { afterEach, expect, test } from "bun:test";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FFMPEG } from "../../ffmpeg/index.ts";
import { sha256FileSync } from "../../file-hash.ts";
import { CAPABILITIES } from "../capabilities.ts";
import { createDefaultProviders } from "../setup.ts";
import { probeClip } from "./clip-files.ts";
import type { SkillRendererProvider } from "./skill-renderer.ts";
import exits from "./skill-renderer-exit.json" with { type: "json" };
import type { Stage3dRequest } from "./types.ts";

const { catalog, registry } = createDefaultProviders();
const provider = registry.require<SkillRendererProvider>(
	"skill-renderer",
	CAPABILITIES.visualStage3d,
);
const dirs: string[] = [];
afterEach(() => {
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true });
});

function fixture(mode = "ok") {
	const model = catalog.get("skill-renderer");
	if (!model) throw new Error("skill renderer model is missing");
	const workDir = mkdtempSync(join(tmpdir(), "fc-skill-provider-"));
	dirs.push(workDir);
	const electron = join(workDir, "renderer");
	const entry = join(workDir, "entry.js");
	writeFileSync(
		electron,
		`#!/bin/sh
exec ${JSON.stringify(process.execPath)} "$2" "$3"
`,
		{ mode: 0o700 },
	);
	writeFileSync(
		entry,
		`
import {writeFileSync, readFileSync} from "node:fs";
const job=JSON.parse(readFileSync(process.argv[2],"utf8"));
if(process.env.FISHCUT_RENDERER_TEST_VAR || job.scene.skill_renderer || job.scene.cuts || job.scene.color!=="blue")process.exit(12);
writeFileSync(process.argv[2]+".pid",String(process.pid));
if(job.source==="hang")await Bun.sleep(60_000);
const exits=${JSON.stringify(exits)};
if(Object.hasOwn(exits,job.source))process.exit(exits[job.source]);
if(job.source==="fail"){console.error("private contents");process.exit(7)}
const data=Buffer.concat(job.cuts.map(c=>Buffer.alloc(job.w*job.h*4*c.frames,Buffer.from([c.red,20,32,c.alpha]))));
const reported=job.source==="short"?data.subarray(0,-1):job.source==="long"?Buffer.concat([data,Buffer.alloc(1)]):data;
await Bun.write(Bun.stdout,reported);
`,
	);
	const req: Stage3dRequest = {
		model,
		stage3d: {
			w: 64,
			h: 96,
			fps: 30,
			color: "blue",
			skill_renderer: { sha256: "metadata" },
			cuts: [
				{ id: "red", frames: 2, red: 210, alpha: 255 },
				{ id: "clear", frames: 3, red: 14, alpha: 0 },
			],
		},
		out: join(workDir, "out"),
		cacheDir: join(workDir, "cache"),
		skillRenderer: { electron, entry, source: mode },
	};
	return { workDir, req };
}

test("the local renderer preserves raw frame boundaries, alpha and private input", async () => {
	const { workDir, req } = fixture();
	const previous = process.env.FISHCUT_RENDERER_TEST_VAR;
	process.env.FISHCUT_RENDERER_TEST_VAR = "not for Electron";
	try {
		const { cuts } = await provider.renderStage3d(req, { workDir });
		expect(cuts.map((c) => [c.id, c.frames, c.duration_us])).toEqual([
			["red", 2, 66667],
			["clear", 3, 100000],
		]);
		expect(statSync(join(workDir, "renderer.json")).mode & 0o777).toBe(0o600);
		for (const cut of cuts) {
			expect(cut.sha256).toBe(sha256FileSync(cut.file));
			expect(cut.bytes).toBe(statSync(cut.file).size);
			expect(probeClip(cut.file, { stage3d: true })).toMatchObject({
				w: 64,
				h: 96,
				fps: 30,
				frames: cut.frames,
				alphaTag: true,
				audio: false,
			});
			const decoded = Bun.spawnSync([
				FFMPEG,
				"-v",
				"error",
				"-c:v",
				"libvpx-vp9",
				"-i",
				cut.file,
				"-f",
				"rawvideo",
				"-pix_fmt",
				"rgba",
				"pipe:1",
			]);
			expect(decoded.exitCode).toBe(0);
			expect(decoded.stdout.length).toBe(cut.frames * 64 * 96 * 4);
			if (cut.id === "red") {
				expect(decoded.stdout[0]).toBeGreaterThan(180);
				expect(decoded.stdout[3]).toBeGreaterThan(240);
			} else expect(decoded.stdout[3]).toBeLessThan(15);
		}
	} finally {
		if (previous === undefined) delete process.env.FISHCUT_RENDERER_TEST_VAR;
		else process.env.FISHCUT_RENDERER_TEST_VAR = previous;
	}
});
test("only selected cuts reach the renderer", async () => {
	const { workDir, req } = fixture();
	const result = await provider.renderStage3d(
		{ ...req, only: ["clear"] },
		{ workDir },
	);
	expect(result.cuts.map((c) => c.id)).toEqual(["clear"]);
	expect(existsSync(join(req.out, "red.webm"))).toBe(false);
	expect(
		JSON.parse(readFileSync(join(workDir, "renderer.json"), "utf8")).cuts,
	).toHaveLength(1);
});
test.each([
	["short", "ended before"],
	["long", "extra frame data"],
	["fail", "exited 7"],
	["input", "rejected the scene"],
	["entrypoint", "did not install fishcutRender"],
	["draw", "failed to draw"],
	["output", "lost its output stream"],
	["timeout", "timed out"],
])("rejects %s output", async (mode, why) => {
	const { workDir, req } = fixture(mode);
	await expect(provider.renderStage3d(req, { workDir })).rejects.toThrow(why);
});
test("encoder failure leaves existing output untouched", async () => {
	const { workDir, req } = fixture();
	mkdirSync(req.out);
	const previous = join(req.out, "red.webm");
	writeFileSync(previous, "existing");
	await expect(provider.renderStage3d(req, { workDir })).rejects.toThrow(
		/encod/i,
	);
	expect(readFileSync(previous, "utf8")).toBe("existing");
});
test("cancellation stops the renderer even while waiting for its first frame", async () => {
	const { workDir, req } = fixture("hang");
	const signal = new AbortController();
	const pending = provider.renderStage3d(req, {
		workDir,
		signal: signal.signal,
	});
	const trace = join(workDir, "renderer.json.pid");
	for (let i = 0; i < 200 && !existsSync(trace); i++) await Bun.sleep(10);
	signal.abort();
	await expect(pending).rejects.toThrow("cancelled");
	const pid = Number(readFileSync(trace, "utf8"));
	expect(() => process.kill(pid, 0)).toThrow();
});
