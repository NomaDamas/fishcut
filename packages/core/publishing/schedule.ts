// 게시 예약 (glossary): "send this approved upload at this time". The person reviews, gets the approval hash, and gives it
// back with a time (`publish upload --approve <hash> --at <time>`); the daemon (apps/server/src/publishing/publish-schedule.ts) keeps the
// schedule here and, at the time, runs the same `publish.upload` job an immediate upload runs, so the approval is checked
// again against the file and words as they are THEN. This file holds what needs no daemon: the shape, the time window, the
// text of a time, and the store (`<data>/publishing/schedules/<id>.json`, one file each, the daemon is the only writer; no
// token or secret is in it).
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Json } from "../kernel/index.ts";
import type { StoredFailure } from "./failure.ts";
import { isMissing } from "./http.ts";
import { publishingStorageError, writeAtomic } from "./store.ts";
import { type Platform, PublishError } from "./types.ts";

/** A schedule more than this late is not sent: it is `missed` (a late post is for the person to decide again). */
export const SCHEDULE_LATE_MS = 30 * 60_000;

/**
 * scheduled   waiting for its time
 * firing      its time came and the upload job was started (written BEFORE the job, so a restart never starts it twice)
 * sent        the upload is complete (`recordId`)
 * uncertain   the upload may have gone through (`recordId`); never repeated
 * failed      the job ended without sending (`error`)
 * refused     the approval no longer matched (file, words or settings changed), or the render was already sent; nothing sent
 * missed      the time passed by more than SCHEDULE_LATE_MS (daemon off or machine asleep); nothing sent
 * canceled    the person canceled it
 */
export type ScheduleStatus =
	| "scheduled"
	| "firing"
	| "sent"
	| "uncertain"
	| "failed"
	| "refused"
	| "missed"
	| "canceled";

/** Statuses a schedule never leaves. */
export const SCHEDULE_ENDED: readonly ScheduleStatus[] = [
	"sent",
	"uncertain",
	"failed",
	"refused",
	"missed",
	"canceled",
];

export interface PublishSchedule {
	readonly id: string;
	/** When to send: an instant, ISO 8601 in UTC. */
	readonly at: string;
	readonly createdAt: string;
	/** The project folder (the job needs the project open; the daemon opens it at the time). */
	readonly project: string;
	readonly channelId: string;
	readonly platform: Platform;
	readonly title: string;
	/** The params of `publish.upload` as they were approved: `file` is pinned to the reviewed file, `approval` is the hash. */
	readonly params: { readonly [key: string]: Json };
	readonly approval: string;
	readonly status: ScheduleStatus;
	readonly updatedAt: string;
	/** When the upload job was started (status `firing` and after). */
	readonly startedAt?: string;
	/** The publish record the upload left (status `sent`, `uncertain`). */
	readonly recordId?: string;
	/** Why it did not send: a code and words, never a token. */
	readonly error?: StoredFailure;
}

export type Due =
	| { readonly kind: "wait"; readonly ms: number }
	| { readonly kind: "fire" }
	| { readonly kind: "missed"; readonly lateMs: number };

/**
 * What to do with a schedule at `now` (both in epoch ms). Never early: before `at` it waits, so a clock that jumps or a timer
 * that wakes early cannot send early (stricter than the ~2 minutes the hand-made launchd scripts allowed). From `at` to
 * SCHEDULE_LATE_MS after it, it fires. Later than that it is missed.
 */
export function dueOf(atMs: number, nowMs: number): Due {
	if (nowMs < atMs) return { kind: "wait", ms: atMs - nowMs };
	const late = nowMs - atMs;
	return late > SCHEDULE_LATE_MS
		? { kind: "missed", lateMs: late }
		: { kind: "fire" };
}

const AT =
	/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?(?:(Z)|([+-])(\d{2}):?(\d{2}))?$/;

