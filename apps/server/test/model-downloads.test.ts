import { afterAll, describe, expect, test } from "bun:test";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
	createDefaultProviders,
	type ModelEntry,
} from "@fishcut/core/providers";
import {
	installFakeHf,
	writeModel,
} from "../../../packages/core/providers/test/fake-hf.ts";
import { startDaemon } from "../../cli/test/helpers.ts";
import {
	downloadArgs,
	HF_HUB_VERSION,
	ModelDownloadService,
	modelRepos,
} from "../src/model-downloads.ts";
import { ProviderDiscoveryService } from "../src/provider-discovery.ts";

const model = (overrides: Partial<ModelEntry> = {}): ModelEntry => ({
	id: "local-model",
	capability: "text_to_speech",
	served_by: "local",
	label: "Local",
	languages: ["ko"],
	default_for: [],
	params: { repo: "owner/from-params" },
	...overrides,
});

describe("local model preparation", () => {
	const dirs: string[] = [];
	afterAll(() => {
		for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
	});
	test("uses catalog weights as the download source and falls back to params.repo", () => {
		expect(modelRepos(model({ weights: ["owner/one", "owner/two"] }))).toEqual([
			"owner/one",
			"owner/two",
		]);
		expect(modelRepos(model())).toEqual(["owner/from-params"]);
		expect(modelRepos(model({ params: { repo: "bad repo" } }))).toEqual([]);
	});

	test("pins the downloader and optional model revision", () => {
		expect(downloadArgs("owner/model", "revision-1")).toEqual([
			"uvx",
			"--from",
			`huggingface_hub==${HF_HUB_VERSION}`,
			"hf",
			"download",
			"owner/model",
			"--revision",
			"revision-1",
		]);
		expect(downloadArgs("owner/model", undefined).at(-1)).toBe("owner/model");
	});

	// 8c827e3aa: run the daemon with only our fake uvx on its PATH. The executable records
	// its own pid and sleeps; a shutdown must stop every active download group.
	test("stopping the daemon drains generated sets of active and already canceled downloads", async () => {
		const models = ["qwen3-tts-customvoice-1.7b", "qwen3-tts-base-1.7b"];
		const alive = (pid: number) => {
			try {
				process.kill(pid, 0);
				return true;
			} catch {
				return false;
			}
		};
		const wait = async (done: () => boolean) => {
			const deadline = Date.now() + 4000;
			while (!done() && Date.now() < deadline) await Bun.sleep(10);
			expect(done()).toBe(true);
		};
		for (const cancelFirst of [false, true]) {
			const r = mkdtempSync("/tmp/fc-offline-download.");
			dirs.push(r);
			const bin = join(r, "bin"),
				pids = join(r, "children");
			mkdirSync(bin);
			const fake = join(bin, "uvx");
			writeFileSync(
				fake,
				`#!/bin/sh\necho "$$" >> "${pids}"\nexec /bin/sleep 30\n`,
			);
			chmodSync(fake, 0o755);
			symlinkSync(process.execPath, join(bin, "bun"));
			const env = {
				PATH: `${bin}:/usr/bin:/bin`,
				HF_HUB_CACHE: join(r, "cache"),
				HF_HUB_OFFLINE: "1",
			};
			expect(Bun.which("uvx", { PATH: env.PATH })).toBe(fake);
			const daemon = await startDaemon(r, env);
			const post = async (path: string) => {
				const res = await fetch(`http://localhost${path}`, {
					unix: daemon.socket,
					method: "POST",
					body: "{}",
				} as RequestInit);
				const data = (await res.json()) as {
					download?: { id: string; status: string };
					error?: { code: string };
				};
				if (!res.ok || !data.download)
					throw new Error(`model route failed: ${data.error?.code}`);
				return data.download;
			};
			try {
				const route = (id: string) =>
					`/api/providers/mlx-qwen3-tts/models/${id}/download`;
				const started = await Promise.all(models.map((id) => post(route(id))));
				const first = started[0];
				if (!first) throw new Error("no download");
				expect((await post(route(models[0] as string))).id).toBe(first.id);
				await wait(
					() =>
						existsSync(pids) &&
						readFileSync(pids, "utf8").trim().split("\n").length ===
							models.length,
				);
				const children = readFileSync(pids, "utf8")
					.trim()
					.split("\n")
					.map(Number);
				if (cancelFirst)
					expect(
						(await post(`/api/model-downloads/${first.id}/cancel`)).status,
					).toBe("canceled");
				await daemon.stop();
				await wait(() => children.every((pid) => !alive(pid)));
			} finally {
				await daemon.stop();
			}
		}
	}, 15000);

	// #1666: the daemon's providers read the cache folder, and the downloader its PATH, from the environment
	const withFakeHf = async (
		run: (
			service: ModelDownloadService,
			hub: string,
			hold: string,
		) => Promise<void>,
		env: { [name: string]: string } = {},
	) => {
		const r = mkdtempSync("/tmp/fc-model-download.");
		dirs.push(r);
		const hub = join(r, "hub");
		const hold = join(r, "hold");
		const set = {
			HF_HUB_CACHE: hub,
			PATH: installFakeHf(join(r, "bin")),
			FISHCUT_FAKE_HF_HOLD: hold,
			...env,
		};
		const before = Object.keys(set).map((k) => [k, process.env[k]] as const);
		Object.assign(process.env, set);
		const service = new ModelDownloadService(
			new ProviderDiscoveryService(createDefaultProviders(), join(r, "data")),
		);
		try {
			await run(service, hub, hold);
		} finally {
			service.stop();
			for (const [k, v] of before)
				if (v === undefined) delete process.env[k];
				else process.env[k] = v;
		}
	};
	const until = async (done: () => boolean) => {
		const deadline = Date.now() + 8000;
		while (!done() && Date.now() < deadline) await Bun.sleep(10);
		expect(done()).toBe(true);
	};
	const supertonic = createDefaultProviders().catalog.get("supertonic-3");
	const here = (service: ModelDownloadService) =>
		service.discovery
			.provider("supertonic")
			.inspectModel(supertonic as ModelEntry).availability;

	test("a model whose files are all here is done without a downloader", async () => {
		await withFakeHf(
			async (service, hub) => {
				await writeModel(hub, "supertonic-3");
				expect(service.start("supertonic", "supertonic-3")).toMatchObject({
					status: "done",
					progress: 1,
				});
			},
			{ PATH: "/usr/bin:/bin" },
		);
	});

	test("a download that was cut off goes on where it stopped, and says how far it is on the way", async () => {
		await withFakeHf(async (service, _hub, hold) => {
			writeFileSync(hold, "");
			const first = service.start("supertonic", "supertonic-3");
			expect(first.status).toBe("running");
			// the downloader writes one line over and over (`\r`): the share is read from it before it ends
			await until(() => first.progress > 0);
			expect(first.progress).toBeLessThan(1);
			expect(service.cancel(first.id).status).toBe("canceled");
			expect(here(service)).toBe("missing");
			rmSync(hold);
			const second = service.start("supertonic", "supertonic-3");
			expect(second.id).not.toBe(first.id);
			await until(
				() => second.status !== "queued" && second.status !== "running",
			);
			expect(second).toMatchObject({
				status: "done",
				progress: 1,
				error: null,
			});
			expect(here(service)).toBe("installed");
		});
	});

	// whispermlx and CLAP do not look at their own files, and their tools fetch what they read by themselves: a whole
	// repository can be several times that (the Korean aligner's is 5 GB, of which one file of 1.3 GB is read)
	test("a model nobody looks at: only a repository that is not here at all is fetched", async () => {
		await withFakeHf(async (service, hub) => {
			const { weights } = createDefaultProviders().catalog.get(
				"whisper-large-v3-turbo",
			) as ModelEntry;
			const [read, aligner] = weights as readonly [string, string];
			const note = (repo: string) =>
				join(
					hub,
					`models--${repo.replaceAll("/", "--")}/snapshots/fake-main/README.md`,
				);
			await writeModel(hub, "whisper-large-v3-turbo");
			rmSync(note(read));
			const start = () => service.start("whispermlx", "whisper-large-v3-turbo");
			expect(start().status).toBe("done");
			rmSync(join(note(aligner), "../../.."), { recursive: true });
			const job = start();
			await until(() => job.status !== "queued" && job.status !== "running");
			expect(job).toMatchObject({ status: "done", progress: 1 });
			expect([note(read), note(aligner)].map(existsSync)).toEqual([
				false,
				true,
			]);
		});
	});

	test("a model read from the person's own folder is not fetched into the shared cache", async () => {
		await withFakeHf(async (service) => {
			service.discovery.set.catalog.add({
				...(supertonic as ModelEntry),
				id: "selected-own",
				default_for: [],
				params: { ...supertonic?.params, local_path: "/nowhere" },
			});
			expect(() => service.start("supertonic", "selected-own")).toThrow(
				"직접 지정한 모델 폴더는 모델 받기를 사용하지 않습니다",
			);
		});
	});

	test("a download that ends without a file the model needs has failed", async () => {
		await withFakeHf(
			async (service) => {
				const job = service.start("supertonic", "supertonic-3");
				await until(() => job.status !== "queued" && job.status !== "running");
				expect(job.status).toBe("failed");
				expect(here(service)).toBe("missing");
			},
			{ FISHCUT_FAKE_HF_SKIP: "onnx/vocoder.onnx" },
		);
	});
});
