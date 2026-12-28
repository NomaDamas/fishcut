import { afterEach, expect, test } from "bun:test";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { CAPABILITIES } from "../capabilities.ts";
import type { ModelEntry } from "../catalog.ts";
import { StableAudioProvider } from "./stable-audio.ts";
import rules from "./stable-audio-runtime.json" with { type: "json" };

const temps: string[] = [];
afterEach(() => {
	for (const dir of temps.splice(0))
		rmSync(dir, { recursive: true, force: true });
});
function fixture() {
	const root = mkdtempSync(join(tmpdir(), "fishcut-sa3-test-"));
	temps.push(root);
	for (const f of [...rules.scripts, ...rules.weights]) {
		mkdirSync(dirname(join(root, f)), { recursive: true });
		writeFileSync(join(root, f), "fixture");
	}
	writeFileSync(
		join(root, "scripts/weights.py"),
		'def ensure_local(name):\n    raise RuntimeError("DOWNLOAD ATTEMPT")\n',
	);
	writeFileSync(
		join(root, "scripts/sa3_mlx.py"),
		`import argparse,json,os,time,wave
from pathlib import Path
from weights import ensure_local
p=argparse.ArgumentParser()
for name in ['prompt','dit','decoder','seconds','seed','steps','cfg','out']: p.add_argument('--'+name)
a=p.parse_args()
assert os.environ['HF_HUB_OFFLINE']=='1'
assert os.environ['TRANSFORMERS_OFFLINE']=='1'
assert ensure_local('models/mlx/dit_medium_f16.npz').is_file()
if 'unknown-weight' in a.prompt: ensure_local('models/mlx/not-installed.npz')
if 'wait-for-cancel' in a.prompt:
 Path(a.out+'.pid').write_text(str(os.getpid()))
 while True: time.sleep(1)
Path(a.out+'.args').write_text(json.dumps(vars(a)))
with wave.open(a.out,'wb') as w:
 w.setnchannels(2);w.setsampwidth(2);w.setframerate(44100)
 w.writeframes(b'\\x01\\x00\\x01\\x00'*int(float(a.seconds)*44100))
if 'corrupt-output' in a.prompt: Path(a.out).write_bytes(b'notwav')
`,
	);
	const python = Bun.which("python3");
	if (!python) throw new Error("python3 required");
	const provider = new StableAudioProvider({
		env: {
			FISHCUT_STABLE_AUDIO_HOME: root,
			FISHCUT_STABLE_AUDIO_PYTHON: python,
		},
	});
	return { root, provider, python };
}
function model(kind: "music" | "sfx"): ModelEntry {
	return {
		id: `sa3-${kind}`,
		label: "SA3",
		served_by: "stable-audio-3",
		capability:
			kind === "music"
				? CAPABILITIES.musicGeneration
				: CAPABILITIES.soundEffectGeneration,
		languages: ["en"],
		default_for: [],
		params: {
			audio_type: kind,
			discovery_options: { duration_seconds: 0.5, seed: 12 },
		},
	};
}

test("both audio types use installed CLI, exact bin WAV output and typed prompts", async () => {
	const { root, provider } = fixture();
	for (const kind of ["music", "sfx"] as const) {
		const out = join(root, `${kind}.bin`);
		const result = await provider.generate(
			{ model: model(kind), prompt: "a soft sound", out },
			{ workDir: root },
		);
		expect(result.path).toBe(out);
		expect(readFileSync(out).subarray(0, 4).toString()).toBe("RIFF");
		const args = JSON.parse(readFileSync(`${out}.args`, "utf8"));
		expect(args.prompt).toBe(`${rules.types[kind].prefix}a soft sound`);
		expect(args.dit).toBe("medium");
		expect(args.decoder).toBe("same-l");
		expect(result.generation_params).toMatchObject({
			audio_type: kind,
			duration_seconds: 0.5,
			seed: 12,
			steps: 8,
			cfg: 1,
		});
	}
});

