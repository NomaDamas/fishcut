// `publish` (glossary 게시, #947): connect a channel to YouTube, Instagram or TikTok, say exactly what a publish would send,
// and send it after the person's approval. Everything the CLI prints is a channel's name, a state, an address or a hash:
// never a token or a secret (they are in the keychain; the daemon reads them, this program never does).
//
//   publish status                               apps (names and presence), channels, records, keychain service
//   publish tiktok-business ...                  separate Accounts and Discovery connections (publish-business.ts)
//   publish channels                             each channel with the description its service gives (glossary 채널 설명)
//   publish profile [<channel>]                  read the description from the service again (one channel, or all connected)
//   publish app set <platform> --params {...}    your own app's ids (youtube: clientId; instagram: appId, configId; tiktok: clientKey)
//   publish app import-google --file <json>      your own Google client JSON: id to the settings, secret to the keychain
//   publish app clear <platform>                 forgets your own app's ids: new connections take the built-in app client
//   publish connect <platform> [--name N] [--params {"direct_post":true}|{"revenue":true}] [--wait]
//   publish complete <connection> [--redirect <address>] [--params {"ig_user_id":"..."}]    Instagram: your own app's
//                                                pasted sign-in, or the account to pick
//   publish connect drive [--wait]               Google Drive (#1591): where Instagram reels go so Instagram can fetch them (video_url)
//   publish disconnect <channel>                 ends the authorization, deletes the token and PRESERVES the channel's records, metrics
//                                                and channel analysis under its account (glossary 보존: TikTok and Instagram 30 days,
//                                                YouTube 7); connecting the same account again attaches them
//   publish restore <channel> --file <copy.json> --from <source channel id> [--dry-run] [--params {"other_account":true}]
//                                                merges one channel's rows of a saved GET /api/publishing/metrics answer into the channel
//   publish drive [status|disconnect]            the Google Drive connection; disconnect deletes its token here
//   publish copy [--params {...}]                the project's saved words (title, description, tags, pinned_comment, pinned_template)
//   publish channel [<channel> | none]           the channel the project's video goes to (glossary 올릴 채널, #2290) and the ones to pick from
//   publish pinned [list]                        the saved pinned comment templates (glossary 고정 댓글 템플릿, #1867)
//   publish pinned set <name> --params {"variants":{"ko":"...","en":"..."}}    create or replace one (all its variants)
//   publish pinned remove <name>                 remove one and every channel's own text for it
//   publish defaults <channel> [--params {...}]  the channel's settings (glossary 채널 기본값): no params shows them, params is a
//                                                merge-style patch (description, tags, category_id, privacy_status, pinned_variant,
//                                                pinned_overrides, voice_preset: its 기본 목소리, #2290; null clears a field)
//   publish exposure <channel> [done]            the account settings that can keep posts from being found or shared (glossary
//                                                노출 점검, #2203) and when they were last looked at; done keeps today
//   publish review <channel> [--file P] [--params JSON]       job publish.review (sends nothing); a --file outside the project is
//                                                copied into exports/ by the CLI first (import-export.ts, #1526), the daemon never takes it
//   publish upload <channel> --approve <hash> [--file P] [--params JSON] [--wait]   job publish.upload
//   publish upload <channel> --approve <hash> --at <time> [...]   keeps the approved upload; the daemon sends it at <time> (#1596)
//   publish schedule [list]                      every 게시 예약 with its status (scheduled, sent, missed, ...)
//   publish schedule cancel <id>                 a schedule that has not started
//   publish records
//   publish sync [<channel>]                 동기화 (#1674): read the channels' videos, numbers, followers and retention again
//                                            through the services' official APIs and add them to the channel analysis. Without a
//                                            channel: every connected channel
//   publish sync status                      each channel's last sync, its errors and when the daemon syncs it next
//   publish sync insights <channel>          the tables a sync keeps in the channel's own file (#1770)
//   publish metrics [<record>] [--wait]     the numbers of a finished publish (a job reads them from the service); without a record, the latest kept ones
//   publish report [--channel C] [--days 7|28|90] [--tone T] [--video POST] [--sort M] [--limit N]
//                                            the numbers of the 지표 screen (publish-report.ts, #2685); asks no service
//   publish history                         every step of the project's saved words (one per edit)
//   publish join <post> <post> | apart <post> | regroup <post>    which posts the 지표 page counts as one video (#2686)

import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import type { PostPictureWords } from "@fishcut/core/project";
import {
	ClientPathError,
	resolveClientPath,
} from "@fishcut/core/protocol/client-path";
import {
	APPENDED_BLOCKS,
	FIELDS_REJECTED,
	parseAt,
} from "@fishcut/core/publishing";
import { exposureItems } from "@fishcut/core/publishing/exposure-check";
import {
	factsText,
	failureLines,
	readFailure,
	readServiceFacts,
} from "@fishcut/core/publishing/failure";
import {
	POST_FILE_BYTES,
	POST_FILE_MIB,
} from "@fishcut/core/publishing/manage-limits";
import {
	CURVES_NEWEST,
	type PublishingMetricsRead,
} from "@fishcut/core/publishing/metrics-read";
import { YOUTUBE_CLI_CONSENT } from "@fishcut/core/publishing/youtube-notice";
import { CliFailure, type DaemonClient, failure } from "./client.ts";
import { runTikTokBusiness } from "./publish-business.ts";
import {
	publishReport,
	publishReportText,
	type ReportValues,
	reportQuestion,
	withPictureWords,
} from "./publish-report.ts";
import { isVideoAction, runVideoAction } from "./publish-videos.ts";
import type { Output } from "./review.ts";

export interface PublishOptions {
	readonly params?: { readonly [key: string]: unknown };
	readonly name?: string;
	readonly file?: string;
	readonly redirect?: string;
	readonly approve?: string;
	readonly wait?: boolean;
	/** `--at`: the time a scheduled upload is sent (`publish upload`). */
	readonly at?: string;
	/** `--from`: the channel id inside a saved metrics answer (`publish restore`). */
	readonly from?: string;
	/** `--dry-run`: count what `publish restore` would do and write nothing. */
	readonly dryRun?: boolean;
	/** The options of `publish report`. */
	readonly report?: ReportValues;
	/** The folder a relative `--file` is read from (`publish restore`); the process folder when absent. */
	readonly cwd?: string;
	/** Writes a line to the error output (the address to open is printed before waiting). */
	readonly notice: (line: string) => void;
}

/** Text from a remote or a file can hold terminal escapes; print every control character as a space. */
const printable = (v: unknown): string =>
	// biome-ignore lint/suspicious/noControlCharactersInRegex: this is the point, control characters are removed
	String(v ?? "").replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, " ");

