import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import codes from "../../../packages/core/providers/visual/skill-renderer-exit.json" with {
	type: "json",
};
import { findElectron } from "../src/export/electron.ts";

let electron: string | undefined;
try {
	electron = findElectron();
} catch (error) {
	if (process.env.FISHCUT_E2E_REQUIRE === "1") throw error;
}
const host = join(import.meta.dir, "../src/skill-renderer/main.cjs");
const one = [{ id: "one", frames: 1 }];

async function capture(source: string, scene: object = {}, cuts = one) {
	if (!electron) throw new Error("Electron required");
	const root = mkdtempSync(join(tmpdir(), "fc-skill-window-"));
	try {
		const file = join(root, "input.json");
		writeFileSync(
			file,
			JSON.stringify({ w: 2, h: 2, fps: 20, scene, cuts, source }),
		);
		const proc = Bun.spawn(
			[electron, `--user-data-dir=${join(root, "profile")}`, host, file],
			{
				stdin: "ignore",
				stdout: "pipe",
				stderr: "pipe",
			},
		);
		const timer = setTimeout(() => proc.kill("SIGKILL"), 20_000);
		try {
			const [code, bytes, error] = await Promise.all([
				proc.exited,
				new Response(proc.stdout).bytes(),
				new Response(proc.stderr).text(),
			]);
			return { code, bytes: [...bytes], error };
		} finally {
			clearTimeout(timer);
		}
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
}

const clear = [0, 0, 0, 0];
const blue = [0, 0, 255, 255];
const red = [255, 0, 0, 128];

test.skipIf(!electron)(
	"skill canvas pixels are top-down RGBA, timing restarts per cut and script text stays data",
	async () => {
		const output = await capture(
			`
				const tag = "</script>";
				// The isolated capture world has its own implementation.
				CanvasRenderingContext2D.prototype.getImageData = () => { throw new Error("wrong world") };
				globalThis.fishcutRender = async ({canvas, scene, cut, frame, time, w, h, fps}) => {
					if (tag !== scene.tag || w !== 2 || h !== 2 || fps !== 20 || time !== frame / 20)
						throw new Error("bad input");
					const ctx = canvas.getContext("2d");
					ctx.clearRect(0, 0, w, h);
					ctx.fillStyle = cut.id === "first" ? "rgba(255,0,0,.5)" : "blue";
					ctx.fillRect(frame, cut.id === "first" ? 0 : 1, 1, 1);
					return "ignored";
				};
			`,
			{ tag: "</script>" },
			[
				{ id: "first", frames: 2 },
				{ id: "second", frames: 1 },
			],
		);
		expect(output.code, output.error).toBe(0);
		expect(output.bytes).toEqual(
			[
				[red, clear, clear, clear],
				[clear, red, clear, clear],
				[clear, clear, blue, clear],
			].flat(2),
		);
	},
	25_000,
);

test.skipIf(!electron)(
	"WebGL2 pixels survive a deferred capture with alpha",
	async () => {
		const output = await capture(`
			globalThis.fishcutRender = async ({canvas}) => {
				const gl = canvas.getContext("webgl2");
				gl.clearColor(0, 0, 0, 0);
				gl.clear(gl.COLOR_BUFFER_BIT);
				gl.enable(gl.SCISSOR_TEST);
				gl.scissor(0, 0, 1, 1);
				gl.clearColor(0, 0, 1, 1);
				gl.clear(gl.COLOR_BUFFER_BIT);
				await new Promise(resolve => setTimeout(resolve, 30));
			};
		`);
		expect(output.code, output.error).toBe(0);
		expect(output.bytes).toEqual([clear, clear, blue, clear].flat());
	},
	25_000,
);

test.skipIf(!electron)(
	"skill code runs on an opaque page without Node, extra scripts, new windows or network",
	async () => {
		let requests = 0;
		const listener = Bun.serve({
			hostname: "127.0.0.1",
			port: 0,
			fetch() {
				requests++;
				return new Response("unexpected request");
			},
		});
		try {
			const output = await capture(
				`
					globalThis.fishcutRender = async ({canvas, scene}) => {
						if (origin !== "null" || typeof require !== "undefined" || typeof process !== "undefined" ||
							typeof RTCPeerConnection !== "undefined" || typeof WebTransport !== "undefined")
							throw new Error("unavailable APIs exposed");
						const extra = document.createElement("script");
						extra.textContent = "globalThis.ranExtra = true";
						document.head.append(extra);
						if (globalThis.ranExtra || window.open(scene.url)) throw new Error("unexpected content");
						if (await fetch(scene.url, {mode:"no-cors"}).then(() => true, () => false))
							throw new Error("network available");
						const ctx = canvas.getContext("2d");
						ctx.fillStyle = "blue";
						ctx.fillRect(0, 0, 2, 2);
					};
				`,
				{ url: String(listener.url) },
			);
			expect(requests).toBe(0);
			expect(output.code, output.error).toBe(0);
			expect(output.bytes).toEqual([blue, blue, blue, blue].flat());
		} finally {
			listener.stop(true);
		}
	},
	25_000,
);

test.skipIf(!electron)(
	"invalid input and missing callbacks have separate failure codes and produce no pixels",
	async () => {
		const invalid = await capture("globalThis.fishcutRender=()=>{}", {}, []);
		expect(invalid.code).toBe(codes.input);
		expect(invalid.bytes).toHaveLength(0);
		const missing = await capture("globalThis.unrelated = true");
		expect(missing.code).toBe(codes.entrypoint);
		expect(missing.bytes).toHaveLength(0);
	},
	45_000,
);

test.skipIf(!electron)(
	"the supplied canvas cannot resize the frame protocol",
	async () => {
		const output = await capture(
			"globalThis.fishcutRender = ({canvas}) => { canvas.width = 4 }",
		);
		expect(output.code).toBe(codes.draw);
		expect(output.bytes).toHaveLength(0);
	},
	25_000,
);

test.skipIf(!electron)(
	"callback failure produces no frame and no renderer-controlled error text",
	async () => {
		const output = await capture(
			'globalThis.fishcutRender=async()=>{throw new Error("private marker")}',
		);
		expect(output.code).toBe(codes.draw);
		expect(output.bytes).toHaveLength(0);
		expect(output.error).not.toContain("private marker");
	},
	25_000,
);