test("selected installation persists python/runtime and no longer depends on environment", async () => {
	const { root, provider, python } = fixture();
	const selected = provider.inspectModel(model("music"), root);
	expect(selected.availability).toBe("installed");
	expect(selected.entry?.params.local_python).toBe(python);
	if (!selected.entry) throw new Error("missing entry");
	const clean = new StableAudioProvider({ env: {} });
	const discovered = await clean.discover({
		models: [selected.entry],
		config: { model_paths: {} },
		signal: new AbortController().signal,
	});
	expect(discovered.tools).toBe("available");
	await clean.generate(
		{
			model: selected.entry,
			prompt: "a sound",
			out: join(root, "persisted.bin"),
		},
		{ workDir: root },
	);
});

test("no folder named: nothing is looked for, the model is missing and generating refuses", async () => {
	const { root } = fixture();
	const provider = new StableAudioProvider({ env: {} });
	expect(await provider.available()).toMatchObject({ ok: false });
	const found = provider.inspectModel(model("music"));
	expect(found.availability).toBe("missing");
	expect(found.entry?.params).toEqual(model("music").params);
	await expect(
		provider.generate(
			{ model: model("music"), prompt: "x", out: join(root, "none.bin") },
			{ workDir: root },
		),
	).rejects.toMatchObject({ code: "model_missing" });
});

test("missing weights and invalid options refuse before running; unknown lazy download cannot run", async () => {
	const { root, provider } = fixture();
	await expect(
		provider.generate(
			{
				model: {
					...model("music"),
					params: {
						...model("music").params,
						discovery_options: { duration_seconds: NaN },
					},
				},
				prompt: "x",
				out: join(root, "bad.bin"),
			},
			{ workDir: root },
		),
	).rejects.toMatchObject({ code: "bad_request" });
	await expect(
		provider.generate(
			{
				model: model("music"),
				prompt: "unknown-weight",
				out: join(root, "unknown.bin"),
			},
			{ workDir: root },
		),
	).rejects.toThrow("unsupported local weight requested");
	expect(existsSync(join(root, "unknown.bin"))).toBe(false);
	rmSync(join(root, rules.weights[0] ?? "missing-fixture"));
	expect(provider.inspectModel(model("music")).availability).toBe("missing");
	await expect(
		provider.generate(
			{ model: model("music"), prompt: "x", out: join(root, "absent.bin") },
			{ workDir: root },
		),
	).rejects.toMatchObject({ code: "model_missing" });
});

test("cancel terminates running local CLI before audio is produced", async () => {
	const { root, provider } = fixture();
	const controller = new AbortController();
	const out = join(root, "cancel.bin");
	const run = provider
		.generate(
			{ model: model("sfx"), prompt: "wait-for-cancel", out },
			{ workDir: root, signal: controller.signal },
		)
		.catch((e) => e);
	const deadline = Date.now() + 3000;
	while (!existsSync(`${out}.pid`) && Date.now() < deadline)
		await Bun.sleep(10);
	expect(existsSync(`${out}.pid`)).toBe(true);
	const pid = Number(readFileSync(`${out}.pid`, "utf8"));
	controller.abort();
	expect(await run).toMatchObject({ code: "cancelled" });
	expect(() => process.kill(pid, 0)).toThrow();
	expect(existsSync(out)).toBe(false);
});

test("concurrent requests isolate output and options; invalid WAV is rejected", async () => {
	const { root, provider } = fixture();
	const jobs = ["music", "sfx"] as const;
	const results = await Promise.all(
		jobs.map(async (kind, i) => {
			const workDir = join(root, `parallel-${kind}`);
			mkdirSync(workDir);
			const out = join(workDir, "audio.bin");
			const base = model(kind);
			const entry = {
				...base,
				params: {
					...base.params,
					discovery_options: { duration_seconds: 0.5 + i / 2, seed: 20 + i },
				},
			};
			const result = await provider.generate(
				{ model: entry, prompt: kind, out },
				{ workDir },
			);
			const argv = JSON.parse(readFileSync(`${out}.args`, "utf8"));
			expect(argv.seed).toBe(String(20 + i));
			expect(argv.prompt).toBe(rules.types[kind].prefix + kind);
			return result;
		}),
	);
	expect(results[0]?.path).not.toBe(results[1]?.path);
	expect(results[0]?.bytes).not.toBe(results[1]?.bytes);
	await expect(
		provider.generate(
			{
				model: model("sfx"),
				prompt: "corrupt-output",
				out: join(root, "corrupt.bin"),
			},
			{ workDir: root },
		),
	).rejects.toMatchObject({ code: "provider_failed" });
});