interface ChannelRow {
	id: string;
	platform: string;
	name: string;
	connected: boolean;
	account?: { id: string; title: string };
	/** What the service says about the account (glossary 채널 설명). */
	profile?: {
		description: string | null;
		fetchedAt: string;
		unavailable?: string;
		/** TikTok only (#1871). */
		verified?: boolean;
		link?: string;
	};
	attached?: { records: number; videos: number; observations: number };
	attachError?: string;
	/** When the person last went through the exposure settings (glossary 노출 점검). */
	exposureCheckedAt?: string;
}
interface RestoreRow {
	dry_run: boolean;
	from: string;
	channel: string;
	platform: string;
	source_account: string | null;
	target_account: string | null;
	videos: { matched: number; added: number; other_platform: number };
	observations_added: number;
	retention_added: number;
	followers_added: number;
	records: { restored: number; skipped: number; other_platform: number };
	record_observations_added: number;
}
interface AppRow {
	platform: string;
	configured: boolean;
	source: "built-in" | "own" | null;
	builtIn: boolean;
	own: boolean;
	relay: string | null;
	settings: { name: string; present: boolean }[];
	secret: { name: string; present: boolean; source: string | null };
}
interface DriveRow {
	connected: boolean;
	account?: { email: string; name: string };
	folder: string;
	configured: boolean;
}
interface ScheduleRow {
	id: string;
	at: string;
	status: string;
	platform: string;
	title: string;
	channelId: string;
	recordId?: string;
	error?: FailureRow;
}
interface SyncErrorRow {
	scope: string;
	reason: string;
	/** The numbers of the service's answer (#2223); absent in a line stored before. */
	service?: unknown;
}
interface SyncResultRow {
	channelId: string;
	platform: string;
	name: string;
	status: "synced" | "partial" | "failed" | "skipped";
	listed: number;
	added: number;
	observed: number;
	errors: SyncErrorRow[];
	error?: FailureRow;
}
interface SyncStatusRow {
	channelId: string;
	platform: string;
	name: string;
	attemptedAt: string | null;
	syncedAt: string | null;
	listed: number | null;
	added: number | null;
	errors: SyncErrorRow[];
	/** The channel's own numbers of its newest reading (#1766); null when none was read. */
	counts: {
		fetchedAt: string;
		followers?: number;
		following?: number;
		totalLikes?: number;
		videoCount?: number;
		totalViews?: number;
	} | null;
	nextAutoAt: string | null;
}
interface RecordRow {
	id: string;
	channelId: string;
	platform: string;
	status: string;
	title: string;
	url?: string;
	postId?: string;
	publishAt?: string;
	createdAt?: string;
	error?: FailureRow;
	/** What did not come with a post that was made (no caption, its link unknown). */
	warning?: FailureRow;
}

/** An error as it is stored and answered (#2223); one written before that has no `failure`, an older copy no `message`. */
interface FailureRow {
	code: string;
	message?: string;
	failure?: unknown;
}

/** `[code] message`, then the step, why, whether it was published and when to try again, when the record has them. */
export function failureRowLines(e: FailureRow, indent = "    "): string[] {
	const f = readFailure(e.failure);
	return [
		`[${printable(e.code)}]${e.message ? ` ${printable(e.message)}` : ""}`,
		...(f ? failureLines(f, "en") : []),
	].map((l) => `${indent}${l}`);
}

/** The same lines for an error the daemon answered (`details.failure`); nothing when it carries none. */
export function failureDetailLines(details: unknown): string[] {
	const f = readFailure((details as { failure?: unknown } | null)?.failure);
	return f ? failureLines(f, "en").map((l) => `  ${l}`) : [];
}

/** Exit code of an upload that may have been published: not 0 (a script must stop) and not 1 (it must not be sent again). */
export const UPLOAD_UNCERTAIN_EXIT = 4;

interface JobRow {
	id: string;
	type: string;
	status: string;
	error?: unknown;
	result?: unknown;
	created_at?: string;
	finished_at?: string | null;
}
const errorTextOf = (v: unknown): string =>
	typeof v === "string"
		? v
		: typeof (v as { message?: unknown } | null)?.message === "string"
			? (v as { message: string }).message
			: "";

/**
 * An ended `publish.upload` job with how the publish ended (#2223). The job alone does not say it: an upload that may have
 * been published ends the job `done`, and a failed job holds one line of text. Adds `outcome` (`complete`, `uncertain`,
 * `failed`, `canceled`) and, for a failed job, the publish record its text names (`record`; for a duplicate `blocked_by`).
 * A job that stopped without naming one (its process died, it was canceled) is `uncertain` when a record of that time is
 * still `uploading` or `uncertain`, or when the records cannot be read: only the record says that nothing was sent.
 * Any other job, and one that still runs, comes back as it is.
 */
export async function withUploadOutcome<T extends { [key: string]: unknown }>(
	client: DaemonClient,
	answer: T,
): Promise<T> {
	const job = answer.job as JobRow | undefined;
	if (
		job?.type !== "publish.upload" ||
		!["done", "failed", "canceled"].includes(job.status)
	)
		return answer;
	if (job.status === "done") {
		const status = (job.result as { record?: RecordRow } | null)?.record
			?.status;
		return {
			...answer,
			outcome: status === "complete" ? "complete" : "uncertain",
		};
	}
	const text = errorTextOf(job.error);
	const id = /publish record (pub_[A-Za-z0-9_-]+)/.exec(text)?.[1];
	// `code: words` comes from the upload itself, which says so when nothing was sent; any other end proves nothing
	const told = /^[a-z_]+: /.test(text) && !text.startsWith("publish_failed:");
	if (told && !id) return { ...answer, outcome: job.status };
	const all = await client.request("GET", "/api/publishing");
	const records = all.ok ? (all.records as RecordRow[]) : undefined;
	if (!told) {
		const left = records?.findLast(
			(r) =>
				(r.status === "uploading" || r.status === "uncertain") &&
				(r.createdAt ?? "") >= (job.created_at ?? "") &&
				(!job.finished_at || (r.createdAt ?? "") <= job.finished_at),
		);
		return {
			...answer,
			outcome: left || !records ? "uncertain" : job.status,
			...(left ? { record: left } : {}),
		};
	}
	const record = records?.find((r) => r.id === id);
	return {
		...answer,
		outcome: job.status,
		...(record
			? { [text.startsWith("duplicate:") ? "blocked_by" : "record"]: record }
			: {}),
	};
}

/**
 * The exit code and the lines of an upload that did not end `complete`, or undefined when it did (or is another job). The
 * last line says the outcome, so a script or a person who reads only the end of the output does not take it for a success.
 */
export function uploadProblem(answer: {
	readonly [key: string]: unknown;
}): { readonly code: number; readonly lines: readonly string[] } | undefined {
	const job = answer.job as JobRow;
	const outcome = answer.outcome;
	if (outcome === "uncertain") {
		const record =
			(job.result as { record?: RecordRow } | null)?.record ??
			(answer.record as RecordRow | undefined);
		const text = printable(errorTextOf(job.error));
		return {
			code: UPLOAD_UNCERTAIN_EXIT,
			lines: [
				`${job.id} publish.upload ${job.status === "done" ? "ended" : job.status}; publish record ${record?.id ?? "unknown"}`,
				...(text ? [`  ${text}`] : []),
				...(record?.error ? failureRowLines(record.error, "  ") : []),
				`uncertain: the video may or may not be published. Look at the channel on the service before anything else; Fishcut does not send it again (exit code ${UPLOAD_UNCERTAIN_EXIT})`,
			],
		};
	}
	if (outcome === "failed" || outcome === "canceled") {
		const record = answer.record as RecordRow | undefined;
		const blocker = answer.blocked_by as RecordRow | undefined;
		const text = printable(errorTextOf(job.error));
		return {
			code: 1,
			lines: [
				`${job.id} publish.upload ${outcome}${record ? `; publish record ${record.id}` : ""}`,
				...(record?.error
					? failureRowLines(record.error, "  ")
					: text
						? [`  ${text}`]
						: []),
				...(blocker ? [`  blocked by: ${recordHead(blocker)}`] : []),
				outcome === "canceled"
					? "canceled: nothing was published (exit code 1)"
					: "failed: this upload published nothing (exit code 1)",
			],
		};
	}
	return undefined;
}

