// VisualComposition: the root-composition outline, the shipped HyperFrames provider and model, and the program side
// (composition-cli.ts) run through the provider against a fake `hyperframes` binary named by a copy of the real
// runtime file (hyperframes/runtime.json): test/fake-hyperframes-bin.sh records its argv, environment and
// folder, prints `@hf-progress` lines, writes `.hyperframes/` next to what it renders (as the real CLI does) and
// encodes a small clip with ffmpeg. The real binary runs in scripts/proof/heavy/hf-render-smoke.sh.
import { afterAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { CAPABILITIES } from "../capabilities.ts";
import type { ModelEntry } from "../catalog.ts";
import { ProviderError } from "../provider.ts";
import { createDefaultProviders } from "../setup.ts";
import { fakeHyperFramesRuntime } from "../test/fake-hyperframes.ts";
import { assertNoLinks } from "./clip-files.ts";
import { compositionOutline } from "./composition.ts";
import {
	GSAP_PIN,
	HYPERFRAMES_INSTALL_HINT,
	HYPERFRAMES_RUNTIME,
	HyperFramesProvider,
	hyperframesAddonDir,
	hyperframesMissing,
	pinnedGsap,
	readRuntime,
	runtimeEnv,
} from "./hyperframes.ts";

const dirs: string[] = [];
const require = createRequire(import.meta.url);
const temp = () => {
	const d = mkdtempSync(join(tmpdir(), "fc-composition."));
	dirs.push(d);
	return d;
};
afterAll(() => {
	delete process.env.FISHCUT_FAKE_HF_CALLS;
	for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

const PAGE = `<!doctype html><html><body>
<div id="root" data-composition-id="main" data-start="0" data-duration="0.2" data-width="64" data-height="96"></div>
</body></html>`;

/** A copy of the real runtime file whose `bin` names the fake; the fake logs its calls to the returned file. */
function fakeRuntime(): { runtime: string; calls: string } {
	const root = temp();
	const calls = join(root, "calls.jsonl");
	process.env.FISHCUT_FAKE_HF_CALLS = calls;
	return { runtime: fakeHyperFramesRuntime(root), calls };
}

function composition(page = PAGE): string {
	const dir = join(temp(), "hf");
	mkdirSync(join(dir, "src"), { recursive: true });
	writeFileSync(join(dir, "index.html"), page);
	writeFileSync(join(dir, "src", "main.js"), "window.x = 1;\n");
	return dir;
}

function model(params: Record<string, string>): ModelEntry {
	const shipped = createDefaultProviders().catalog.get("hyperframes");
	if (!shipped) throw new Error("no shipped hyperframes model");
	return { ...shipped, params: { ...shipped.params, ...params } };
}

function calls(file: string) {
	return readFileSync(file, "utf8")
		.trim()
		.split("\n")
		.map(
			(l) =>
				JSON.parse(l) as {
					argv: string[];
					pwd: string;
					telemetry?: string;
					skills?: string;
					gemini?: string;
				},
		);
}

describe("composition outline", () => {
	test("reads the root composition", () => {
		expect(compositionOutline(PAGE)).toEqual({
			id: "main",
			w: 64,
			h: 96,
			fps: 30,
			duration_us: 200_000,
		});
		expect(
			compositionOutline(
				`<div data-fps="60" data-composition-id='x' data-width="10" data-height="20" data-duration="1.5">`,
			),
		).toEqual({ id: "x", w: 10, h: 20, fps: 60, duration_us: 1_500_000 });
	});

	test.each([
		["<div></div>", "no element with data-composition-id"],
		[
			'<div data-composition-id="" data-width="1" data-height="1" data-duration="1">',
			"empty",
		],
		[
			'<div data-composition-id="m" data-height="1" data-duration="1">',
			"no data-width",
		],
		[
			'<div data-composition-id="m" data-width="1" data-height="1" data-duration="0">',
			"positive",
		],
		[
			'<div data-composition-id="m" data-width="1.5" data-height="1" data-duration="1">',
			"whole pixels",
		],
	])("refuses %s", (html, message) => {
		expect(() => compositionOutline(html)).toThrow(message);
	});
});

describe("shipped provider", () => {
	test("hyperframes serves the default visual_composition model", () => {
		const set = createDefaultProviders();
		const m = set.catalog.pick(CAPABILITIES.visualComposition, "ko");
		expect(m?.id).toBe("hyperframes");
		expect(m?.params).toEqual({ browser_gpu: "software", quality: "delivery" });
		expect(
			set.registry.require(m?.served_by ?? "", CAPABILITIES.visualComposition),
		).toBeInstanceOf(HyperFramesProvider);
	});

	test("the runtime file turns telemetry and skill checks off and drops GEMINI_API_KEY", () => {
		const runtime = readRuntime(HYPERFRAMES_RUNTIME);
		expect(runtime.env).toEqual({
			HYPERFRAMES_NO_TELEMETRY: "1",
			HYPERFRAMES_SKIP_SKILLS: "1",
		});
		const env = runtimeEnv(runtime, {
			PATH: "/bin",
			GEMINI_API_KEY: "secret",
			HYPERFRAMES_NO_TELEMETRY: "0",
		});
		expect(env.GEMINI_API_KEY).toBeUndefined();
		expect(env.HYPERFRAMES_NO_TELEMETRY).toBe("1");
		expect(env.PATH).toBe("/bin");
		// `fishcut hf` (apps/cli/src/hf.ts) runs the binary with this same runtimeEnv; apps/cli/test/hf.test.ts reads
		// what its binary gets
	});
});

describe("composition-cli.ts against a fake binary", () => {
	test("renders an mp4 through the runtime file and leaves the composition folder alone", async () => {
		const { runtime, calls: log } = fakeRuntime();
		const dir = composition();
		const out = join(temp(), "clips", "main.mp4");
		const progress: number[] = [];
		const before = process.env.GEMINI_API_KEY;
		process.env.GEMINI_API_KEY = "must-not-reach-hyperframes";
		let clip: Awaited<ReturnType<HyperFramesProvider["renderComposition"]>>;
		try {
			clip = await new HyperFramesProvider({ runtime }).renderComposition(
				{ model: model({}), dir, alpha: false, out },
				{ workDir: temp(), progress: (f) => progress.push(f) },
			);
		} finally {
			if (before === undefined) delete process.env.GEMINI_API_KEY;
			else process.env.GEMINI_API_KEY = before;
		}
		const [call] = calls(log);
		expect(call?.argv[0]).toBe("render");
		expect(call?.argv[1]).not.toBe(dir);
		expect(realpathSync(call?.pwd ?? "")).toBe(
			realpathSync(call?.argv[1] ?? ""),
		);
		expect(call?.argv.slice(2, -2)).toEqual([
			"-o",
			out,
			"--quality",
			"delivery",
			"--workers",
			"1",
			"--no-experimental-fast-capture",
			"--no-browser-gpu",
		]);
		expect(call?.argv.slice(-2)).toEqual(["--format", "mp4"]);
		expect(call?.telemetry).toBe("1");
		expect(call?.skills).toBe("1");
		expect(call?.gemini).toBeNull();
		// the copy has the composition's files; the person's folder got no .hyperframes/
		expect(readdirSync(dir).sort()).toEqual(["index.html", "src"]);
		expect(
			readFileSync(join(call?.argv[1] ?? "", "src", "main.js"), "utf8"),
		).toBe("window.x = 1;\n");
		expect(clip).toMatchObject({
			file: out,
			frames: 6,
			fps: 30,
			w: 64,
			h: 96,
			duration_us: 200_000,
			alpha: false,
			has_audio: false,
			browser_gpu: "software",
			sha256: createHash("sha256").update(readFileSync(out)).digest("hex"),
		});
		expect(clip.recipe).toMatch(/^[0-9a-f]{64}$/);
		expect(progress.some((f) => f > 0.4 && f < 0.6)).toBe(true);
		expect(progress.at(-1)).toBe(1);
	});

	test("alpha gives a VP9 alpha WebM; the hardware GPU mode passes --browser-gpu; a changed file changes the recipe", async () => {
		const { runtime, calls: log } = fakeRuntime();
		const dir = composition();
		const provider = new HyperFramesProvider({ runtime });
		const out = join(temp(), "main.webm");
		const a = await provider.renderComposition(
			{ model: model({ browser_gpu: "hardware" }), dir, alpha: true, out },
			{ workDir: temp() },
		);
		expect(a.alpha).toBe(true);
		expect(a.browser_gpu).toBe("hardware");
		const argv = calls(log)[0]?.argv ?? [];
		expect(argv).toContain("--browser-gpu");
		expect(argv).not.toContain("--no-browser-gpu");
		expect(argv.slice(-2)).toEqual(["--format", "webm"]);
		writeFileSync(join(dir, "src", "main.js"), "window.x = 2;\n");
		const b = await provider.renderComposition(
			{ model: model({ browser_gpu: "hardware" }), dir, alpha: true, out },
			{ workDir: temp() },
		);
		expect(b.recipe).not.toBe(a.recipe);
	});

	test.each([
		[{ entry: "../index.html" }, "leaves the composition folder"],
		[{ entry: "-rf" }, "looks like an option"],
		[{ entry: "missing.html" }, "does not exist"],
		[{ params: { browser_gpu: "auto" } }, "browser_gpu must be"],
		[{ out: "relative.mp4" }, "absolute .mp4"],
		[{ page: "<div></div>" }, "no element with data-composition-id"],
	])("refuses %j before it runs the binary", async (bad, message) => {
		const { runtime, calls: log } = fakeRuntime();
		const b = bad as {
			entry?: string;
			params?: Record<string, string>;
			out?: string;
			page?: string;
		};
		const dir = composition(b.page);
		const provider = new HyperFramesProvider({ runtime });
		const run = provider.renderComposition(
			{
				model: model(b.params ?? {}),
				dir,
				alpha: false,
				out: b.out ?? join(temp(), "x.mp4"),
				...(b.entry ? { entry: b.entry } : {}),
			},
			{ workDir: temp() },
		);
		await expect(run).rejects.toBeInstanceOf(ProviderError);
		await expect(run).rejects.toThrow(message);
		expect(existsSync(log)).toBe(false);
	});

	test("a link to a file inside the folder is copied as that file (control)", async () => {
		const { runtime, calls: log } = fakeRuntime();
		const dir = composition();
		symlinkSync("main.js", join(dir, "src", "alias.js"));
		await new HyperFramesProvider({ runtime }).renderComposition(
			{ model: model({}), dir, alpha: false, out: join(temp(), "x.mp4") },
			{ workDir: temp() },
		);
		const copy = calls(log)[0]?.argv[1] ?? "";
		expect(readFileSync(join(copy, "src", "alias.js"), "utf8")).toBe(
			"window.x = 1;\n",
		);
	});

	test.each([
		["file outside", "outside the composition folder"],
		["folder", "symbolic link to a folder"],
		["entry outside", "resolves outside the composition folder"],
	])(
		"refuses a symbolic link to a %s before it copies or runs anything",
		async (kind, message) => {
			const { runtime, calls: log } = fakeRuntime();
			const secret = join(temp(), "secret.txt");
			writeFileSync(secret, "not for the render\n");
			const dir = composition();
			let entry: string | undefined;
			if (kind === "file outside")
				symlinkSync(secret, join(dir, "src", "leak.txt"));
			if (kind === "folder")
				symlinkSync(join(dir, "src"), join(dir, "srclink"));
			if (kind === "entry outside") {
				const page = join(temp(), "page.html");
				writeFileSync(page, PAGE);
				symlinkSync(page, join(dir, "linked.html"));
				entry = "linked.html";
			}
			const work = temp();
			const run = new HyperFramesProvider({ runtime }).renderComposition(
				{
					model: model({}),
					dir,
					alpha: false,
					out: join(temp(), "x.mp4"),
					...(entry ? { entry } : {}),
				},
				{ workDir: work },
			);
			await expect(run).rejects.toThrow(message);
			expect(existsSync(log)).toBe(false);
			expect(existsSync(join(work, "composition"))).toBe(false);
		},
	);

	test("the render copy is checked for links after the copy (control: none)", () => {
		const copy = composition();
		expect(() => assertNoLinks(copy)).not.toThrow();
		symlinkSync(join(temp(), "elsewhere"), join(copy, "src", "late.js"));
		expect(() => assertNoLinks(copy)).toThrow("not a regular file");
	});

	test("a missing binary is reported, not run", async () => {
		const root = temp();
		const runtime = join(root, "runtime.json");
		writeFileSync(
			runtime,
			JSON.stringify({
				...readRuntime(HYPERFRAMES_RUNTIME),
				bin: "node_modules/.bin/hyperframes",
			}),
		);
		const provider = new HyperFramesProvider({ runtime });
		expect((await provider.available()).ok).toBe(false);
		await expect(
			provider.renderComposition(
				{
					model: model({}),
					dir: composition(),
					alpha: false,
					out: join(temp(), "x.mp4"),
				},
				{ workDir: temp() },
			),
		).rejects.toThrow("not installed");
	});

	test("the provider-pinned HyperFrames GSAP is found by exact version and verified bytes", () => {
		const work = temp();
		const runtime = join(work, "runtime.json");
		writeFileSync(runtime, "{}");
		const bytes = Buffer.from("verified test GSAP");
		const pin = {
			...GSAP_PIN,
			sha256: createHash("sha256").update(bytes).digest("hex"),
		};
		const correct = join(
			work,
			`node_modules/hyperframes/dist/vendor/npm/gsap@${pin.version}/dist/gsap.min.js`,
		);
		const old = join(
			work,
			"node_modules/hyperframes/dist/vendor/npm/gsap@3.14.2/dist/gsap.min.js",
		);
		mkdirSync(dirname(old), { recursive: true });
		writeFileSync(old, bytes);
		expect(pinnedGsap(runtime, pin)).toBeNull();
		mkdirSync(dirname(correct), { recursive: true });
		writeFileSync(correct, bytes);
		expect(pinnedGsap(runtime, pin)).toBe(correct);
		writeFileSync(correct, "wrong bytes");
		expect(pinnedGsap(runtime, pin)).toBeNull();
	});

	test("the root GSAP package bytes match the shared provider pin", () => {
		const installed = require.resolve("gsap/dist/gsap.min.js");
		expect(
			createHash("sha256").update(readFileSync(installed)).digest("hex"),
		).toBe(GSAP_PIN.sha256);
	});

	test.skipIf(
		!existsSync(
			join(
				dirname(HYPERFRAMES_RUNTIME),
				"node_modules/hyperframes/package.json",
			),
		),
	)("the installed HyperFrames contains the pinned GSAP file", () =>
		expect(pinnedGsap(HYPERFRAMES_RUNTIME)).toBeTruthy(),
	);

	test("the selected runtime parts and installed parts determine readiness", () => {
		const parts = ["bin", "gsap"] as const;
		const gsapBytes = Buffer.from("readiness GSAP");
		const testPin = {
			...GSAP_PIN,
			sha256: createHash("sha256").update(gsapBytes).digest("hex"),
		};
		for (let mask = 0; mask < 4; mask++) {
			const root = temp();
			const runtime = join(root, "runtime.json");
			writeFileSync(
				runtime,
				JSON.stringify({ ...readRuntime(HYPERFRAMES_RUNTIME), bin: "bin/hf" }),
			);
			if (mask & 1) {
				mkdirSync(join(root, "bin"), { recursive: true });
				writeFileSync(join(root, "bin/hf"), "");
			}
			if (mask & 2) {
				const dir = join(
					root,
					`node_modules/hyperframes/dist/vendor/npm/gsap@${testPin.version}/dist`,
				);
				mkdirSync(dir, { recursive: true });
				writeFileSync(join(dir, "gsap.min.js"), gsapBytes);
			}
			for (let requested = 1; requested < 4; requested++) {
				const needed = parts.filter((_, i) => requested & (1 << i));
				expect(
					hyperframesMissing(runtime, needed, testPin) === null,
					JSON.stringify({ mask, requested }),
				).toBe((mask & requested) === requested);
			}
		}
	});

	test("the install check names the folder, the missing part and the install command in one line", () => {
		const root = temp();
		const gsapBytes = Buffer.from("readiness GSAP");
		const testPin = {
			...GSAP_PIN,
			sha256: createHash("sha256").update(gsapBytes).digest("hex"),
		};
		const runtime = join(root, "runtime.json");
		writeFileSync(
			runtime,
			JSON.stringify({ ...readRuntime(HYPERFRAMES_RUNTIME), bin: "bin/hf" }),
		);
		const line = hyperframesMissing(runtime, ["bin", "gsap"], testPin);
		expect(line).toBe(
			`the pinned HyperFrames is not installed in ${root} (no bin/hf); install it once with \`${HYPERFRAMES_INSTALL_HINT}\``,
		);
		expect(line).not.toContain("\n");
		mkdirSync(join(root, "bin"));
		writeFileSync(join(root, "bin/hf"), "");
		// the binary alone serves a render; a composition start also needs the GSAP file the install ships
		expect(hyperframesMissing(runtime, ["bin"])).toBeNull();
		expect(hyperframesMissing(runtime, ["bin", "gsap"], testPin)).toContain(
			`(no node_modules/hyperframes/dist/vendor/npm/gsap@${testPin.version}/dist/gsap.min.js (sha256 ${testPin.sha256}))`,
		);
		const gsap = join(
			root,
			`node_modules/hyperframes/dist/vendor/npm/gsap@${testPin.version}/dist`,
		);
		mkdirSync(gsap, { recursive: true });
		writeFileSync(join(gsap, "gsap.min.js"), gsapBytes);
		expect(hyperframesMissing(runtime, ["bin", "gsap"], testPin)).toBeNull();
		writeFileSync(join(gsap, "gsap.min.js"), "wrong bytes");
		expect(
			hyperframesMissing(runtime, ["bin", "gsap"], testPin),
		).not.toBeNull();
		expect(hyperframesMissing(join(root, "none.json"))).toBe(
			`no HyperFrames runtime file ${join(root, "none.json")}`,
		);
		// the shipped runtime file names the data folder's addon, where `fishcut addons install hyperframes` puts it
		const shipped = hyperframesMissing();
		if (shipped)
			expect(shipped).toStartWith(
				`the pinned HyperFrames is not installed in ${hyperframesAddonDir()} (`,
			);
	});
});
