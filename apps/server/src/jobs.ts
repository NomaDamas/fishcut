// Job queue skeleton. A job belongs to one project, runs in its own worker process (worker.ts) and reports
// progress over stdout. When it finishes, its JobType turns the result into an edit; long jobs that fill a
// placeholder use the history's writeBack, so the result also lands in past snapshots that still hold it.
//
// Adding a job type: a JobType here (checks params against the project, applies the result) plus a WorkerJob
// in worker.ts (does the heavy part). The queue itself does not change.
import { existsSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { createAsset, findAsset, type Props } from "@fishcut/core/document";
import { isPortablePath, type Json } from "@fishcut/core/kernel";
import { type ErrorBody, errorBody } from "@fishcut/core/protocol";
import {
	asFailure,
	failureOf,
	failureText,
	redactSecrets,
} from "@fishcut/core/protocol/failure";
import {
	groupPids,
	PROVIDER_SETTINGS_ENV,
	PROVIDER_SETTINGS_FILE,
	stopGroup,
} from "@fishcut/core/providers";
import { apiError, badParams, badRequest, notFound } from "./errors.ts";
import { audioForecastJob } from "./export/audio-forecast-job.ts";
import { exportJob } from "./export/export-job.ts";
import type { FolderGrants } from "./export/folder-grants.ts";
import { framesJob } from "./export/frames-job.ts";
import type { AssetWorkspace } from "./import-file.ts";
import { inside, only } from "./job-params.ts";
import type { CachedMedia } from "./media-cache.ts";
import type { DraftWriteRequest, Project } from "./project.ts";
import { sfxLevelJob } from "./sfx-level-job.ts";
import { workerCancellation } from "./worker.ts";

export type JobStatus = "queued" | "running" | "done" | "failed" | "canceled";

/** Statuses a job never leaves. */
export const FINISHED: readonly JobStatus[] = ["done", "failed", "canceled"];

export interface Job {
	readonly id: string;
	readonly type: string;
	readonly project_id: string;
	status: JobStatus;
	progress: number;
	message: string | null;
	result: Json | null;
	error: string | null;
	/** The same failure in parts (#2222): `code`, `message`, `retryable`, `details`. Null unless the job `failed`. */
	failure: ErrorBody | null;
	/** Facts about the run: processes left behind and stopped, files left in a work folder after a cancel. */
	notes: string[];
	readonly created_at: string;
	finished_at: string | null;
}

export type ProjectJobFinish = (
	project: Project,
	result: Json,
	job: Job,
) => Json;

export type PreparedJob = {
	/** Params the worker gets (absolute paths and, for rendering, a document snapshot). */
	readonly worker: { readonly [key: string]: Json };
} & (
	| {
			readonly requiresOpenProject?: true;
			finish: ProjectJobFinish;
			/** A closing apply in a draft takes its turn and refreshes the holder check (#1554). */
			readonly endsByApply?: boolean;
			/** Release owned result files when cancellation wins before finish. Must preserve shared assets. */
			discard?(project: Project, result: Json, job: Job): void;
	  }
	| {
			/** Reports a worker outcome independently of the open document, including a completed upload. */
			readonly requiresOpenProject: false;
			finish(unused: unknown, result: Json, job: Job): Json;
			/** An acknowledged external effect can finish even if cancellation arrived while its worker was exiting. */
			keepResultOnCancel?(result: Json): boolean;
			readonly endsByApply?: never;
			readonly discard?: never;
	  }
);

/** Who asked for a job: `local` is the Unix socket (the CLI, the desktop app's main process); the 127.0.0.1 port is
 *  not. Placements outside the project need the socket or one of its grants (export-job.ts, folder-grants.ts). */
export interface JobRequest {
	readonly local: boolean;
	/** Queue priority. Equal priorities keep FIFO order. Internal lanes use this for visible work only. */
	readonly priority?: number;
	/** Only the daemon firing a saved publish schedule sets this. */
	readonly scheduled?: boolean;
	readonly folderGrants?: FolderGrants;
	/** Throws when this caller may not start the job: asked first by its params, then by what was prepared (`agentShellJobs`). */
	readonly check?: (
		type: string,
		params: { readonly [key: string]: Json },
		worker?: PreparedJob["worker"],
	) => void;
	/**
	 * How the job's closing apply is written into the draft of a draft project: the start's `capcut` field, as for an
	 * apply (`./fishcut capcut caption generate` asks its backup there, #1716). Only for a job with `endsByApply` in a
	 * draft project; without it the write takes the screen's default (one backup per session).
	 */
	readonly draft?: DraftWriteRequest;
	/**
	 * A start that may be asked for twice (a phone that lost the answer, #2717): while the project has an unfinished job
	 * of this type started with the same text, that job is given back and no second one starts.
	 */
	readonly once?: string;
}

export interface JobType {
	readonly type: string;
	readonly description: string;
	/** Check params against the project now, so a bad request fails before any process starts. */
	prepare(
		project: Project,
		params: { readonly [key: string]: Json },
		request: JobRequest,
	): PreparedJob;
}

/**
 * Sample job type: fill a placeholder asset from a file in the project folder. The worker hashes the file
 * and reads its metadata (through the sha256 cache); the daemon builds the finished asset (kind from the
 * placeholder's for_kind, locator `project:<path>` pinned by the hash) and writes it back into history. The asset
 * keeps the placeholder's name, else takes the file's name (as the screen's import does), so the media bin never
 * shows a bare asset id for a file a CLI or an agent brought in (#1164).
 */
export const fillFromFileJob: JobType = {
	type: "media.probe",
	description:
		"Hash and probe a file in the project folder, then fill a placeholder asset with it (params: placeholder_id, path)",
	prepare(project, params) {
		const placeholderId = params.placeholder_id;
		const path = params.path;
		only(params, ["placeholder_id", "path"]);
		if (typeof placeholderId !== "string")
			throw badParams("params.placeholder_id is required");
		if (typeof path !== "string" || !isPortablePath(path))
			throw badParams(
				"params.path must be a portable path relative to the project folder",
			);
		const found = findAsset(project.doc, placeholderId);
		if (found?.kind !== "placeholder")
			throw notFound(`no placeholder asset "${placeholderId}" in the document`);
		const file = inside(project, path, "path");
		if (!existsSync(file) || !statSync(file).isFile())
			throw notFound(`${path} does not exist in the project`);
		const forKind = String(found.props.for_kind ?? "video");
		return {
			worker: { file },
			finish(target, raw, job) {
				const media = raw as unknown as CachedMedia;
				const m = media.metadata;
				const props: Props = {
					...(forKind !== "image" && m.duration_us !== undefined
						? { duration_us: m.duration_us }
						: {}),
					...(forKind !== "audio" && m.width !== undefined
						? { width: m.width, height: m.height ?? m.width }
						: {}),
					...(forKind === "video" ? { has_audio: m.has_audio } : {}),
					...((forKind === "video" || forKind === "image") && m.has_alpha
						? { has_alpha: true }
						: {}),
				};
				const placeholder = findAsset(target.doc, placeholderId);
				const asset = createAsset(target.runner.kinds, {
					kind: forKind,
					name: placeholder?.name ?? basename(path),
					source: {
						root: "project",
						path,
						sha256: media.sha256,
						bytes: media.bytes,
					},
					...(placeholder?.provenance
						? { provenance: { ...placeholder.provenance, job_id: job.id } }
						: {}),
					props,
				});
				const written = target.writeBack(placeholderId, asset);
				return {
					asset_id: asset.id,
					sha256: media.sha256,
					bytes: media.bytes,
					cached: media.cached,
					metadata: m as unknown as Json,
					write_back: written,
				};
			},
		};
	},
};

export const JOB_TYPES: readonly JobType[] = [
	fillFromFileJob,
	exportJob,
	framesJob,
	audioForecastJob,
	sfxLevelJob,
];

/** Publishing workers finish any keychain update before exiting. The whole group is killed if it outlives the grace period. */
function stopWorker(proc: Bun.Subprocess, type: string): void {
	const cancellation = workerCancellation(type);
	const signalGroup = (s: NodeJS.Signals) => {
		try {
			process.kill(-proc.pid, s);
		} catch {
			try {
				proc.kill(s);
			} catch {}
		}
	};
	if (cancellation.signalGroup) signalGroup("SIGTERM");
	else proc.kill("SIGTERM");
	setTimeout(() => {
		if (proc.exitCode === null) signalGroup("SIGKILL");
	}, cancellation.graceMs + 2000).unref();
}

const WORKER = join(import.meta.dir, "worker.ts");

const safeWorkerDiagnostic = (text: string): string =>
	redactSecrets(text).slice(-500);

/** A worker that ended without saying why: what is known is its exit code or signal and the end of its stderr. */
function workerExit(
	code: number,
	signal: string | null,
	diagnostics: string,
): { text: string; body: ErrorBody } {
	const text = `worker exited (${code}) without a result${diagnostics ? `: ${diagnostics}` : ""}`;
	return {
		text,
		body: errorBody(
			"worker_exited",
			`${text}${signal ? `; stopped by ${signal}, and what sent it is not known` : ""}`,
			{
				details: {
					exit_code: code,
					...(signal ? { signal } : {}),
					...(diagnostics ? { stderr: diagnostics } : {}),
				},
			},
		),
	};
}

export class JobQueue {
	readonly #jobs = new Map<
		string,
		{ job: Job; projectDir: string; once?: string }
	>();
	readonly #waiting: {
		resolve: () => void;
		priority: number;
		order: number;
	}[] = [];
	#waitOrder = 0;
	/** Worker of each running job, and the jobs asked to stop. */
	readonly #procOf = new Map<string, Bun.Subprocess>();
	readonly #cancelled = new Set<string>();
	#running = 0;

	constructor(
		readonly dataDir: string,
		private readonly onChange: (job: Job) => void,
		readonly concurrency = 2,
		readonly types: readonly JobType[] = JOB_TYPES,
		/** The worker program (`bun <worker>`); tests point it at a stand-in. */
		readonly worker: string = WORKER,
		readonly assetWorkspace?: AssetWorkspace,
	) {}

	describe(): Json {
		return this.types.map((t) => ({
			type: t.type,
			description: t.description,
		}));
	}

	get(id: string): Job {
		const job = this.#jobs.get(id)?.job;
		if (!job) throw apiError(404, "job_not_found", `no job ${id}`);
		return job;
	}

	belongsTo(job: Job, project: Project): boolean {
		return (
			job.project_id === project.id &&
			this.#jobs.get(job.id)?.projectDir === project.dir
		);
	}

	list(project?: Project): Job[] {
		return [...this.#jobs.values()]
			.map(({ job }) => job)
			.filter((job) => !project || this.belongsTo(job, project));
	}

	submit(
		project: Project,
		type: string,
		params: { readonly [key: string]: Json },
		getProject: (id: string) => Project,
		request: JobRequest = { local: false },
	): Job {
		const jobType = this.types.find((t) => t.type === type);
		if (!jobType)
			throw apiError(
				400,
				"unknown_job_type",
				`job type "${type}" is not registered`,
				{
					next: ["jobs", "--types"],
				},
			);
		request.check?.(type, params);
		const prepared = jobType.prepare(project, params, request);
		request.check?.(type, params, prepared.worker);
		if (request.draft && !(prepared.endsByApply && project.isDraft))
			throw badRequest(
				`"capcut" (draft write options) is for a job that ends by an apply in a draft project, not ${type} here`,
			);
		const { once } = request;
		if (once !== undefined)
			for (const started of this.#jobs.values())
				if (
					started.once === once &&
					started.job.type === type &&
					started.projectDir === project.dir &&
					!FINISHED.includes(started.job.status)
				)
					return started.job;
		const job: Job = {
			id: `job_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`,
			type,
			project_id: project.id,
			status: "queued",
			progress: 0,
			message: null,
			result: null,
			error: null,
			failure: null,
			notes: [],
			created_at: new Date().toISOString(),
			finished_at: null,
		};
		this.#jobs.set(job.id, {
			job,
			projectDir: project.dir,
			...(once !== undefined ? { once } : {}),
		});
		this.onChange(job);
		const owner = () => {
			if (getProject(job.project_id) !== project)
				throw new Error(
					"the project was closed and reopened while the job ran",
				);
			return project;
		};
		void this.#run(job, prepared, owner, request.priority ?? 0);
		return job;
	}

	/** Resolves when the job is done or failed. */
	async wait(id: string, timeoutMs = 60_000): Promise<Job> {
		const deadline = Date.now() + timeoutMs;
		for (;;) {
			const job = this.get(id);
			if (FINISHED.includes(job.status)) return job;
			if (Date.now() > deadline) return job;
			await Bun.sleep(25);
		}
	}

	/**
	 * Stops a job. A queued job never starts; a running one gets SIGTERM (its worker aborts the job, which kills
	 * its own processes and removes partial files). A confirmed upload receipt survives cancellation.
	 * Finished jobs are returned as they are.
	 */
	cancel(id: string): Job {
		const job = this.get(id);
		if (FINISHED.includes(job.status)) return job;
		this.#cancelled.add(id);
		const proc = this.#procOf.get(id);
		if (proc) stopWorker(proc, job.type);
		else if (job.status === "queued") {
			job.status = "canceled";
			job.error = "cancelled";
			job.finished_at = new Date().toISOString();
			this.onChange(job);
		}
		return job;
	}

	/** Drops a finished job from the list: a lane that keeps no job records (the poster lane) calls it on each end. */
	forget(id: string): void {
		const job = this.#jobs.get(id)?.job;
		if (job && FINISHED.includes(job.status)) this.#jobs.delete(id);
	}

	/** Pid of the running job's worker; it leads its own process group (same number as the group id). */
	workerPid(id: string): number | undefined {
		return this.#procOf.get(id)?.pid;
	}

	stop(): void {
		for (const [id, proc] of this.#procOf) stopWorker(proc, this.get(id).type);
	}

	async #slot(priority: number): Promise<void> {
		if (this.#running < this.concurrency) {
			this.#running++;
			return;
		}
		await new Promise<void>((resolve) => {
			this.#waiting.push({
				resolve,
				priority,
				order: this.#waitOrder++,
			});
			this.#waiting.sort(
				(a, b) => b.priority - a.priority || a.order - b.order,
			);
		});
		this.#running++;
	}

	#release(): void {
		this.#running--;
		this.#waiting.shift()?.resolve();
	}

	async #run(
		job: Job,
		prepared: PreparedJob,
		owner: () => Project,
		priority: number,
	): Promise<void> {
		await this.#slot(priority);
		if (this.#cancelled.delete(job.id)) {
			this.#release();
			return;
		}
		let result: Json | undefined;
		let failure: string | undefined;
		let body: ErrorBody | undefined;
		const fail = (error: unknown) => {
			failure = failureText(error);
			body = failureOf(error);
		};
		try {
			if (prepared.requiresOpenProject !== false) owner();
			job.status = "running";
			this.onChange(job);
			const proc = Bun.spawn([process.execPath, this.worker], {
				stdin: "pipe",
				stdout: "pipe",
				stderr: "pipe",
				env: {
					...process.env,
					[PROVIDER_SETTINGS_ENV]: join(this.dataDir, PROVIDER_SETTINGS_FILE),
				},
				// Dedicated process group for job cancellation and cleanup after worker exit.
				detached: true,
			});
			this.#procOf.set(job.id, proc);
			proc.stdin.write(
				`${JSON.stringify({ job_id: job.id, type: job.type, params: prepared.worker, data_dir: this.dataDir, asset_workspace: this.assetWorkspace })}\n`,
			);
			await proc.stdin.end();
			const stderr = new Response(proc.stderr).text();
			let buffer = "";
			const decoder = new TextDecoder();
			for await (const chunk of proc.stdout) {
				buffer += decoder.decode(chunk, { stream: true });
				let nl = buffer.indexOf("\n");
				while (nl >= 0) {
					const line = buffer.slice(0, nl).trim();
					buffer = buffer.slice(nl + 1);
					nl = buffer.indexOf("\n");
					if (!line) continue;
					let msg: { event?: string; [key: string]: unknown };
					try {
						msg = JSON.parse(line);
					} catch {
						job.notes.push(
							"worker sent an invalid progress message; that update was ignored",
						);
						this.onChange(job);
						continue;
					}
					if (msg.event === "progress") {
						job.progress = Math.max(0, Math.min(1, Number(msg.fraction) || 0));
						job.message = typeof msg.message === "string" ? msg.message : null;
						this.onChange(job);
					} else if (
						msg.event === "notice" &&
						typeof msg.message === "string"
					) {
						job.notes.push(msg.message);
						this.onChange(job);
					} else if (msg.event === "result") result = msg.result as Json;
					else if (msg.event === "error") {
						fail(String(msg.message));
						body = asFailure(msg.failure) ?? body;
					}
				}
			}
			const code = await proc.exited;
			// The job is over only when everything the worker started is gone too (#947 row 55). A normal cancel signals the
			// whole group, and a program that exits gracefully on SIGTERM (ffmpeg finishing its file) can outlive the
			// worker and the Electron app that started it; it would still be running when the job reads `canceled`.
			const left = groupPids(proc.pid);
			if (left.length > 0) {
				await stopGroup(proc.pid);
				job.notes.push(
					`the worker left process(es) ${left.join(", ")} running after it exited; stopped (SIGTERM, then SIGKILL)`,
				);
			}
			this.#procOf.delete(job.id);
			const diagnostics = safeWorkerDiagnostic((await stderr).trim());
			if (diagnostics) job.notes.push(`worker diagnostics: ${diagnostics}`);
			if (result === undefined && failure === undefined) {
				const exit = workerExit(code, proc.signalCode, diagnostics);
				failure = exit.text;
				body = exit.body;
			}
		} catch (error) {
			fail(error);
		}
		let applied = false;
		if (failure === undefined && result !== undefined) {
			try {
				const canceled = this.#cancelled.has(job.id);
				if (prepared.requiresOpenProject === false) {
					if (!canceled || prepared.keepResultOnCancel?.(result)) {
						job.result = prepared.finish(undefined, result, job);
						applied = true;
					}
				} else if (!canceled) {
					const raw = result;
					const finish = () => {
						// A draft can close, be canceled or time out while waiting for its turn.
						if (this.#cancelled.has(job.id) || job.status !== "running") return;
						job.result = prepared.finish(owner(), raw, job);
						applied = true;
					};
					const target = owner();
					if (prepared.endsByApply && target.isDraft)
						await target.draftTurn(true, async () => finish());
					else finish();
				}
			} catch (error) {
				fail(error);
			}
		}
		if (this.#cancelled.delete(job.id) && !applied) {
			if (result !== undefined && prepared.discard) {
				try {
					prepared.discard(owner(), result, job);
				} catch (error) {
					job.notes.push(
						`could not discard the canceled job's result files: ${failureText(error)}`,
					);
				}
			}
			job.status = "canceled";
			job.error = "cancelled";
		} else if (failure !== undefined) {
			job.status = "failed";
			job.error = failure;
			job.failure = body ?? failureOf(failure);
		} else {
			job.status = "done";
			job.progress = 1;
		}
		job.finished_at = new Date().toISOString();
		this.#release();
		this.onChange(job);
	}
}
