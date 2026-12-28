// 프로젝트 포스터 (#1957, glossary): the picture a video card shows (모든 영상, the 홈's 이어서 만들기 줄) is one real frame of
// the project's document at core POSTER_AT, drawn by the export's renderer in a worker process (export/poster.ts: the
// same planner, text table and hidden-Chromium compositor as preview and export). The daemon keeps it in its data
// folder, `<data>/cache/posters/<folder key>/<document hash>.jpg`: never in the project folder and never in a CapCut
// draft folder (a draft project is drawn from the daemon's working copy; its draft is neither read nor written here).
// It is made when a client asks (the card came into view), one at a time on a lane of its own: not the job queue, so
// no job record, no `job` event, no daemon activity and never a place ahead of an export. Only the newest picture of a
// folder is kept. The key is the document hash, not the revision: the revision counts from 0 again at every daemon
// start, so `r3` after a restart can be another document.
//   ready    the picture of the document as it is committed now
//   pending  queued or drawing: ask again
//   none     nothing to show: an empty document, a blank frame at that moment, files or fonts that frame needs and the
//            renderer cannot read, a draw that failed or took longer than POSTER_TIME_LIMIT_MS. Remembered for that
//            document state in memory only, so the next edit or the next daemon start tries again.
// Only what the poster frame shows is checked and prepared: a missing file or font elsewhere in the document does not
// stop the poster, and only the clips on screen at that moment are made playable (a ProRes clip elsewhere is not).
// A draw always ends: it is cancelled after the time limit, when a newer document state of its folder is asked for,
// and when the daemon stops (queued draws never start then). A draw of a state that is no longer the project's current
// one leaves nothing behind (no picture, no "none").
import { createHash } from "node:crypto";
import {
	existsSync,
	mkdirSync,
	readdirSync,
	realpathSync,
	renameSync,
	rmSync,
	statSync,
} from "node:fs";
import { join } from "node:path";
import { hashDocument, type VideoDocument } from "@fishcut/core/document";
import type { Json } from "@fishcut/core/kernel";
import { Planner, type TextBlock } from "@fishcut/core/planner";
import { posterFrame } from "@fishcut/core/templates/poster";
import { findElectron } from "./export/electron.ts";
import { fontDirs, pickFont, scanFonts } from "./export/fonts.ts";
import { exportSources, projectFile, SourceError } from "./export/sources.ts";
import { FINISHED, type Job, JobQueue, type JobType } from "./jobs.ts";
import type { Project } from "./project.ts";

export const POSTER_JOB = "poster.render";

/**
 * Longest a draw may take, queue wait not counted (agent-made, #1957). One draw takes about 0.6-0.7 s on an M5 Pro, the
 * first after a daemon start about 2.4 s; a clip on screen that must first be made playable (ProRes, alpha) takes
 * longer once. A renderer or ffmpeg that hangs would otherwise hold the lane (one draw at a time) for every card.
 */
export const POSTER_TIME_LIMIT_MS = 60_000;

/** Why a project has no poster now. */
export type PosterMissing = "empty" | "blank" | "unreadable" | "failed";

export type PosterState =
	| { readonly status: "ready"; readonly hash: string; readonly file: string }
	| { readonly status: "pending"; readonly hash: string }
	| {
			readonly status: "none";
			readonly hash: string;
			readonly reason: PosterMissing;
			readonly message: string;
	  };

/** The cache folder of one project folder: a hash of its path, so it outlives the daemon and the document id. */
export function posterKey(projectDir: string): string {
	return createHash("sha256").update(projectDir).digest("hex").slice(0, 16);
}

/**
 * What the frame `frame` draws: the picture assets on screen and the text fonts (family, weight) it lays out. The frame
 * is planned with a layouter that only records its requests (no font is opened here); the renderer plans it again with
 * the real one.
 */
export function posterNeeds(
	doc: VideoDocument,
	frame: number,
): { assets: Set<string>; fonts: { family: string; weight: number }[] } {
	const fonts = new Map<string, { family: string; weight: number }>();
	const empty: TextBlock = {
		lines: [],
		glyphs: [],
		widths: [],
		baseline: 0,
		height: 0,
	};
	const plan = new Planner(doc, {
		text: (r) => {
			fonts.set(`${r.family}#${r.weight}`, {
				family: r.family,
				weight: r.weight,
			});
			return empty;
		},
	}).frame(frame);
	const assets = new Set<string>();
	for (const op of plan.ops)
		if (op.kind === "video" || op.kind === "image") assets.add(op.source);
	return { assets, fonts: [...fonts.values()] };
}

/** What a poster is drawn from: an open project, or a CapCut draft read for its picture (project-versions.ts, #2205). */
export interface PosterSource {
	readonly id: string;
	/** The folder the document's files are under. */
	readonly dir: string;
	readonly revision: number;
	readonly history: { readonly committedDoc: VideoDocument };
}

interface Drawing {
	readonly project: PosterSource;
	readonly key: string;
	readonly hash: string;
	readonly out: string;
	timer?: ReturnType<typeof setTimeout>;
	timedOut?: boolean;
}