/** What follows an upload that was published: what did not come with it, then the comment to post by hand. */
export function uploadDoneLines(result: unknown): string[] {
	const warning = (result as { record?: RecordRow } | null)?.record?.warning;
	return [
		...(warning ? [`warning: ${printable(warning.message)}`] : []),
		...uploadPinnedLines(result),
	];
}

const channelLine = (c: ChannelRow) =>
	`${c.id.padEnd(16)} ${c.platform.padEnd(10)} ${printable(c.name)}${c.account ? ` (${printable(c.account.title)})` : ""}  ${c.connected ? "connected" : "token missing: connect again"}`;
/** How much of a channel description the text listing shows; `--json` carries all of it. */
const DESCRIPTION_SHOWN = 400;
const shortened = (text: string) =>
	text.length > DESCRIPTION_SHOWN
		? `${text.slice(0, DESCRIPTION_SHOWN)}... (--json has all of it)`
		: text;

/** One saved pinned comment template as the daemon sends it (#1867). */
interface PinnedRow {
	name: string;
	variants: { [key: string]: string };
}

/** A text of the person's own as indented lines, each with control characters removed (a line break is a new line). */
const textLines = (text: string, indent: string): string[] =>
	text.split(/\r?\n/).map((line) => `${indent}${printable(line)}`);

/** The templates, one block each: the name, then each variant key with its whole text. */
export function pinnedTemplateLines(rows: readonly PinnedRow[]): string[] {
	if (rows.length === 0)
		return [
			'no pinned comment templates (publish pinned set <name> --params \'{"variants":{"ko":"...","en":"..."}}\')',
		];
	return rows.flatMap((t) => [
		printable(t.name),
		...Object.entries(t.variants).flatMap(([key, text]) => [
			`  ${printable(key)}:`,
			...textLines(text, "    "),
		]),
	]);
}

/** The exposure check (glossary 노출 점검): the settings to look at in the service's app and when the person last did. */
export function exposureLines(c: {
	id: string;
	platform: string;
	name: string;
	exposureCheckedAt?: string;
}): string[] {
	const items = exposureItems(c.platform);
	const head = `${printable(c.name)} (${c.platform}, ${c.id})`;
	if (items.length === 0)
		return [`${head}: no exposure check for ${c.platform}`];
	return [
		`${head} last looked at: ${c.exposureCheckedAt ? printable(c.exposureCheckedAt) : "never"}`,
		"Fishcut cannot read these settings. Open the app on this account and see that each is on:",
		...items.flatMap((i) =>
			i.settings.map((s) => `  ${i.path.join(" > ")} > ${s}`),
		),
		`then: publish exposure ${c.id} done`,
	];
}

/** A channel's settings (glossary 채널 기본값) as the daemon sends them (`defaults`, stored names). */
interface DefaultsAnswer {
	channel: { id: string; platform: string; name: string };
	defaults: {
		description?: string;
		tags?: string[];
		categoryId?: string;
		privacyStatus?: string;
		pinnedVariant?: string;
		pinnedOverrides?: { [name: string]: string };
		voicePreset?: string;
	};
}

/** The channel's settings, one line each; a field the channel has none of says so. */
export function defaultsLines(a: DefaultsAnswer): string[] {
	const d = a.defaults;
	const description = d.description ? printable(d.description) : "";
	const overrides = Object.entries(d.pinnedOverrides ?? {});
	return [
		`${printable(a.channel.name)} (${a.channel.platform}, ${a.channel.id}) settings:`,
		`  description: ${description ? shortened(description) : "(none)"}`,
		`  tags: ${d.tags?.length ? d.tags.map(printable).join(", ") : "(none)"}`,
		`  category_id: ${d.categoryId ? printable(d.categoryId) : "(none)"}`,
		`  privacy_status: ${d.privacyStatus ? printable(d.privacyStatus) : "(none)"}`,
		`  pinned_variant: ${d.pinnedVariant ? printable(d.pinnedVariant) : "(none: a video that names a pinned comment template has a problem in its review until one is chosen)"}`,
		...(overrides.length
			? [
					"  pinned_overrides (this channel's own text for a template):",
					...overrides.flatMap(([name, text]) => [
						`    ${printable(name)}:`,
						...textLines(text, "      "),
					]),
				]
			: ["  pinned_overrides: (none)"]),
		`  voice_preset: ${d.voicePreset ? printable(d.voicePreset) : "(none: the script style's voice reads this channel's videos)"}`,
	];
}

/** 올릴 채널 of a project as the daemon answers it (#2290): the picked channel and the ones to pick from. */
export interface VideoChannelAnswer {
	picked: boolean;
	channel: string | null;
	suggested: string | null;
	channels: {
		id: string;
		platform: string;
		name: string;
		/** What the service says about the channel: the words to pick by. */
		description: string | null;
		voice_preset: string | null;
	}[];
}

export function videoChannelLines(a: VideoChannelAnswer): string[] {
	const named = (id: string | null) => {
		const c = a.channels.find((x) => x.id === id);
		return c && `${printable(c.name)} (${c.platform}, ${c.id})`;
	};
	const last = named(a.suggested);
	return [
		a.picked
			? `this video goes to: ${named(a.channel) ?? "no channel"}`
			: `no channel is picked for this video yet (publish channel <channel>)${last ? `; the app shows ${last} first` : ""}`,
		...(a.channels.length ? ["channels:"] : ["no channels (publish connect)"]),
		...a.channels.flatMap((c) => [
			`  ${named(c.id)}  default voice: ${c.voice_preset ? printable(c.voice_preset) : "none"}`,
			...(c.description
				? textLines(shortened(c.description.trim()), "    ")
				: []),
		]),
	];
}

/**
 * The pinned comment to post after an upload that finished (#1867): a service cannot pin a comment through its API, so the
 * person posts it and pins it by hand. Lines only for a `complete` record with words; a video without a pinned comment, an
 * upload that may not have gone through (`uncertain`) and a failed one print nothing.
 */
export function uploadPinnedLines(result: unknown): string[] {
	const r = result as {
		record?: { status?: string };
		pinned_comment?: {
			text?: string | null;
			channel?: string;
			platform?: string;
		};
	} | null;
	const pinned = r?.pinned_comment;
	if (r?.record?.status !== "complete" || !pinned?.text) return [];
	return [
		`pinned comment for ${printable(pinned.channel)} (${printable(pinned.platform)}): post it under the video and pin it by hand, the service cannot do it through its API`,
		...textLines(pinned.text, "  "),
	];
}

