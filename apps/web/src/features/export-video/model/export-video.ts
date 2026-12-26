// The export dialog's job: start `export.render` in the daemon with the dialog's export settings (the same job and
// params the CLI's `export` sends), follow its progress, stop it on request, and keep the path of the finished file.
// The document is not touched (export is not an edit).
import type { Json } from "@fishcut/core/kernel";
import { daemon, type JobRecord } from "@/shared/api";
import { errorMessage, jobErrorMessage, Store } from "@/shared/lib";

export interface ExportState {
	status: "idle" | "running" | "done" | "failed" | "canceled";
	progress: number;
	message: string | null;
	/** Absolute path of the finished file (the video, or the sound file when only sound was exported). */
	file: string | null;
	/** Absolute path of the sound file written next to the video (오디오 절), when one was. */
	audioFile: string | null;
	error: string | null;
	jobId: string | null;
}

const IDLE: ExportState = {
	status: "idle",
	progress: 0,
	message: null,
	file: null,
	audioFile: null,
	error: null,
	jobId: null,
};

interface ExportRun {
	cancelRequested: boolean;
}

export class ExportVideo {
	readonly store = new Store<ExportState>(IDLE);
	#stopped = false;
	#run: ExportRun | undefined;

	constructor(readonly projectId: string) {}

	/** `params` are the export settings (packages/core/protocol/export-settings.ts); {} is every default. */
	async start(params: { [key: string]: Json } = {}): Promise<void> {
		if (this.store.get().status === "running") return;
		const run = { cancelRequested: false };
		this.#run = run;
		this.store.set({ ...IDLE, status: "running", message: "시작하는 중" });
		try {
			let job = await daemon.startJob(this.projectId, "export.render", params);
			const cancelOnStart = run.cancelRequested;
			this.#show(run, job);
			if (cancelOnStart && this.#run === run) void this.#cancelJob(run, job.id);
			while (this.#run === run && !this.#stopped) {
				job = await daemon.job(job.id, 1);
				this.#show(run, job);
			}
		} catch (error) {
			if (this.#run !== run) return;
			this.store.set((s) => ({
				...s,
				status: "failed",
				error: errorMessage(error),
			}));
		}
	}

	/** The document changed: a failure band is about the document before, so it goes (#1001). A finished file
	 *  stays listed, and a running export goes on. The next export starts clean either way. */
	documentChanged(): void {
		const status = this.store.get().status;
		if (status === "failed" || status === "canceled") {
			this.#run = undefined;
			this.store.set(IDLE);
		}
	}

	/** The 멈추기 button: cancel the running job (the daemon removes its partial file). */
	async cancel(): Promise<void> {
		const { jobId, status } = this.store.get();
		const run = this.#run;
		if (!run || status !== "running" || run.cancelRequested) return;
		run.cancelRequested = true;
		if (jobId) await this.#cancelJob(run, jobId);
	}

	async #cancelJob(run: ExportRun, jobId: string): Promise<void> {
		try {
			const reply = await daemon.cancelJob(jobId);
			// Running workers can acknowledge the signal before exiting. Keep polling for their result.
			if (this.#finished(reply)) this.#show(run, reply);
		} catch (error) {
			if (this.#run !== run || this.store.get().status !== "running") return;
			run.cancelRequested = false;
			this.store.set((s) => ({ ...s, error: errorMessage(error) }));
		}
	}

	stop(): void {
		this.#stopped = true;
	}

	#finished(
		job: JobRecord,
	): job is JobRecord & { status: "done" | "failed" | "canceled" } {
		return (
			job.status === "done" ||
			job.status === "failed" ||
			job.status === "canceled"
		);
	}

	#show(run: ExportRun, job: JobRecord): void {
		// Either request can confirm the outcome. A delayed reply from an older run cannot replace it.
		if (this.#run !== run) return;
		const finished = this.#finished(job);
		if (finished) this.#run = undefined;
		const file =
			job.status === "done" && typeof job.result?.file === "string"
				? job.result.file
				: null;
		const audioFile =
			job.status === "done" && typeof job.result?.audio_file === "string"
				? job.result.audio_file
				: null;
		this.store.set((s) => ({
			...s,
			jobId: job.id,
			status: finished ? job.status : "running",
			progress: job.progress,
			message: job.message,
			file,
			audioFile,
			error: jobErrorMessage(job),
		}));
	}
}
