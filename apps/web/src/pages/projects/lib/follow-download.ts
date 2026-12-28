// The download of one reference as a device follows it (#2717). A device may not read or stop a job by its id, so how it
// goes is what the project's event stream says. The stream is opened first; at every `hello` (the first, and one after
// each break) the document is read: a video that is there already is done, else the job is asked for. Asking again while
// it runs gives the same job back, which is what makes a lost answer safe to repeat.
import type { VideoDocument } from "@fishcut/core/document";
import { type JobRecord, jobStatusText, unanswered } from "@/shared/api";
import { errorMessage } from "@/shared/lib";
import { referenceOfCandidate } from "./discovery-views.ts";

/** What the follower reaches the daemon through; a test hands in its own. */
export interface DownloadPort {
	/** The project's event stream (`windowEvents`). */
	events(projectId: string): {
		addEventListener(type: string, listener: (event: Event) => void): void;
		close(): void;
		onerror: ((event: Event) => void) | null;
	};
	read(projectId: string): Promise<Pick<VideoDocument, "assets">>;
	/** `reference.download` of the link; the job that runs it. */
	start(projectId: string, url: string): Promise<JobRecord>;
}

export interface DownloadState {
	/** 0..1 as the job says it, null while it has said none. */
	progress: number | null;
	/** The Mac does not answer; it is asked again by itself. */
	lost: boolean;
}

export interface Download {
	/** The reference asset's id (undefined: the job ended without naming one). Rejects with why it did not arrive. */
	done: Promise<string | undefined>;
	/** Stops following: the job goes on, and `done` stays open. */
	stop(): void;
}

export function followDownload(
	port: DownloadPort,
	{
		projectId,
		candidate,
		onChange,
		retryMs = 2000,
	}: {
		projectId: string;
		candidate: { id: string; url: string };
		onChange(state: DownloadState): void;
		/** The wait before a request that got no answer is sent again. */
		retryMs?: number;
	},
): Download {
	/** Every job the stream has told of, also before the answer that says which one is ours. */
	const told = new Map<string, JobRecord>();
	const ours = new Set<string>();
	const state: DownloadState = { progress: null, lost: false };
	let over = false;
	let looking = false;
	let again = false;
	let retry: ReturnType<typeof setTimeout> | undefined;
	let resolve: (referenceId: string | undefined) => void = () => {};
	let reject: (error: Error) => void = () => {};
	const done = new Promise<string | undefined>((yes, no) => {
		resolve = yes;
		reject = no;
	});
	const stream = port.events(projectId);
	const say = () => onChange({ ...state });
	const end = () => {
		over = true;
		clearTimeout(retry);
		stream.close();
	};
	const finish = (referenceId: string | undefined) => {
		if (over) return;
		end();
		resolve(referenceId);
	};
	const fail = (why: string) => {
		if (over) return;
		end();
		reject(new Error(why));
	};
	const hear = (job: JobRecord) => {
		if (over) return;
		if (job.status === "done") {
			const id = job.result?.reference_id;
			finish(typeof id === "string" ? id : undefined);
		} else if (job.status === "failed" || job.status === "canceled")
			fail(
				// the daemon's text of a cancel is the English "cancelled": the status word says it
				(job.status === "canceled" ? null : job.error) ??
					`내려받기 ${jobStatusText(job.status)}`,
			);
		else {
			state.progress = job.progress > 0 ? job.progress : null;
			say();
		}
	};
	/** One pass at a time: a `hello` that comes during one runs one more after it. */
	const look = async () => {
		if (over) return;
		if (looking) {
			again = true;
			return;
		}
		looking = true;
		clearTimeout(retry);
		try {
			const had = referenceOfCandidate(await port.read(projectId), candidate);
			if (had) finish(had.id);
			// the stream may have ended it while the document was read
			if (over) return;
			const job = await port.start(projectId, candidate.url);
			if (over) return;
			ours.add(job.id);
			state.lost = false;
			// what the stream said while the answer was on its way is newer than the answer
			hear(told.get(job.id) ?? job);
		} catch (error) {
			if (over) return;
			if (!unanswered(error)) {
				fail(errorMessage(error));
				return;
			}
			state.lost = true;
			say();
			retry = setTimeout(() => void look(), retryMs);
		} finally {
			looking = false;
			if (again) {
				again = false;
				void look();
			}
		}
	};
	stream.addEventListener("hello", () => {
		if (over) return;
		state.lost = false;
		say();
		void look();
	});
	stream.addEventListener("job", (event) => {
		let job: JobRecord;
		try {
			job = JSON.parse((event as MessageEvent<string>).data) as JobRecord;
		} catch {
			return;
		}
		told.set(job.id, job);
		if (ours.has(job.id)) hear(job);
	});
	stream.addEventListener("closed", () => fail("Mac에서 영상이 닫혔습니다."));
	stream.onerror = () => {
		if (over) return;
		state.lost = true;
		say();
	};
	return { done, stop: end };
}
