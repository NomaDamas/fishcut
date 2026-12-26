// Which code a daemon runs, and how a client tells that the daemon runs a different build than the client's own program
// folder (#1014; which side is older is not decided, and a daemon of another program folder is never restarted over a
// difference, #1812 / apps/cli/README.md "빌드가 다른 데몬"). No I/O: the daemon and the CLI compute an identity (apps/server/src/build.ts), the web build embeds one
// (apps/web/build.ts), and all of them compare with these functions.
//
// Two parts, because a git sha alone misses a dirty working tree: a day of uncommitted edits keeps HEAD where it
// was. The source stamp hashes the files the daemon process runs (apps/server, packages/core, bun.lock, tests and
// Markdown left out), so any edit to them changes it, a commit that touches only docs does not.

export interface BuildIdentity {
	/** git HEAD of the checkout (or FISHCUT_BUILD_SHA); "unknown" without git. */
	readonly git_sha: string;
	/** Hash of the daemon's source files as they were read (or FISHCUT_BUILD_STAMP). */
	readonly source_stamp: string;
}

/** What a restart would cut short. Every count 0 = idle (`isIdle`). */
export interface DaemonActivity {
	/** Jobs queued or running (a restart kills their workers). */
	readonly jobs: number;
	/** Project agent turns queued or running, omitted by older daemons. */
	readonly agent_turns?: number;
	/** Open gestures (a drag in progress; a restart drops it). */
	readonly gestures: number;
	/** Open event streams of this computer's windows (their session ends with the daemon, so a restart cuts them). */
	readonly streams: number;
	/**
	 * Open event streams of phones (the Tailscale address, the same Wi-Fi). Told, never a reason to keep a daemon: the
	 * address outlives a restart and the page connects again by itself (#2509). Omitted when 0 and by older daemons,
	 * which count phones in `streams`.
	 */
	readonly phones?: number;
	/** Projects whose newest revision is not on disk (the last autosave failed). */
	readonly unsaved: number;
}

export type BuildDifference = "git_sha" | "source_stamp";

const known = (v: unknown): v is string =>
	typeof v === "string" && v !== "" && v !== "unknown";

/**
 * How a daemon's build (its /health fields) differs from `local`; empty when it runs the same code. A daemon from
 * before #1014 answers no `source_stamp`, so only its git sha can tell.
 */
export function buildDifferences(
	daemon: { readonly git_sha?: unknown; readonly source_stamp?: unknown },
	local: BuildIdentity,
): BuildDifference[] {
	const out: BuildDifference[] = [];
	if (known(daemon.git_sha) && known(local.git_sha))
		if (daemon.git_sha !== local.git_sha) out.push("git_sha");
	if (known(daemon.source_stamp) && known(local.source_stamp))
		if (daemon.source_stamp !== local.source_stamp) out.push("source_stamp");
	return out;
}

/** The activity a /health answer reports, or undefined when it reports none (a daemon from before #1014). */
export function activityOf(health: {
	readonly activity?: unknown;
}): DaemonActivity | undefined {
	const a = health.activity as { [key: string]: unknown } | undefined;
	if (typeof a !== "object" || a === null) return undefined;
	const n = (k: string) => (typeof a[k] === "number" ? (a[k] as number) : NaN);
	const out = {
		jobs: n("jobs"),
		...(a.agent_turns === undefined ? {} : { agent_turns: n("agent_turns") }),
		gestures: n("gestures"),
		streams: n("streams"),
		...(a.phones === undefined ? {} : { phones: n("phones") }),
		unsaved: n("unsaved"),
	};
	return Object.values(out).every(Number.isFinite) ? out : undefined;
}

export function isIdle(activity: DaemonActivity): boolean {
	return activity.streams === 0 && !hasWork(activity);
}

/**
 * Work a restart would lose: a job, an agent turn, a drag, a project that is not on disk. An open window is not work.
 * fishcut.app restarts a daemon of a different build as soon as this is false, whatever windows are open (#2509).
 */
export function hasWork(activity: DaemonActivity): boolean {
	return (
		activity.jobs > 0 ||
		(activity.agent_turns ?? 0) > 0 ||
		activity.gestures > 0 ||
		activity.unsaved > 0
	);
}

/** "1 job, 2 open windows" for messages; the parts that are not 0. */
export function describeActivity(activity: DaemonActivity): string {
	const parts: string[] = [];
	const add = (n: number, one: string, many: string) => {
		if (n > 0) parts.push(`${n} ${n === 1 ? one : many}`);
	};
	add(activity.jobs, "job", "jobs");
	add(activity.agent_turns ?? 0, "agent turn", "agent turns");
	add(activity.gestures, "open drag", "open drags");
	add(activity.streams, "open window stream", "open window streams");
	add(activity.unsaved, "unsaved project", "unsaved projects");
	return parts.length > 0 ? parts.join(", ") : "idle";
}

export const short = (v: unknown): string =>
	typeof v === "string" ? v.slice(0, 12) : "unknown";