/** The channel's own words about itself (glossary 채널 설명), one indented block under its line, controls removed. */
function profileLines(c: ChannelRow): string[] {
	const p = c.profile;
	if (!p)
		return [
			"    description: not read yet (publish profile reads it from the service)",
		];
	// TikTok's verified mark and profile page (#1871), under the description; a service that gives neither prints neither
	const extra = [
		...(p.verified !== undefined
			? [`    verified: ${p.verified ? "yes" : "no"}`]
			: []),
		...(p.link ? [`    profile: ${printable(p.link)}`] : []),
	];
	if (p.description === null)
		return [
			`    description: ${p.unavailable ? printable(p.unavailable) : "the service has none for this account"}`,
			...extra,
		];
	const text = printable(p.description).replace(/ {2,}/g, " ").trim();
	return [
		`    description (${printable(p.fetchedAt)}): ${shortened(text)}`,
		...extra,
	];
}
export const channelBlock = (c: ChannelRow) =>
	[channelLine(c), ...profileLines(c)].join("\n");
/** What a connection took back of an earlier disconnect's preserved data (glossary 보존), as extra lines under `connected:`. */
const attachedLines = (c: ChannelRow): string[] => [
	...(c.attached
		? [
				`took back what was preserved: ${c.attached.records} records, ${c.attached.videos} videos, ${c.attached.observations} observations`,
			]
		: []),
	...(c.attachError
		? [
				`could not take back what was preserved (${printable(c.attachError)}); it stays until its limit, connect again to retry`,
			]
		: []),
];
const connectedText = (c: ChannelRow): string =>
	[`connected: ${channelLine(c)}`, ...attachedLines(c)].join("\n");
const restoreLines = (r: RestoreRow): string[] => [
	`${r.dry_run ? "dry run, nothing written; a real run would restore" : "restored"} into ${r.channel} (${r.platform}) from ${printable(r.from)}`,
	`  accounts: copy ${printable(r.source_account ?? "not named")}, channel ${printable(r.target_account ?? "none")}`,
	`  videos: ${r.videos.matched} matched, ${r.videos.added} added${r.videos.other_platform ? `, ${r.videos.other_platform} of another service left out` : ""}`,
	`  observations added: ${r.observations_added}, retention curves: ${r.retention_added}, follower lines: ${r.followers_added}`,
	`  records: ${r.records.restored} restored, ${r.records.skipped} skipped (already there)${r.records.other_platform ? `, ${r.records.other_platform} of another service left out` : ""}`,
	`  record observations added: ${r.record_observations_added}`,
];
const SOURCE_TEXT = {
	"built-in": "ready (Fishcut's built-in app client)",
	own: "ready (your own app client)",
} as const;
const appLine = (a: AppRow) =>
	`${a.platform.padEnd(10)} ${a.source ? SOURCE_TEXT[a.source] : "not set up"}  built-in ${a.relay ? `through the auth relay ${a.relay}` : a.builtIn ? "in this build" : "none"}; own: ${a.settings.map((s) => `${s.name} ${s.present ? "set" : "missing"}`).join(", ")}, ${a.secret.name} ${a.secret.present ? `present (${a.secret.source})` : "missing"}`;
const driveLine = (d: DriveRow) =>
	d.connected
		? `connected${d.account?.email ? ` (${printable(d.account.email)})` : ""}; Instagram reels go through the folder "${printable(d.folder)}" as a link, and that copy stays as the publish backup`
		: d.configured
			? "not connected (publish connect drive); Instagram reels are sent directly, and Instagram refuses long ones that way (publish review shows the length and the limit)"
			: "not connected, and no Google app client is set up (see apps)";
const recordHead = (r: RecordRow) =>
	`${r.id.padEnd(18)} ${r.platform.padEnd(10)} ${r.status.padEnd(10)} ${printable(r.title)}${r.publishAt ? `  [YouTube publish at: ${printable(r.publishAt)}]` : ""}${r.url ? `  ${printable(r.url)}` : ""}`;
export const recordLine = (r: RecordRow) =>
	[
		recordHead(r),
		...(r.error ? failureRowLines(r.error) : []),
		...(r.warning ? [`    warning: ${printable(r.warning.message)}`] : []),
	].join("\n");

/** ` (HTTP 400, code 4)`: the service's numbers, checked word by word, or nothing. */
const numbersOf = (service: unknown): string => {
	const numbers = factsText(readServiceFacts(service));
	return numbers ? ` (${numbers})` : "";
};

/** What a sync could not read; a missing permission says what to do (the same words as `publish metrics`). */
const syncErrors = (e: SyncErrorRow[]) =>
	e.length
		? `  [${e
				.map(
					(x) =>
						`${x.scope}: ${x.reason}${x.reason === "scope_missing" ? " (connect the channel again with it granted)" : x.reason === FIELDS_REJECTED ? " (the service refused the added fields; read again without them)" : x.reason === "needs_reconnect" ? " (connect the channel again to read it; the sync is not partial for this)" : ""}${numbersOf(x.service)}`,
				)
				.join(", ")}]`
		: "";
export const syncResultLine = (r: SyncResultRow) =>
	`${r.channelId.padEnd(16)} ${r.platform.padEnd(10)} ${r.status.padEnd(8)} ${
		r.status === "failed" || r.status === "skipped"
			? `${printable(r.error?.code ?? "")}${r.error?.message ? `: ${printable(r.error.message)}` : ""}`
			: `videos ${r.listed}, new ${r.added}, observations ${r.observed}`
	}${r.status === "failed" || r.status === "skipped" ? "" : syncErrors(r.errors)}`;
/** The channel's own numbers as one phrase: followers first, then what the same request gave (#1766). */
const countsText = (c: NonNullable<SyncStatusRow["counts"]>) =>
	[
		c.followers !== undefined ? `followers ${c.followers}` : undefined,
		c.following !== undefined ? `following ${c.following}` : undefined,
		c.totalLikes !== undefined ? `likes ${c.totalLikes}` : undefined,
		c.videoCount !== undefined ? `videos ${c.videoCount}` : undefined,
		c.totalViews !== undefined ? `views ${c.totalViews}` : undefined,
	]
		.filter(Boolean)
		.join(", ");
/** One channel's tables (#1770), as the daemon sends them. */
interface InsightsAnswer {
	channel: {
		id: string;
		platform: string;
		name: string;
		withheld: boolean;
		connected: boolean;
	};
	summary: { readAt: string; videos: number; videoBlocks: number } | null;
	insights: {
		channel: Record<
			string,
			{
				readAt: string;
				columns: string[];
				rows: (string | number)[][];
				since?: string;
				until?: string;
			}
		>;
		videos: Record<string, Record<string, { readAt: string }>>;
	} | null;
}
/**
 * Whether a table's rows run in time, oldest first: the readings that are added up (`APPENDED_BLOCKS`) and any table
 * whose first column is a day or the start of a window. The rows of the others (countries, traffic sources, ages) are
 * ranked, best first, by the service.
 */
