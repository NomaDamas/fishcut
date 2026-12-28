// 게시 예약 in the daemon (glossary 게시 예약, #1596): `publish upload --at <time>` keeps the approved upload here and the daemon
// sends it at the time, so Instagram and TikTok (which have no schedule of their own in Fishcut) post when the person chose.
//
//   POST /api/projects/:id/publishing/schedules   {params, at}  keep an upload (params of publish.upload, with the approval)
//   GET  /api/publishing/schedules                every schedule and whether the machine is held awake
//   POST /api/publishing/schedules/:id/cancel     a schedule that has not started
//
// What the daemon promises:
//   - Nothing is sent that the person did not approve. At schedule time the approval hash is checked against the file and words
//     now (`Publisher.review`, the same check an upload makes). At the time the daemon runs the ordinary `publish.upload` job,
//     whose worker checks it again against the file and words as they are THEN; a change ends the schedule `refused`.
//   - Never early. From the time to SCHEDULE_LATE_MS after it the upload starts; later (the daemon was off, the Mac asleep) it
//     is `missed` and nothing is sent.
//   - Never twice. `firing` is saved BEFORE the job starts, so a restart never starts the same schedule again: it asks the
//     publish records what the interrupted run left (`reconcile`). The upload's own duplicate guard (claims) still applies.
//   - The machine stays awake while a schedule waits: `caffeinate -i -w <daemon pid>` (idle sleep only; closing the lid, a
//     manual sleep or a power loss can still end in `missed`).
// The state is files (`<data>/publishing/schedules/<id>.json`, core `ScheduleStore`), so a restart loses nothing.
import { randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import { basename, dirname, relative, sep } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { isPortablePath, type Json } from "@fishcut/core/kernel";
import { flatProjectOutputDirectory } from "@fishcut/core/protocol/output-folder";
import {
	compose,
	dueOf,
	type FailureStep,
	factsText,
	hasCredentials,
	PublishError,
	type PublishedState,
	type Publisher,
	type PublishRecord,
	type PublishSchedule,
	parseAt,
	type ScheduleStatus,
	type StoredFailure,
	storedFailure,
} from "@fishcut/core/publishing";
import { apiError, safeDiagnostic } from "../errors.ts";
import type { Project } from "../project.ts";
import { publishFailure, publishWorkerParams } from "./publishing.ts";
import { requestOf } from "./publishing-work.ts";

/** How the daemon stays awake while a schedule waits. */
export interface SleepHold {
	acquire(): void;
	release(): void;
	/** A hold is running now. */
	readonly held: boolean;
	/** A user-safe explanation when keeping the machine awake failed. */
	readonly error?: string;
}

/**
 * `caffeinate -i -w <pid>`: prevents idle sleep for as long as the daemon lives (`-w` ends it with the daemon, even a killed
 * one). `FISHCUT_SLEEP_HOLD` names another program (tests), `off` turns it off; other systems than macOS hold nothing.
 */
export function caffeinateHold(
	env: NodeJS.ProcessEnv = process.env,
	pid: number = process.pid,
): SleepHold {
	const named = env.FISHCUT_SLEEP_HOLD;
	const program =
		named === "off"
			? undefined
			: (named ??
				(process.platform === "darwin" ? "/usr/bin/caffeinate" : undefined));
	let child: ReturnType<typeof Bun.spawn> | undefined;
	let error: string | undefined;
	return {
		get held() {
			return child !== undefined;
		},
		get error() {
			return error;
		},
		acquire() {
			if (child || !program) return;
			try {
				const started = Bun.spawn([program, "-i", "-w", String(pid)], {
					stdin: "ignore",
					stdout: "ignore",
					stderr: "ignore",
				});
				child = started;
				error = undefined;
				void started.exited.then((code) => {
					if (child === started) child = undefined;
					if (code !== 0) {
						error =
							"Fishcut could not keep the Mac awake for scheduled publishing";
						console.error("sleep hold exited", {
							program: safeDiagnostic(program),
							code,
						});
					}
				});
			} catch (caught) {
				child = undefined;
				error = "Fishcut could not keep the Mac awake for scheduled publishing";
				console.error("sleep hold failed", {
					program: safeDiagnostic(program),
					error: safeDiagnostic(caught),
				});
			}
		},
		release() {
			const c = child;
			child = undefined;
			c?.kill();
		},
	};
}

/** How the upload job ended: the publish record, or the failure text (`code: words`, as the worker writes it). */
export type RunOutcome =
	| { readonly kind: "done"; readonly record: PublishRecord }
	| { readonly kind: "failed"; readonly error: string };

export interface SchedulerOptions {
	readonly publisher: Publisher;
	/** Starts the upload job of a schedule and resolves when it ended. A throw means the job could not start. */
	readonly run: (schedule: PublishSchedule) => Promise<RunOutcome>;
	readonly hold?: SleepHold;
	readonly now?: () => number;
	/** How often the clock is looked at (ms). Default 15 s, `FISHCUT_SCHEDULE_TICK_MS`. */
	readonly tickMs?: number;
}

/** Codes of an upload that stopped before sending because what was approved no longer holds: the schedule is `refused`. */
const REFUSED = new Set([
	"approval_mismatch",
	"approval_required",
	"bad_params",
	"duplicate",
	"no_channel",
	"no_file",
	"not_connected",
]);

/** A schedule that ended without a publish record. `unknown`: something may have been sent all the same. */
function endedWithout(
	code: string,
	message: string,
	step: FailureStep,
	published: PublishedState = "no",
): StoredFailure {
	return storedFailure(
		new PublishError(code, message, false, { published }),
		step,
	);
}

const newId = () => `sch_${randomUUID().replaceAll("-", "").slice(0, 12)}`;

export class PublishScheduler {
	readonly #o: SchedulerOptions;
	readonly #hold: SleepHold | undefined;
	readonly #now: () => number;
	readonly #inFlight = new Set<string>();
	#timer: ReturnType<typeof setTimeout> | undefined;
	#stopped = true;
	/** After `stop()`: nothing is held awake any more. */
	#closed = false;

	constructor(options: SchedulerOptions) {
		this.#o = options;
		this.#hold = options.hold;
		this.#now = options.now ?? Date.now;
	}

	get #store() {
		return this.#o.publisher.schedules;
	}

	list(): PublishSchedule[] {
		return this.#store.list();
	}

	get held(): boolean {
		return this.#hold?.held === true;
	}

	get sleepHoldError(): string | null {
		return this.#hold?.error ?? null;
	}

	/** Reconciles what a stopped daemon left, then looks at the clock now and every tick. */
	start(): void {
		this.#stopped = false;
		this.#closed = false;
		for (const s of this.#store.list())
			if (s.status === "firing") this.#settleInterrupted(s);
		this.tick();
		this.#arm();
	}

	stop(): void {
		this.#stopped = true;
		this.#closed = true;
		if (this.#timer) clearTimeout(this.#timer);
		this.#timer = undefined;
		this.#hold?.release();
	}

	#arm(): void {
		if (this.#stopped) return;
		const every = this.#o.tickMs ?? 15_000;
		this.#timer = setTimeout(() => {
			try {
				this.tick();
			} catch (error) {
				console.error("scheduled publish tick failed", {
					error: safeDiagnostic(error),
				});
			}
			this.#arm();
		}, every);
		this.#timer.unref?.();
	}

	/** Looks at every waiting schedule against the clock: fires the due ones, ends the missed ones, holds the machine awake. */
	tick(): void {
		const now = this.#now();
		try {
			for (const s of this.#store.list()) {
				if (s.status !== "scheduled" || this.#inFlight.has(s.id)) continue;
				const due = dueOf(Date.parse(s.at), now);
				if (due.kind === "missed")
					this.#save(s, "missed", {
						error: endedWithout(
							"missed",
							`the time passed ${Math.round(due.lateMs / 60_000)} minutes ago while the daemon was off or the Mac asleep: nothing was sent (decide a new time)`,
							"schedule",
						),
					});
				else if (due.kind === "fire") void this.#fire(s);
			}
		} catch (error) {
			console.error("scheduled publish state could not be read", {
				error: safeDiagnostic(error),
			});
		}
		this.#sync();
	}

	/** The machine is held awake exactly while a schedule waits or runs. */
	#sync(): void {
		if (!this.#hold) return;
		let live = false;
		try {
			live = this.#store
				.list()
				.some((s) => s.status === "scheduled" || s.status === "firing");
		} catch (error) {
			console.error(
				"scheduled publish state could not be read for sleep hold",
				{
					error: safeDiagnostic(error),
				},
			);
			try {
				this.#hold.release();
			} catch (releaseError) {
				console.error("sleep hold release failed", {
					error: safeDiagnostic(releaseError),
				});
			}
			return;
		}
		try {
			if (live && !this.#closed) this.#hold.acquire();
			else this.#hold.release();
		} catch (error) {
			console.error("sleep hold update failed", {
				error: safeDiagnostic(error),
			});
		}
	}

	#save(
		s: PublishSchedule,
		status: ScheduleStatus,
		extra: Partial<PublishSchedule> = {},
	): PublishSchedule {
		const next: PublishSchedule = {
			...s,
			...extra,
			status,
			updatedAt: new Date(this.#now()).toISOString(),
		};
		this.#store.save(next);
		if (next.error)
			console.error("scheduled publish did not finish", {
				schedule: next.id,
				status,
				...(next.recordId ? { record: next.recordId } : {}),
				code: next.error.code,
				service: factsText(next.error.failure?.service) || "no numbers",
			});
		return next;
	}

	/**
	 * Keeps an upload for its time. The approval is checked now exactly as an upload checks it (same review identity, same
	 * file hash), so a wrong hash is refused here and not found out at the time. `params` are those of `publish.upload`.
	 */
	async create(
		project: Project,
		params: { readonly [key: string]: Json },
		at: string,
	): Promise<PublishSchedule> {
		let atMs: number;
		try {
			atMs = Date.parse(parseAt(at, "api"));
		} catch (error) {
			throw publishFailure(error);
		}
		if (atMs <= this.#now())
			throw apiError(
				400,
				"bad_params",
				"the time is not in the future: send now with `publish upload` without --at",
			);
		if (params.publish_at !== undefined)
			throw apiError(
				400,
				"bad_params",
				"Choose either YouTube publish_at or daemon scheduling with --at, not both",
			);
		const publisher = this.#o.publisher;
		const worker = publishWorkerParams(project, params, publisher, true);
		const { request, file } = requestOf(publisher, worker);
		const channel = request.channel;
		// TikTok's scheduled review checks the grant under the channel lock.
		// For other services, ask only whether this channel has a credential.
		if (
			channel.platform !== "tiktok" &&
			!hasCredentials(publisher.vault, channel.id)
		)
			throw apiError(
				400,
				"not_connected",
				"the channel is not connected (no token in the keychain); connect it again",
			);
		// A live TikTok check can refuse the Direct Post or inbox grant before a review exists (#1884).
		const reviewed = await publisher
			.review(request, file, { scheduled: true })
			.catch((error) => {
				throw publishFailure(error);
			});
		if (reviewed.review.problems.length)
			throw apiError(
				400,
				"bad_params",
				`not scheduled: ${reviewed.review.problems.join("; ")}`,
			);
		if (worker.approval !== reviewed.review.hash)
			throw apiError(
				400,
				"approval_mismatch",
				"not scheduled: the approval does not match this exact review (a word, setting or the file changed); review again",
			);
		const twin = this.#store
			.list()
			.find(
				(s) =>
					s.channelId === channel.id &&
					s.approval === reviewed.review.hash &&
					(s.status === "scheduled" || s.status === "firing"),
			);
		if (twin)
			throw apiError(
				409,
				"already_scheduled",
				`this exact upload is already scheduled (${twin.id}, ${twin.at}); cancel it first to change the time`,
				{ next: ["publish", "schedule", "cancel", twin.id] },
			);
		const pinnedParams: Record<string, Json> = {
			...params,
			channel: channel.id,
			approval: reviewed.review.hash,
		};
		if (params.result_file === undefined) {
			const rel = relative(realpathSync(project.dir), file)
				.split(sep)
				.join("/");
			if (isPortablePath(rel)) pinnedParams.file = rel;
			else {
				const flat = flatProjectOutputDirectory(project.dir);
				if (flat && dirname(file) === flat) pinnedParams.file = file;
				else
					pinnedParams.result_file = {
						folder: "renders",
						name: basename(file),
					};
			}
		}
		// Hashing and the live creator check can outlast the chosen time or a
		// channel connection. Recheck the local snapshot without reading tokens.
		const current = publisher.store.channel(channel.id);
		if (
			!current ||
			current.platform !== channel.platform ||
			current.account?.id !== channel.account?.id ||
			current.connectedAt !== channel.connectedAt ||
			!isDeepStrictEqual(current.defaults, channel.defaults)
		)
			throw apiError(
				409,
				"approval_mismatch",
				"the channel changed during review; check the connection and review again",
			);
		const checkedAt = this.#now();
		if (atMs <= checkedAt)
			throw apiError(
				400,
				"bad_params",
				"the scheduled time passed during review; choose a future time",
			);
		const now = new Date(checkedAt).toISOString();
		const schedule: PublishSchedule = {
			id: newId(),
			at: new Date(atMs).toISOString(),
			createdAt: now,
			project: project.dir,
			channelId: channel.id,
			platform: channel.platform,
			title: compose(request).title,
			// the reviewed file is pinned (a newer export later is another file, not this approval)
			params: pinnedParams,
			approval: reviewed.review.hash,
			status: "scheduled",
			updatedAt: now,
		};
		this.#store.save(schedule);
		this.#sync();
		return schedule;
	}

	/** Cancels a schedule that has not started; one that is sending or ended is told as it is. */
	cancel(id: string): PublishSchedule {
		const s = this.#store.get(id);
		if (!s)
			throw apiError(404, "no_schedule", `no schedule "${id}"`, {
				next: ["publish", "schedule", "list"],
			});
		if (s.status === "canceled") return s;
		if (s.status !== "scheduled")
			throw apiError(
				409,
				"not_cancelable",
				s.status === "firing"
					? "this schedule is already sending; see `publish records`"
					: `this schedule already ended (${s.status})`,
			);
		const next = this.#save(s, "canceled");
		this.#sync();
		return next;
	}

	async #fire(s: PublishSchedule): Promise<void> {
		this.#inFlight.add(s.id);
		let running = s;
		try {
			// written before the job starts: a daemon that stops from here on never starts the same schedule again
			running = this.#save(s, "firing", {
				startedAt: new Date(this.#now()).toISOString(),
			});
			const outcome = await this.#o.run(running);
			if (outcome.kind === "done") this.#settleRecord(running, outcome.record);
			else this.#settleFailure(running, outcome.error);
		} catch (error) {
			const e = error as { body?: { code?: string }; message?: string };
			console.error("scheduled publish failed", {
				schedule: s.id,
				error: safeDiagnostic(error),
			});
			try {
				this.#settleFailure(
					running,
					`${e.body?.code ?? "unexpected"}: ${e.message ?? "the upload could not start"}`,
				);
			} catch (saveError) {
				console.error("scheduled publish failure could not be saved", {
					schedule: s.id,
					error: safeDiagnostic(saveError),
				});
			}
		} finally {
			this.#inFlight.delete(s.id);
			this.#sync();
		}
	}

	/**
	 * What a publish record says about the schedule: `complete` is sent; `failed` is a clean failure (nothing was sent, the
	 * upload released its claim); `uncertain` and `uploading` (a worker that is still or no longer there) may have gone
	 * through and stay `uncertain`.
	 */
	#settleRecord(s: PublishSchedule, record: PublishRecord): void {
		if (record.status === "complete")
			this.#save(s, "sent", { recordId: record.id });
		else
			this.#save(s, record.status === "failed" ? "failed" : "uncertain", {
				recordId: record.id,
				...(record.error ? { error: record.error } : {}),
			});
	}

	/** A job that ended without a record: refused when the approval no longer held, else what the records say, else failed. */
	#settleFailure(s: PublishSchedule, text: string): void {
		const m = /^([a-z_]+): ([\s\S]*)$/.exec(text);
		const code = m?.[1] ?? "unexpected";
		const message = m?.[2] ?? text;
		if (REFUSED.has(code)) {
			this.#save(s, "refused", {
				// a duplicate was not sent now, but an earlier send of the same render may be there
				error: endedWithout(
					code,
					message,
					"check",
					code === "duplicate" ? "unknown" : "no",
				),
			});
			return;
		}
		const left = this.#recordOf(s);
		if (left) {
			this.#settleRecord(s, left);
			return;
		}
		// the record is written before anything is sent: without one nothing was
		this.#save(s, "failed", {
			error: endedWithout(code, message, "schedule"),
		});
	}

	/** The record an interrupted run left, if any (written by the worker after `startedAt`, for this channel and approval). */
	#recordOf(s: PublishSchedule): PublishRecord | undefined {
		const since = s.startedAt ?? s.createdAt;
		return this.#o.publisher.store
			.records()
			.find(
				(r) =>
					r.channelId === s.channelId &&
					r.approval === s.approval &&
					r.createdAt >= since,
			);
	}

	/** A `firing` schedule found at start: the daemon stopped while it ran. Never started again. */
	#settleInterrupted(s: PublishSchedule): void {
		const left = this.#recordOf(s);
		if (left) {
			this.#settleRecord(s, left);
			return;
		}
		this.#save(s, "failed", {
			error: endedWithout(
				"interrupted",
				"the daemon stopped while this was starting and no publish record exists: it is not sent again (check `publish records`, then schedule it anew)",
				"schedule",
				// the upload's own process may have outlived the daemon
				"unknown",
			),
		});
	}
}

/** The schedule routes that need no project (`GET` the list, `POST` a cancel); undefined when the path is not one. */
export function scheduleRoute(
	method: string,
	parts: readonly string[],
	scheduler: PublishScheduler,
): Json | undefined {
	if (
		parts[0] !== "api" ||
		parts[1] !== "publishing" ||
		parts[2] !== "schedules"
	)
		return undefined;
	if (method === "GET" && parts.length === 3)
		return {
			ok: true,
			schedules: scheduler.list() as unknown as Json,
			sleep_hold: scheduler.held,
			sleep_hold_error: scheduler.sleepHoldError,
		};
	if (method === "POST" && parts.length === 5 && parts[4] === "cancel")
		return {
			ok: true,
			schedule: scheduler.cancel(
				decodeURIComponent(parts[3] ?? ""),
			) as unknown as Json,
		};
	return undefined;
}
