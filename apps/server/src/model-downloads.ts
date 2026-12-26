// Explicit preparation of local model weights. A provider never downloads while it is synthesizing. The daemon owns
// this small in-memory job registry so the screen and `models download` can show progress, cancel a fetch and retry it
// later. The provider says whether the files are all here (`inspectModel`), before the download and after it: a folder
// that a cut-off download left half full is not a model (#1666).
import {
	type ModelEntry,
	missingWeights,
	stopGroup,
	UV_MISSING,
} from "@fishcut/core/providers";
import { apiError, badParams } from "./errors.ts";
import type { ProviderDiscoveryService } from "./provider-discovery.ts";

export const HF_HUB_VERSION = "2.2.0";

export type ModelDownloadStatus =
	| "queued"
	| "running"
	| "done"
	| "failed"
	| "canceled";

export interface ModelDownload {
	readonly id: string;
	readonly provider: string;
	readonly model: string;
	status: ModelDownloadStatus;
	progress: number;
	message: string | null;
	error: string | null;
	readonly created_at: string;
	finished_at: string | null;
}

export function downloadArgs(
	repo: string,
	revision: string | undefined,
): string[] {
	return [
		"uvx",
		"--from",
		`huggingface_hub==${HF_HUB_VERSION}`,
		"hf",
		"download",
		repo,
		...(revision ? ["--revision", revision] : []),
	];
}

export function modelRepos(model: ModelEntry): readonly string[] {
	const fromWeights = model.weights?.filter((repo) =>
		/^[\w.-]+\/[\w.-]+$/.test(repo),
	);
	if (fromWeights && fromWeights.length > 0) return fromWeights;
	const repo = model.params.repo;
	return typeof repo === "string" && /^[\w.-]+\/[\w.-]+$/.test(repo)
		? [repo]
		: [];
}

function revisionOf(model: ModelEntry): string | undefined {
	const revision = model.params.revision;
	return typeof revision === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(revision)
		? revision
		: undefined;
}

function tail(lines: readonly string[]): string {
	return lines.filter(Boolean).slice(-8).join(" | ").slice(-800);
}

function canceled(job: ModelDownload): boolean {
	return (job.status as ModelDownloadStatus) === "canceled";
}

export class ModelDownloadService {
	readonly #jobs = new Map<string, ModelDownload>();
	readonly #active = new Map<string, string>();
	readonly #processes = new Map<
		string,
		Bun.Subprocess<"ignore", "pipe", "pipe">
	>();

	/** `env` is the downloader's: its PATH finds `uvx`, and the cache folder it fills is in it. */
	constructor(
		readonly discovery: ProviderDiscoveryService,
		readonly env: NodeJS.ProcessEnv = process.env,
	) {}

	get(id: string): ModelDownload {
		const job = this.#jobs.get(id);
		if (!job)
			throw apiError(
				404,
				"model_download_not_found",
				`모델 받기 작업을 찾을 수 없습니다: ${id}`,
			);
		return job;
	}

	start(providerId: string, modelId: string): ModelDownload {
		const provider = this.discovery.provider(providerId);
		if (provider.runs !== "local")
			throw badParams("로컬 공급자의 모델만 받을 수 있습니다");
		const model = this.discovery.set.catalog.get(modelId);
		if (!model || model.served_by !== providerId)
			throw apiError(
				404,
				"unknown_model",
				"이 공급자의 모델을 찾을 수 없습니다",
			);
		const configured =
			this.discovery.get(providerId).config.model_paths[modelId];
		if (configured || model.params.local_path !== undefined)
			throw badParams("직접 지정한 모델 폴더는 모델 받기를 사용하지 않습니다");
		const repos = modelRepos(model);
		if (repos.length === 0)
			throw apiError(
				400,
				"unsupported_model",
				"이 모델은 받을 수 있는 가중치 저장소가 없습니다",
			);
		const key = `${providerId}:${modelId}`;
		const activeId = this.#active.get(key);
		const active = activeId ? this.get(activeId) : undefined;
		// a canceled one is still letting its downloader end: asking again starts anew, and the downloader's own lock on
		// each file keeps the two apart
		if (active && !canceled(active)) return active;
		const found = provider.inspectModel(model).availability;
		// a model whose provider does not look at its files (`unknown`) gets only a repository that is not here at all:
		// its own tool fetches the files it reads, and the whole repository can be several times those
		const wanted =
			found === "installed"
				? []
				: found === "missing"
					? repos
					: missingWeights(repos, this.env);
		const here = wanted.length === 0;
		if (!here && !Bun.which("uvx", { PATH: this.env.PATH ?? "" }))
			throw apiError(400, "tool_missing", UV_MISSING);
		const now = new Date().toISOString();
		const job: ModelDownload = {
			id: `model_download_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`,
			provider: providerId,
			model: modelId,
			status: here ? "done" : "queued",
			progress: here ? 1 : 0,
			message: here ? "모델 파일이 이미 있습니다" : "받기 대기 중",
			error: null,
			created_at: now,
			finished_at: here ? now : null,
		};
		this.#jobs.set(job.id, job);
		if (!here) {
			this.#active.set(key, job.id);
			void this.#run(job, key, model, wanted);
		}
		return job;
	}