const inTimeOrder = (id: string, columns: readonly string[]): boolean =>
	APPENDED_BLOCKS.has(id) || columns[0] === "day" || columns[0] === "since";

/**
 * The tables of one channel as lines: each channel block with a few rows (the newest of a table in time order, the first
 * of a ranked one), and how many videos have tables.
 */
export function insightsLines(a: InsightsAnswer, rows = 5): string {
	const head = `${a.channel.id} ${a.channel.platform} ${printable(a.channel.name)}`;
	if (a.channel.withheld)
		return `${head}: not connected, so its service data is not shown (connect the channel again)`;
	if (!a.insights || !a.summary)
		return `${head}: no tables yet (publish sync ${a.channel.id} reads them)`;
	const out = [
		`${head}: read ${localTime(a.summary.readAt)}; ${a.summary.videos} videos with tables (${a.summary.videoBlocks} tables)`,
	];
	for (const [id, b] of Object.entries(a.insights.channel).sort(([x], [y]) =>
		x.localeCompare(y),
	)) {
		out.push(
			`  ${id.padEnd(30)} ${String(b.rows.length).padStart(4)} rows, read ${localTime(b.readAt)}${b.since ? `, ${b.since.slice(0, 10)} to ${(b.until ?? "").slice(0, 10)}` : ""}`,
			`    ${b.columns.join(" | ")}`,
		);
		// a table in time order keeps its newest rows last; a ranked one has its best rows first
		const shown = inTimeOrder(id, b.columns)
			? b.rows.slice(Math.max(0, b.rows.length - rows))
			: b.rows.slice(0, rows);
		for (const r of shown) out.push(`    ${r.join(" | ")}`);
	}
	return out.join("\n");
}
export const syncStatusLine = (r: SyncStatusRow) =>
	`${r.channelId.padEnd(16)} ${r.platform.padEnd(10)} ${
		r.attemptedAt
			? `last sync ${localTime(r.attemptedAt)}${r.syncedAt ? `, list read ${localTime(r.syncedAt)}` : ", list not read"}`
			: "never synced"
	}${r.counts ? `; ${countsText(r.counts)} (${localTime(r.counts.fetchedAt)})` : ""}; ${
		r.nextAutoAt
			? `the daemon syncs it by itself, next ${localTime(r.nextAutoAt)}`
			: "the daemon's timer is off"
	}${syncErrors(r.errors)}`;

