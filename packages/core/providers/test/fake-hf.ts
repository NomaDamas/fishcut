// A stand-in for the downloader behind 모델 받기, `uvx --from huggingface_hub==<version> hf download <repo>
// [--revision <revision>]` (#1666). It lays out in $HF_HUB_CACHE the files a model needs (with made-up contents) as the
// real one does, and tells its progress as the real one does (recorded 2026-12-23): one line written over with `\r`,
// no newline before the end. A file that is already there is left alone, so a run after a cut-off one finishes it.
// `installFakeHf` puts it on a PATH of its own under the name `uvx`.
//   FISHCUT_FAKE_HF_HOLD=<file>   wait halfway while this file exists (a slow download, or one a test cuts off)
//   FISHCUT_FAKE_HF_SKIP=<path>   never bring this file (a repository that changed)
import {
	chmodSync,
	existsSync,
	mkdirSync,
	renameSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { ModelCatalog } from "../catalog.ts";

/** What a repository without a pinned revision is at. */
const MAIN = "fake-main";

/** The files of a repository, the ones the provider does not need first (a cut-off download has some and misses some). */
function repoFiles(repo: string): { [path: string]: string } {
	const model = ModelCatalog.shipped()
		.list()
		.find((m) => m.weights?.includes(repo));
	const rest = { "README.md": "fixture", LICENSE: "fixture" };
	if (model?.served_by === "supertonic")
		return {
			...rest,
			"onnx/tts.json": JSON.stringify({
				tts_version: "v1.7.3",
				split: "opensource-multilingual",
				ttl: {},
				ae: {},
				dp: {},
			}),
			"onnx/unicode_indexer.json": "{}",
			"onnx/duration_predictor.onnx": "fixture",
			"onnx/text_encoder.onnx": "fixture",
			"onnx/vector_estimator.onnx": "fixture",
			"onnx/vocoder.onnx": "fixture",
			...Object.fromEntries(
				(model.voices ?? []).map((v) => [`voice_styles/${v.id}.json`, "{}"]),
			),
		};
	if (model?.served_by === "mlx-qwen3-tts")
		return {
			...rest,
			"config.json": JSON.stringify({
				model_type: "qwen3_tts",
				tts_model_type:
					model.params.voice_mode === "clone" ? "base" : "custom_voice",
				tts_model_size: "1b7",
				tokenizer_type: "qwen3_tts_tokenizer_12hz",
			}),
			"tokenizer_config.json": "{}",
			"model.safetensors": "fixture",
		};
	return { ...rest, "model.safetensors": "fixture" };
}

/** Writes one repository into the cache folder `hub`, telling `each` after every file. */
export async function writeRepo(
	hub: string,
	repo: string,
	{
		revision,
		skip,
		each,
	}: {
		revision?: string | undefined;
		skip?: string | undefined;
		each?: (done: number, total: number) => Promise<void> | void;
	} = {},
): Promise<void> {
	const root = join(hub, `models--${repo.replaceAll("/", "--")}`);
	const snapshot = join(root, "snapshots", revision ?? MAIN);
	if (!revision) {
		mkdirSync(join(root, "refs"), { recursive: true });
		writeFileSync(join(root, "refs", "main"), MAIN);
	}
	const files = Object.entries(repoFiles(repo));
	for (const [i, [path, text]] of files.entries()) {
		const file = join(snapshot, path);
		if (path !== skip && !existsSync(file)) {
			mkdirSync(dirname(file), { recursive: true });
			// under another name first, as the real one: a run that is stopped leaves no half file
			writeFileSync(`${file}.incomplete`, text);
			renameSync(`${file}.incomplete`, file);
		}
		await each?.(i + 1, files.length);
	}
}

/** Puts every file of a catalog model into the cache folder `hub`. */
export async function writeModel(hub: string, id: string): Promise<void> {
	const model = ModelCatalog.shipped().get(id);
	const revision = model?.params.revision;
	for (const repo of model?.weights ?? [])
		await writeRepo(hub, repo, {
			revision: typeof revision === "string" ? revision : undefined,
		});
}

/** Points this process at the cache folder `hub`, whatever the machine has in its own; the answer puts the old one back. */
export function useHub(hub: string): () => void {
	const before = process.env.HF_HUB_CACHE;
	process.env.HF_HUB_CACHE = hub;
	return () => {
		if (before === undefined) delete process.env.HF_HUB_CACHE;
		else process.env.HF_HUB_CACHE = before;
	};
}

/**
 * A PATH with this file as `uvx` and nothing else of the person's machine but `bun` and the system's tools. A `uv` is
 * beside it, as in a real install: the local providers look for one, and this one runs nothing.
 */
export function installFakeHf(dir: string): string {
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, "uv"), "#!/bin/sh\nexit 1\n");
	chmodSync(join(dir, "uv"), 0o755);
	const uvx = join(dir, "uvx");
	writeFileSync(
		uvx,
		`#!/bin/sh\nexec "${process.execPath}" "${import.meta.path}" "$@"\n`,
	);
	chmodSync(uvx, 0o755);
	if (!existsSync(join(dir, "bun")))
		symlinkSync(process.execPath, join(dir, "bun"));
	return `${dir}:/usr/bin:/bin:/usr/sbin:/sbin`;
}

if (import.meta.main) {
	const args = process.argv.slice(2);
	const repo = args[args.indexOf("download") + 1] as string;
	const at = args.indexOf("--revision");
	const hold = process.env.FISHCUT_FAKE_HF_HOLD;
	const say = (done: number, total: number) =>
		process.stderr.write(
			`\rFetching ${total} files: ${String(Math.round((done / total) * 100)).padStart(3)}%|███       | ${done}/${total} [00:01<00:01,  1.00it/s]`,
		);
	await writeRepo(process.env.HF_HUB_CACHE as string, repo, {
		revision: at < 0 ? undefined : args[at + 1],
		skip: process.env.FISHCUT_FAKE_HF_SKIP,
		each: async (done, total) => {
			say(done, total);
			while (done === Math.floor(total / 2) && hold && existsSync(hold))
				await Bun.sleep(20);
		},
	});
	process.stderr.write("\n");
}