	cancel(id: string): ModelDownload {
		const job = this.get(id);
		if (
			job.status === "done" ||
			job.status === "failed" ||
			job.status === "canceled"
		)
			return job;
		job.status = "canceled";
		job.error = "cancelled";
		job.message = "받기를 멈추는 중";
		job.finished_at = new Date().toISOString();
		const proc = this.#processes.get(id);
		if (proc) void stopGroup(proc.pid);
		return job;
	}

	/** Stop detached download groups before the daemon releases its in-memory job registry. */
	stop(): void {
		for (const job of this.#jobs.values()) {
			if (job.status === "queued" || job.status === "running")
				this.cancel(job.id);
		}
	}

	activeCount(): number {
		return [...this.#jobs.values()].filter(
			(job) => job.status === "queued" || job.status === "running",
		).length;
	}

	async #run(
		job: ModelDownload,
		key: string,
		model: ModelEntry,
		repos: readonly string[],
	): Promise<void> {
		if (canceled(job)) return;
		job.status = "running";
		job.message = "모델 받는 중";
		try {
			for (let i = 0; i < repos.length; i++) {
				if (canceled(job)) return;
				const repo = repos[i];
				if (!repo) continue;
				job.message = `${repo} 받는 중`;
				await this.#runRepo(job, repo, revisionOf(model), i, repos.length);
			}
			if (canceled(job)) return;
			const provider = this.discovery.provider(job.provider);
			if (provider.inspectModel(model).availability === "missing")
				throw new Error(
					"받은 저장소에 이 모델이 쓰는 파일이 모두 있지 않습니다",
				);
			job.status = "done";
			job.progress = 1;
			job.message = "모델 준비 완료";
			job.finished_at = new Date().toISOString();
			await this.discovery.refresh(job.provider);
		} catch (error) {
			if (canceled(job)) return;
			job.status = "failed";
			job.error = error instanceof Error ? error.message : String(error);
			job.message = "모델을 받지 못했습니다";
			job.finished_at = new Date().toISOString();
		} finally {
			if (this.#active.get(key) === job.id) this.#active.delete(key);
			this.#processes.delete(job.id);
		}
	}

	async #runRepo(
		job: ModelDownload,
		repo: string,
		revision: string | undefined,
		index: number,
		total: number,
	): Promise<void> {
		const proc = Bun.spawn(downloadArgs(repo, revision), {
			env: this.env,
			stdin: "ignore",
			stdout: "pipe",
			stderr: "pipe",
			detached: true,
		});
		this.#processes.set(job.id, proc);
		const logs: string[] = [];
		const read = async (stream: ReadableStream<Uint8Array>) => {
			const reader = stream.getReader();
			const decoder = new TextDecoder();
			let buffer = "";
			try {
				for (;;) {
					const { done, value } = await reader.read();
					if (done) break;
					buffer += decoder.decode(value, { stream: true });
					// the downloader writes its progress over one line (`\r`) and ends that line only with the download
					const lines = buffer.split(/[\r\n]+/);
					buffer = lines.pop() ?? "";
					for (const line of lines) {
						const match = line.match(/(\d{1,3})%/);
						if (match) {
							const part = Math.max(0, Math.min(1, Number(match[1]) / 100));
							job.progress = Math.max(job.progress, (index + part) / total);
						} else if (line.trim()) logs.push(line.trim());
					}
				}
			} finally {
				reader.releaseLock();
			}
		};
		const [code] = await Promise.all([
			proc.exited,
			read(proc.stdout),
			read(proc.stderr),
		]);
		this.#processes.delete(job.id);
		if (job.status === "canceled") return;
		if (code !== 0)
			throw new Error(
				`${repo} 받기 실패 (${code})${logs.length ? `: ${tail(logs)}` : ""}`,
			);
		job.progress = (index + 1) / total;
	}
}