/** A time as the person reads it: this computer's local date and time with its offset (`2026-11-21 09:00 +09:00`). */
export function localTime(iso: string): string {
	const d = new Date(iso);
	const p = (n: number) => String(n).padStart(2, "0");
	const off = -d.getTimezoneOffset();
	return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())} ${off < 0 ? "-" : "+"}${p(Math.floor(Math.abs(off) / 60))}:${p(Math.abs(off) % 60)}`;
}
export const scheduleLine = (s: ScheduleRow) =>
	[
		`${s.id.padEnd(16)} ${localTime(s.at)}  ${s.status.padEnd(9)} ${s.platform.padEnd(10)} ${printable(s.title)}${s.recordId ? `  record ${s.recordId}` : ""}`,
		...(s.error ? failureRowLines(s.error) : []),
	].join("\n");

function parseAtOrFail(text: string): string {
	try {
		return parseAt(text);
	} catch (error) {
		throw failure("bad_params", (error as Error).message);
	}
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type PostWords = { id: string; picture_words: PostPictureWords };
/** The words on the picture of these posts' projects (#2876); undefined from a daemon older than the route. */
async function postWords(
	client: DaemonClient,
	posts: readonly { id: string }[],
) {
	const query = new URLSearchParams(
		posts.map((p): [string, string] => ["post", p.id]),
	);
	try {
		const answer = await client.requestOk(
			"GET",
			`/api/publishing/words?${query}`,
		);
		return (answer as unknown as { posts: PostWords[] }).posts;
	} catch (error) {
		if (error instanceof CliFailure && error.error.code === "not_found")
			return undefined;
		throw error;
	}
}

/** A usage error of `publish`: `next` are the words after `publish` of the command to run next. */
const publishUsage = (message: string, ...next: string[]) =>
	failure("usage", message, { next: ["publish", ...next] });

/** The daemon path of `action` on a channel. */
const channelPath = (channel: string, action: string) =>
	`/api/publishing/channels/${encodeURIComponent(channel)}/${action}`;

/** `--file` as the person typed it: `~` is their home, a relative path is against the command's folder. */
const typedPath = (file: string, o: PublishOptions) =>
	resolveClientPath(file, {
		home: process.env.HOME || homedir(),
		cwd: o.cwd ?? process.cwd(),
	});

/** The Instagram accounts a sign-in can take, one line each. */
const choiceLines = (
	choices: readonly { igUserId: string; username: string }[] = [],
) => choices.map((x) => `  ${x.igUserId}  ${printable(x.username)}`);

/** `review` and `upload` answer with the job to submit; the others answer directly. */
export async function runPublish(
	args: readonly string[],
	o: PublishOptions,
	client: DaemonClient,
): Promise<
	| Output
	| {
			readonly job: { type: string; params: object };
			/** `--at`: keep the upload for this instant (ISO, UTC) instead of running the job now. */
			readonly at?: string;
	  }
> {
	const [sub, target, third] = args;
	if (o.at !== undefined && sub !== "upload")
		throw publishUsage("--at is for `publish upload` only", "status");
	if (o.at !== undefined && o.wait)
		throw failure(
			"usage",
			"--wait and --at do not go together: a scheduled upload is sent later by the daemon (see `publish schedule list`)",
		);
	const get = async (path: string) => await client.requestOk("GET", path);
	const post = async (path: string, body: object = {}) =>
		await client.requestOk("POST", path, body);

	if (sub === "tiktok-business")
		return runTikTokBusiness(args.slice(1), o, client);

	if (isVideoAction(sub)) return runVideoAction(sub, args.slice(1), o, client);

	if (sub === "manage") {
		if (
			!third ||
			args.length !== 3 ||
			(target !== "get" && target !== "review" && target !== "apply") ||
			!o.params?.action
		)
			throw failure(
				"usage",
				"publish manage get|review|apply <channel> --params '{\"action\":...}' [--file P] [--approve HASH]",
			);
		const params: Record<string, unknown> = { ...o.params };
		if (target === "get") {
			if (
				o.file ||
				o.approve ||
				"channel" in params ||
				Object.values(params).some((v) => typeof v !== "string")
			)
				throw failure(
					"usage",
					"Use only text query fields with publish manage get",
				);
			const query = new URLSearchParams({
				channel: third,
				...(params as Record<string, string>),
			});
			const a = await get(`/api/publishing/manage?${query}`);
			return { value: a, human: JSON.stringify(a.result, null, 2) };
		}
		if ((target === "apply") !== !!o.approve)
			throw failure(
				"usage",
				"Only apply needs the approval hash from publish manage review",
			);
		if (o.file) {
			const key =
				params.action === "thumbnail_set"
					? "image_base64"
					: params.action === "caption_add"
						? "text"
						: "";
			if (!key || key in params)
				throw failure(
					"usage",
					"--file supplies the thumbnail or caption track, without inline content",
				);
			try {
				const path = typedPath(o.file, o);
				const info = statSync(path);
				if (!info.isFile() || !info.size || info.size > POST_FILE_BYTES)
					throw new Error();
				const data = readFileSync(path);
				params[key] =
					key === "text"
						? new TextDecoder("utf-8", { fatal: true }).decode(data)
						: data.toString("base64");
			} catch (error) {
				const code = (error as { code?: unknown }).code;
				throw failure(
					"bad_params",
					`Expected a readable file up to ${POST_FILE_MIB} MiB (UTF-8 for captions)${typeof code === "string" ? `: ${code}` : ""}`,
				);
			}
		}
		const a = await post(`/api/publishing/manage/${target}`, {
			channel: third,
			params,
			...(o.approve ? { approval: o.approve } : {}),
		});
		if (target === "review") {
			const review = a.review as {
				hash: string;
				lines: string[];
				expires_at: string;
			};
			return {
				value: a,
				human: [
					...review.lines.map(printable),
					`expires: ${review.expires_at}`,
					`approval: ${review.hash}`,
				].join("\n"),
			};
		}
		return { value: a, human: JSON.stringify(a.result, null, 2) };
	}
	if (sub === "schedule") {
		if (target === undefined || target === "list") {
			const a = await get("/api/publishing/schedules");
			const rows = a.schedules as ScheduleRow[];
			return {
				value: a,
				human: [
					...(rows.length
						? rows.map(scheduleLine)
						: [
								"no schedules (publish upload <channel> --approve <hash> --at <time>)",
							]),
					...(rows.some((s) => s.status === "scheduled")
						? [
								a.sleep_hold
									? "the Mac is held awake while a schedule waits (closing the lid or a manual sleep can still end in `missed`)"
									: "the Mac is NOT held awake: it may sleep and the schedule end `missed`",
							]
						: []),
				].join("\n"),
			};
		}
		if (target === "cancel") {
			if (!third)
				throw publishUsage(
					"publish schedule cancel needs a schedule id",
					"schedule",
					"list",
				);
			const a = await post(
				`/api/publishing/schedules/${encodeURIComponent(third)}/cancel`,
			);
			return {
				value: a,
				human: `canceled ${third}: nothing will be sent`,
			};
		}
		throw publishUsage(
			"publish schedule needs list or cancel <id>",
			"schedule",
			"list",
		);
	}
	if (sub === "sync") {
		if (target === "status") {
			const a = await get("/api/publishing/sync");
			const rows = a.channels as SyncStatusRow[];
			return {
				value: a,
				human: rows.length
					? rows.map(syncStatusLine).join("\n")
					: "no channels (publish connect <platform>)",
			};
		}
		if (target === "insights") {
			if (!third)
				throw publishUsage(
					"publish sync insights needs a channel (publish channels)",
					"channels",
				);
			const a = await get(
				`/api/publishing/sync/insights/${encodeURIComponent(third)}`,
			);
			return { value: a, human: insightsLines(a as unknown as InsightsAnswer) };
		}
		const a = await post(
			"/api/publishing/sync",
			target ? { channel: target } : {},
		);
		const results = a.results as SyncResultRow[];
		return {
			value: a,
			// a channel that was not read at all is no success; a `partial` one was read and says what is missing
			...(results.some((r) => r.status === "failed") ? { code: 1 } : {}),
			human: (results.length
				? results.map(syncResultLine)
				: ["no channel to sync (publish connect <platform>)"]
			).join("\n"),
		};
	}
	if (sub === "pinned") {
		if (target === undefined || target === "list") {
			const a = await get("/api/publishing/pinned-templates");
			return {
				value: a,
				human: pinnedTemplateLines(a.templates as PinnedRow[]).join("\n"),
			};
		}
		if (target === "set") {
			const stray = Object.keys(o.params ?? {}).filter((k) => k !== "variants");
			if (!third || o.params?.variants === undefined || stray.length)
				throw publishUsage(
					'publish pinned set <name> --params {"variants":{"ko":"...","en":"..."}} (the variants replace all the template\'s variants)',
					"pinned",
					"list",
				);
			const a = await post("/api/publishing/pinned-templates", {
				name: third,
				variants: o.params.variants,
			});
			return {
				value: a,
				human: [
					`${a.created ? "saved" : "replaced"} the pinned comment template ${printable(third)}`,
					...pinnedTemplateLines(
						(a.templates as PinnedRow[]).filter((t) => t.name === third),
					),
				].join("\n"),
			};
		}
		if (target === "remove") {
			if (!third)
				throw publishUsage("publish pinned remove <name>", "pinned", "list");
			const a = await client.requestOk(
				"DELETE",
				`/api/publishing/pinned-templates/${encodeURIComponent(third)}`,
			);
			return {
				value: a,
				human: [
					`removed the pinned comment template ${printable(third)}`,
					...(a.channels
						? [`${String(a.channels)} channel(s) lost their own text for it`]
						: []),
					...(a.copies
						? [
								`${String(a.copies)} project(s) still name it in their saved words: their review reports the missing template until they name another or none (publish copy --params {"pinned_template":""})`,
							]
						: []),
				].join("\n"),
			};
		}
		throw publishUsage(
			"publish pinned needs list, set <name> or remove <name>",
			"pinned",
			"list",
		);
	}
	if (sub === "defaults") {
		if (!target)
			throw publishUsage(
				"publish defaults needs a channel id or name",
				"channels",
			);
		const path = channelPath(target, "defaults");
		const a = o.params ? await post(path, o.params) : await get(path);
		return {
			value: a,
			human: defaultsLines(a as unknown as DefaultsAnswer).join("\n"),
		};
	}
	if (sub === "exposure") {
		if (!target || (third !== undefined && third !== "done"))
			throw publishUsage(
				"publish exposure needs a channel id or name, then nothing or done",
				"channels",
			);
		if (third === "done") await post(channelPath(target, "exposure-check"));
		const rows = (await get("/api/publishing")).channels as ChannelRow[];
		const c =
			rows.find((x) => x.id === target) ?? rows.find((x) => x.name === target);
		if (!c)
			throw failure("no_channel", `no channel "${printable(target)}"`, {
				next: ["publish", "channels"],
			});
		const items = exposureItems(c.platform);
		return {
			value: {
				ok: true,
				channel: { id: c.id, platform: c.platform, name: c.name },
				checked_at: c.exposureCheckedAt ?? null,
				items,
			},
			human: exposureLines(c).join("\n"),
		};
	}
	if (sub === "status" || sub === "channels" || sub === "records") {
		const a = await get("/api/publishing");
		const channels = a.channels as ChannelRow[];
		const apps = a.apps as AppRow[];
		const records = a.records as RecordRow[];
		const drive = a.drive as DriveRow;
		const schedules = (a.schedules ?? []) as ScheduleRow[];
		// a schedule that sent (or may have) is already a record; the others have none, so they are listed here
		const open = schedules.filter(
			(s) => s.status !== "sent" && s.status !== "uncertain",
		);
		if (sub === "channels")
			return {
				value: { ok: true, channels },
				human: channels.length
					? channels.map(channelBlock).join("\n")
					: "no channels (publish connect <platform>)",
			};
		if (sub === "records")
			return {
				value: { ok: true, records, schedules },
				human: [
					...(records.length
						? records.map(recordLine)
						: ["no publish records"]),
					...(open.length
						? [
								"schedules (no record: waiting or not sent):",
								...open.map((s) => `  ${scheduleLine(s)}`),
							]
						: []),
				].join("\n"),
			};
		return {
			value: a,
			human: [
				`keychain service: ${String(a.keychain_service)} (tokens and app secrets; values are never shown)`,
				"apps:",
				...apps.map((x) => `  ${appLine(x)}`),
				"channels:",
				...(channels.length
					? channels.map((c) => `  ${channelLine(c)}`)
					: ["  none"]),
				`google drive: ${driveLine(drive)}`,
				`records: ${records.length}`,
				`schedules: ${schedules.length}${schedules.length ? " (publish schedule list)" : ""}`,
			].join("\n"),
		};
	}
	if (sub === "drive") {
		if (!target || target === "status") {
			const a = await get("/api/publishing");
			return {
				value: { ok: true, drive: a.drive },
				human: `google drive: ${driveLine(a.drive as DriveRow)}`,
			};
		}
		if (target === "connect")
			return runPublish(["connect", "drive"], o, client);
		if (target === "disconnect") {
			const a = await post("/api/publishing/drive/disconnect");
			return {
				value: a,
				human: `${a.disconnected ? "disconnected Google Drive" : "Google Drive was not connected"}: ${printable(a.note)}`,
			};
		}
		throw publishUsage(
			"publish drive needs status, connect or disconnect",
			"status",
		);
	}
	if (sub === "app") {
		if (target === "import-google") {
			if (!o.file)
				throw publishUsage(
					"publish app import-google needs --file <the Google client JSON>",
					"status",
				);
			const a = await post("/api/publishing/apps/youtube/import", {
				path: o.file,
			});
			return {
				value: a,
				human: `youtube app set up from the file (secret ${a.secret_saved ? "saved in the keychain" : "not in the file: none needed for PKCE"})`,
			};
		}
		if (target === "set") {
			if (!third || !o.params)
				throw publishUsage(
					'publish app set <youtube|instagram|tiktok> --params {"clientId":"..."}',
					"status",
				);
			const a = await post(
				`/api/publishing/apps/${encodeURIComponent(third)}`,
				{ settings: o.params },
			);
			return { value: a, human: (a.apps as AppRow[]).map(appLine).join("\n") };
		}
		if (target === "clear") {
			if (!third)
				throw publishUsage(
					"publish app clear <youtube|instagram|tiktok>",
					"status",
				);
			const answer = await client.requestOk(
				"DELETE",
				`/api/publishing/apps/${encodeURIComponent(third)}`,
			);
			return {
				value: answer,
				human: (answer.apps as AppRow[]).map(appLine).join("\n"),
			};
		}
		throw publishUsage(
			"publish app needs set, import-google or clear",
			"status",
		);
	}
	if (sub === "connect") {
		if (!target)
			throw publishUsage(
				"publish connect needs youtube, instagram, tiktok or drive",
				"status",
			);
		const a = await post("/api/publishing/connect", {
			platform: target,
			...(o.name ? { name: o.name } : {}),
			...Object.fromEntries(
				["direct_post", "revenue", "manage", "audio", "hashtags"]
					.filter((k) => o.params?.[k] === true)
					.map((k) => [k, true]),
			),
		});
		const c = a.connection as {
			id: string;
			authorizeUrl: string;
			paste?: boolean;
		};
		const consent = target === "youtube" ? YOUTUBE_CLI_CONSENT : undefined;
		const value = consent ? { ...a, consent } : a;
		const lines = [
			`connection ${c.id}`,
			...(consent ? [consent] : []),
			`open this address in a browser and say yes: ${c.authorizeUrl}`,
		];
		if (c.paste) {
			lines.push(
				`then paste the address the sign-in ends on: publish complete ${c.id} --redirect "<address>"`,
			);
			return { value, human: lines.join("\n") };
		}
		if (!o.wait) {
			lines.push(
				`then: publish channels (or publish connect ${target} --wait next time to wait for it)`,
			);
			return { value, human: lines.join("\n") };
		}
		o.notice(lines.join("\n"));
		for (let i = 0; i < 400; i++) {
			await sleep(1000);
			const s = (
				await get(`/api/publishing/connections/${encodeURIComponent(c.id)}`)
			).connection as {
				status: string;
				channel?: ChannelRow;
				drive?: { account: { email: string } };
				error?: { code: string; message: string };
				choices?: { igUserId: string; username: string }[];
			};
			if (s.status === "choose")
				return {
					value: { ok: true, connection: s },
					human: [
						`more than one Instagram account: publish complete ${c.id} --params '{"ig_user_id":"<id>"}'`,
						...choiceLines(s.choices),
					].join("\n"),
				};
			if (s.status === "connected")
				return {
					value: { ok: true, connection: s },
					human: s.drive
						? `connected Google Drive (${printable(s.drive.account.email)})`
						: connectedText(s.channel as ChannelRow),
				};
			if (s.status === "failed")
				throw failure(
					s.error?.code ?? "login_failed",
					s.error?.message ?? "the connection failed",
					{ next: ["publish", "connect", target] },
				);
		}
		throw failure(
			"login_timeout",
			"nobody came back from the sign-in in time",
			{ next: ["publish", "connect", target] },
		);
	}
	if (sub === "complete") {
		const pick =
			typeof o.params?.ig_user_id === "string" ? o.params.ig_user_id : "";
		if (!target || (!o.redirect && !pick))
			throw publishUsage(
				'publish complete <connection> --redirect "<the address the sign-in ended on>" | --params {"ig_user_id":"<id>"}',
				"connect",
				"instagram",
			);
		const a = await post(
			`/api/publishing/connections/${encodeURIComponent(target)}/complete`,
			{
				...(o.redirect ? { pasted: o.redirect } : {}),
				...(pick ? { ig_user_id: pick } : {}),
			},
		);
		const c = a.connection as {
			status: string;
			channel?: ChannelRow;
			choices?: { igUserId: string; username: string }[];
		};
		if (c.status === "choose")
			return {
				value: a,
				human: [
					'more than one Instagram account: pick one with --params {"ig_user_id":"<id>"}',
					...choiceLines(c.choices),
				].join("\n"),
			};
		return {
			value: a,
			human: connectedText(c.channel as ChannelRow),
		};
	}
	if (sub === "profile") {
		if (target) {
			const answer = await post(channelPath(target, "profile"));
			const channel = answer.channel as ChannelRow;
			return {
				value: { ok: true, channels: [channel], failed: [] },
				human: channelBlock(channel),
			};
		}
		const all = (await get("/api/publishing")).channels as ChannelRow[];
		const wanted = all.filter((c) => c.connected);
		const done: ChannelRow[] = [];
		const failed: { channel: string; error: string }[] = [];
		for (const c of wanted) {
			const answer = await client.request(
				"POST",
				channelPath(c.id, "profile"),
				{},
			);
			if (answer.ok) done.push(answer.channel as ChannelRow);
			else failed.push({ channel: c.id, error: answer.error.message });
		}
		return {
			value: { ok: failed.length === 0, channels: done, failed },
			...(failed.length ? { code: 1 } : {}),
			human: [
				...done.map(channelBlock),
				...failed.map((f) => `${f.channel}: ${printable(f.error)}`),
				...(wanted.length === 0 ? ["no connected channels"] : []),
			].join("\n"),
		};
	}
	if (sub === "disconnect") {
		if (!target)
			throw publishUsage(
				"publish disconnect needs a channel id or name",
				"channels",
			);
		const a = await post(channelPath(target, "disconnect"));
		const kept = a.preserved as
			| { until: string; records: number; videos: number; observations: number }
			| undefined;
		const skipped = (a.skipped ?? []) as string[];
		return {
			value: a,
			human: [
				`disconnected ${target}: ${a.revoked ? "authorization ended at the service" : "the token is deleted here"}${a.note ? ` (${printable(a.note)})` : ""}`,
				...(kept
					? [
							`its records, metrics and channel analysis are preserved until ${localTime(kept.until)} (${kept.records} records, ${kept.videos} videos, ${kept.observations} observations): connecting the same account again attaches them, a different account never gets them, and after that time they are deleted`,
						]
					: [
							"nothing was preserved (the channel had no stored data, or no account id to keep it under); what it had is deleted",
						]),
				...(skipped.length
					? [
							`could not be read and was left out (a damaged metrics file is renamed *.damaged, a damaged record or analysis file stays where it is, an insights file the disk would not give stays; a damaged insights file is deleted: it is derived data): ${skipped.map((x) => printable(x)).join(", ")}`,
						]
					: []),
			].join("\n"),
		};
	}
	if (sub === "restore") {
		if (!target)
			throw publishUsage(
				"publish restore needs a channel id or name",
				"channels",
			);
		if (!o.file || !o.from)
			throw publishUsage(
				"publish restore <channel> --file <the saved metrics answer> --from <the channel id inside it> [--dry-run]",
				"channels",
			);
		let file: string;
		try {
			file = typedPath(o.file, o);
		} catch (error) {
			if (error instanceof ClientPathError)
				throw failure("path_not_absolute", error.message, {
					next: ["publish", "restore"],
				});
			throw error;
		}
		const a = await post(channelPath(target, "restore"), {
			file,
			from: o.from,
			...(o.dryRun ? { dry_run: true } : {}),
			...(o.params?.other_account === true ? { other_account: true } : {}),
		});
		return {
			value: a,
			human: restoreLines(a as unknown as RestoreRow).join("\n"),
		};
	}
	if (sub === "report") {
		if (target)
			throw publishUsage(
				"publish report takes options only (publish report --channel <channel>)",
				"report",
			);
		const question = reportQuestion(o.report ?? {});
		const a = await get(`/api/publishing/metrics?curves=${CURVES_NEWEST}`);
		let report = publishReport(
			a as unknown as PublishingMetricsRead,
			question,
			Date.now(),
		);
		if ("video" in report)
			report = withPictureWords(
				report,
				await postWords(client, report.video.posts),
			);
		return { value: report, human: publishReportText(report) };
	}
	const params = { ...(o.params ?? {}) } as { [key: string]: unknown };
	if (sub === "metrics") {
		if (target)
			return { job: { type: "publish.metrics", params: { record: target } } };
		const a = await get("/api/publishing");
		const records = (a.records as RecordRow[]).filter(
			(r) => r.status === "complete",
		);
		const all = (a.metrics ?? {}) as { [id: string]: Snapshot[] };
		return {
			value: { ok: true, metrics: all },
			human: records.length
				? records
						.map((r) => {
							const last = (all[r.id] ?? []).at(-1);
							return `${r.id.padEnd(18)} ${r.platform.padEnd(10)} ${printable(r.title).slice(0, 30).padEnd(30)} ${last ? metricsLine(last) : "no numbers yet (publish metrics <record>)"}`;
						})
						.join("\n")
				: "no finished publishes",
		};
	}
	if (sub === "history")
		return { job: { type: "publish.history", params: {} } };
	if (sub === "copy") return { job: { type: "publish.copy", params } };
	if (sub === "channel")
		return {
			job: {
				type: "publish.channel",
				params: target ? { channel: target === "none" ? null : target } : {},
			},
		};
	if (sub === "review" || sub === "upload") {
		if (!target)
			throw publishUsage(
				`publish ${sub} needs a channel id or name`,
				"channels",
			);
		params.channel = target;
		if (o.file) {
			// --file takes precedence. The CLI resolves it after the daemon reports the project's output directory.
			delete params.file;
			delete params.result_file;
		}
		if (sub === "upload") {
			if (!o.approve)
				throw failure(
					"approval_required",
					"publish upload needs --approve <hash>: run publish review first, read it, and pass the hash it printed",
					{ next: ["publish", "review", target] },
				);
			params.approval = o.approve;
			if (o.at !== undefined)
				return {
					job: { type: "publish.upload", params },
					// the time is read here, on the computer whose clock the person means (a text with no offset is local time)
					at: parseAtOrFail(o.at),
				};
		}
		return { job: { type: `publish.${sub}`, params } };
	}
	throw publishUsage(
		"publish needs status, report, channels, profile, app, connect, complete, disconnect, restore, drive, tiktok-business, copy, pinned, defaults, exposure, review, upload, schedule, sync, records, join, apart or regroup",
		"status",
	);
}

export interface Snapshot {
	recordId: string;
	platform: string;
	fetchedAt: string;
	values: { [name: string]: number };
	gaps: { metric: string; reason: string }[];
}

/** One snapshot on a line: the numbers the service gave. */
export function metricsLine(s: Snapshot): string {
	const given = Object.entries(s.values).map(([k, v]) => `${k} ${v}`);
	return `${s.fetchedAt.slice(0, 19)}Z  ${given.length ? given.join(", ") : "no numbers"}`;
}

/** A snapshot as text, with what the service did not give and why. */
export function metricsText(s: Snapshot): string {
	return [
		`${s.platform} ${s.recordId} at ${s.fetchedAt}`,
		...Object.entries(s.values).map(([k, v]) => `  ${k.padEnd(18)} ${v}`),
		...(s.gaps.length
			? [
					"not given:",
					...s.gaps.map(
						(g) =>
							`  ${g.metric.padEnd(18)} ${g.reason}${g.reason === "scope_missing" ? " (connect the channel again with it granted)" : ""}`,
					),
				]
			: []),
	].join("\n");
}

/** The review a finished publish.review job holds, as text. */
export function reviewText(result: {
	lines: string[];
	problems: string[];
	upload_notice?: string;
}): string {
	return [
		...result.lines.map(printable),
		...(result.problems.length
			? [
					"problems (fix these before approving):",
					...result.problems.map((p) => `  - ${printable(p)}`),
				]
			: ["no problems found"]),
		...(result.upload_notice ? [printable(result.upload_notice)] : []),
		"to send exactly this: publish upload <channel> --approve <the approval hash above>",
	].join("\n");
}