// An explicit REST timestamp names an instant, independently of the scheduling computer's time zone.
const ISO_WITH_OFFSET =
	/^([+-]\d{6}|\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?(?:(Z)|([+-])(\d{2}):?(\d{2}))$/i;

/**
 * The instant a `--at` text names, as ISO 8601 UTC. `2026-11-21T09:00:00+09:00` and `...Z` name it exactly; `2026-11-21 09:00`
 * or `2026-11-21T09:00` (no offset) is this computer's local time. Anything else, or a date that does not exist
 * (`2026-02-30`), is `bad_params`.
 */
export function parseAt(text: string, input: "cli" | "api" = "cli"): string {
	const value = text.trim();
	const explicit = input === "api" ? ISO_WITH_OFFSET.exec(value) : null;
	const m = explicit ?? AT.exec(value);
	const bad = () =>
		new PublishError(
			"bad_params",
			`--at is a time like 2026-11-21T09:00:00+09:00 (with the offset), or 2026-11-21 09:00 (this computer's local time); got "${text}"`,
		);
	if (!m) throw bad();
	const [y = 0, mo = 0, d = 0, h = 0, mi = 0, s = 0] = m
		.slice(1, 7)
		.map((part) => Number(part ?? 0));
	const fraction = m[7] ?? "";
	const frac = Number(fraction.slice(0, 3).padEnd(3, "0"));
	// Check the written date before 24:00 or an offset moves it to another calendar day.
	const day = new Date(0);
	day.setUTCFullYear(y, mo - 1, d);
	const midnightAtEnd =
		explicit && h === 24 && mi === 0 && s === 0 && !/[1-9]/.test(fraction);
	if (
		m[1] === "-000000" ||
		day.getUTCFullYear() !== y ||
		day.getUTCMonth() !== mo - 1 ||
		day.getUTCDate() !== d ||
		(h > 23 && !midnightAtEnd) ||
		mi > 59 ||
		s > 59
	)
		throw bad();
	let ms: number;
	if (m[8] || m[9]) {
		const offsetHours = Number(m[10] ?? 0);
		const offsetMinutes = Number(m[11] ?? 0);
		if (offsetHours > 23 || offsetMinutes > 59) throw bad();
		const offset = (m[9] === "-" ? -1 : 1) * (offsetHours * 60 + offsetMinutes);
		ms = day.getTime() + ((h * 60 + mi - offset) * 60 + s) * 1000 + frac;
	} else {
		const local = new Date(y, mo - 1, d, h, mi, s, frac);
		// A skipped local time (including a skipped date) is normalized forward by Date.
		if (
			local.getFullYear() !== y ||
			local.getMonth() !== mo - 1 ||
			local.getDate() !== d ||
			local.getHours() !== h ||
			local.getMinutes() !== mi ||
			local.getSeconds() !== s
		)
			throw bad();
		ms = local.getTime();
	}
	const instant = new Date(ms);
	if (!Number.isFinite(instant.getTime())) throw bad();
	return instant.toISOString();
}

/** YouTube publishes immediately on a past timestamp. Validate the date before
 * review and again when sending. Never infer another computer's local time. */
export function youtubePublishAt(value: unknown, now = Date.now()): string {
	const bad = (why: string) =>
		new PublishError("bad_params", `publish_at ${why}`);
	if (
		typeof value !== "string" ||
		!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/.test(
			value,
		)
	)
		throw bad("needs an ISO time with a time zone");
	let at: string;
	try {
		at = parseAt(value);
	} catch {
		// the one cause is the person's text: the sentence says what it must be
		throw bad("must be a valid date and time");
	}
	if (Date.parse(at) <= now)
		throw bad("must be in the future: a past time publishes immediately");
	return at;
}

/** The schedule files of one data folder's publishing state. The daemon is the only writer. */
export class ScheduleStore {
	constructor(readonly dir: string) {}

	#dir(): string {
		return join(this.dir, "schedules");
	}

	/** Every schedule, soonest first (an unreadable file is skipped). */
	list(): PublishSchedule[] {
		const dir = this.#dir();
		if (!existsSync(dir)) return [];
		const out: PublishSchedule[] = [];
		for (const name of readdirSync(dir).filter((n) => n.endsWith(".json"))) {
			try {
				const s = JSON.parse(
					readFileSync(join(dir, name), "utf8"),
				) as PublishSchedule;
				if (typeof s?.id !== "string" || typeof s.at !== "string")
					throw publishingStorageError();
				out.push(s);
			} catch (error) {
				if (isMissing(error)) continue;
				throw publishingStorageError(error);
			}
		}
		return out.sort(
			(a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id),
		);
	}

	get(id: string): PublishSchedule | undefined {
		return this.list().find((s) => s.id === id);
	}

	save(schedule: PublishSchedule): void {
		mkdirSync(this.#dir(), { recursive: true, mode: 0o700 });
		writeAtomic(
			join(this.#dir(), `${schedule.id}.json`),
			`${JSON.stringify(schedule, null, 2)}\n`,
		);
	}
}