export interface PosterOptions {
	/** The worker program; tests point it at a stand-in. */
	readonly worker?: string;
	/** Default POSTER_TIME_LIMIT_MS; tests shorten it. */
	readonly timeLimitMs?: number;
}

/** Internal job type of the poster lane: the params come from ProjectPosters only (not reachable from `POST jobs`). */
const posterJob: JobType = {
	type: POSTER_JOB,
	description:
		"Draw a project's poster: one frame of the document with the export's renderer, as a small JPEG in the data folder (internal)",
	prepare(_project, params) {
		return { worker: params, finish: (_target, result) => result };
	},
};

export class ProjectPosters {
	/** `<data>/cache/posters`. */
	readonly dir: string;
	readonly #queue: JobQueue;
	readonly #timeLimitMs: number;
	readonly #hashes = new WeakMap<
		PosterSource,
		{ revision: number; hash: string }
	>();
	/** The last "none" of each folder key, for the document state it was found for. */
	readonly #none = new Map<
		string,
		{ hash: string; reason: PosterMissing; message: string }
	>();
	/** What each queued or running job draws, by job id. */
	readonly #drawing = new Map<string, Drawing>();
	/** Newer viewport requests should jump ahead of stale cards still waiting in the poster lane. */
	#priority = 0;
	#stopped = false;

	constructor(
		readonly dataDir: string,
		options: PosterOptions = {},
	) {
		this.dir = join(dataDir, "cache", "posters");
		this.#timeLimitMs = options.timeLimitMs ?? POSTER_TIME_LIMIT_MS;
		// one draw at a time: a wall of cards never fills the machine while a preview or an export runs
		this.#queue = new JobQueue(
			dataDir,
			(job) => this.#changed(job),
			1,
			[posterJob],
			options.worker,
		);
	}

	/** The poster jobs still queued or running (finished ones are forgotten). */
	jobs(): Job[] {
		return this.#queue.list();
	}

	/** The committed document's hash, computed once per revision. */
	#hashOf(project: PosterSource, doc: VideoDocument): string {
		const seen = this.#hashes.get(project);
		if (seen?.revision === project.revision) return seen.hash;
		const hash = hashDocument(doc);
		this.#hashes.set(project, { revision: project.revision, hash });
		return hash;
	}

	#location(project: PosterSource) {
		const hash = this.#hashOf(project, project.history.committedDoc);
		const key = posterKey(project.dir);
		const folder = join(this.dir, key);
		return { hash, key, folder, file: join(folder, `${hash}.jpg`) };
	}

	/** Only a finished JPEG for the current committed document; never schedules a render. */
	cached(
		project: PosterSource,
	): Extract<PosterState, { status: "ready" }> | undefined {
		const { hash, key, file } = this.#location(project);
		if (!existsSync(file)) return;
		try {
			const expected = join(
				realpathSync(this.dataDir),
				"cache",
				"posters",
				key,
				`${hash}.jpg`,
			);
			if (realpathSync(file) === expected && statSync(expected).isFile())
				return { status: "ready", hash, file: expected };
		} catch {
			/* A newer document's poster can replace the file between reads. */
		}
	}

	/** Reads or schedules a render for the current committed document. */
	state(project: PosterSource): PosterState {
		const doc = project.history.committedDoc;
		const { hash, key, folder, file } = this.#location(project);
		if (existsSync(file)) return { status: "ready", hash, file };
		const none = this.#none.get(key);
		if (none?.hash === hash) return { status: "none", ...none };
		const drawing = [...this.#drawing.entries()].filter(
			([, d]) => d.key === key,
		);
		if (drawing.some(([, d]) => d.hash === hash))
			return { status: "pending", hash };
		if (this.#stopped)
			return {
				status: "none",
				hash,
				reason: "failed",
				message: "the daemon is stopping",
			};
		const missing = (reason: PosterMissing, message: string): PosterState => {
			this.#none.set(key, { hash, reason, message });
			this.#keepOnly(folder, undefined);
			return { status: "none", hash, reason, message };
		};
		let frame: number | null;
		let needs: ReturnType<typeof posterNeeds>;
		try {
			frame = posterFrame(doc);
			if (frame === null)
				return missing("empty", "the document has no segments to draw");
			needs = posterNeeds(doc, frame);
		} catch (error) {
			return missing("failed", (error as Error).message);
		}
		let visual: ReturnType<typeof exportSources>["visual"];
		try {
			// the pictures on screen at that moment, as `frames.render` reads them: a missing sound file, or a picture
			// file of another moment, does not stop the poster (exportSources asks only for what `fileOf` resolves)
			const all = exportSources(
				doc,
				(m) => (needs.assets.has(m.id) ? projectFile(project.dir, m) : ""),
				{ video: true },
			).visual;
			visual = Object.fromEntries(
				Object.entries(all).filter(([id]) => needs.assets.has(id)),
			);
		} catch (error) {
			if (error instanceof SourceError)
				return missing("unreadable", error.message);
			throw error;
		}
		const dirs = fontDirs(project.dir);
		const fonts = scanFonts(dirs);
		const families = [
			...new Set(
				needs.fonts
					.filter((f) => !pickFont(fonts, f.family, f.weight))
					.map((f) => f.family),
			),
		];
		if (families.length > 0)
			return missing("unreadable", `no font file for ${families.join(", ")}`);
		try {
			findElectron();
		} catch (error) {
			// no renderer on this machine: no worker is started for a draw that cannot run
			return missing("failed", (error as Error).message);
		}
		// a newer state of this folder is asked for: the draws of older states are of no use any more
		for (const [id] of drawing) this.#queue.cancel(id);
		mkdirSync(folder, { recursive: true, mode: 0o700 });
		const out = join(
			folder,
			`${hash}.partial-${crypto.randomUUID().slice(0, 8)}.jpg`,
		);
		// the queue reads a project's id and folder; `posterJob` reads nothing of it
		const owner = project as Project;
		const job = this.#queue.submit(
			owner,
			POSTER_JOB,
			{
				doc: doc as unknown as Json,
				sources: visual as unknown as Json,
				project_dir: project.dir,
				font_dirs: dirs,
				frame,
				out,
			},
			() => owner,
			{ local: true, priority: ++this.#priority },
		);
		if (!FINISHED.includes(job.status))
			this.#drawing.set(job.id, { project, key, hash, out });
		return { status: "pending", hash };
	}

	/** A poster job changed: its time limit starts when it runs; on its end, `#settle`. */
	#changed(job: Job): void {
		const d = this.#drawing.get(job.id);
		if (!d) return;
		if (job.status === "running" && !d.timer) {
			d.timer = setTimeout(() => {
				d.timedOut = true;
				this.#queue.cancel(job.id);
			}, this.#timeLimitMs);
			d.timer.unref?.();
			return;
		}
		if (!FINISHED.includes(job.status)) return;
		clearTimeout(d.timer);
		this.#drawing.delete(job.id);
		this.#queue.forget(job.id);
		// this runs inside the job queue's own loop: nothing may escape from here
		try {
			this.#settle(job, d);
		} catch (error) {
			try {
				rmSync(d.out, { recursive: true, force: true });
			} catch {
				// left for the next picture of this folder to remove (#keepOnly)
			}
			this.#none.set(d.key, {
				hash: d.hash,
				reason: "failed",
				message: `the poster could not be kept: ${(error as Error).message}`,
			});
		}
	}

	/** Keeps a finished draw's picture as the folder's only one, or remembers why there is none. */
	#settle(job: Job, d: Drawing): void {
		const folder = join(this.dir, d.key);
		const current =
			this.#hashOf(d.project, d.project.history.committedDoc) === d.hash;
		const result = job.result as { blank?: boolean } | null;
		if (
			current &&
			job.status === "done" &&
			result?.blank === false &&
			existsSync(d.out)
		) {
			const file = join(folder, `${d.hash}.jpg`);
			renameSync(d.out, file);
			this.#keepOnly(folder, file);
			if (this.#none.get(d.key)?.hash === d.hash) this.#none.delete(d.key);
			return;
		}
		rmSync(d.out, { force: true });
		// a draw of an older state (the document changed, or went back to a state whose picture is kept) leaves
		// nothing: its result is not this state's, and the current state's picture stays
		if (!current) return;
		if (job.status === "canceled" && !d.timedOut) return;
		this.#none.set(d.key, {
			hash: d.hash,
			...(job.status === "done"
				? {
						reason: "blank" as const,
						message: "the frame at that moment is one flat colour",
					}
				: d.timedOut
					? {
							reason: "failed" as const,
							message: `the draw took longer than ${Math.round(this.#timeLimitMs / 1000)} s and was stopped`,
						}
					: {
							reason: "failed" as const,
							message: job.error ?? "the poster could not be drawn",
						}),
		});
		this.#keepOnly(folder, undefined);
	}

	/** Removes the folder's pictures other than `file` (leaves the partial files of draws still running). */
	#keepOnly(folder: string, file: string | undefined): void {
		let names: string[];
		try {
			names = readdirSync(folder);
		} catch {
			return;
		}
		const running = new Set(
			[...this.#drawing.values()].map((d) => d.out.slice(folder.length + 1)),
		);
		for (const name of names) {
			const path = join(folder, name);
			if (path === file || running.has(name)) continue;
			try {
				rmSync(path, { recursive: true, force: true });
			} catch {
				// the next picture of this folder tries again
			}
		}
	}

	/**
	 * Cancels every poster draw (the daemon calls it when it stops): a queued one never starts, the running one's worker
	 * gets SIGTERM (it removes its scratch files). Later asks start nothing.
	 */
	stop(): void {
		this.#stopped = true;
		for (const id of [...this.#drawing.keys()]) this.#queue.cancel(id);
		this.#queue.stop();
	}
}
