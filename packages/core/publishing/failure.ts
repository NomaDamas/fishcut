// What a publishing failure says (#2223), the one shape the stored record, the job, `--json`, the terminal and the screen
// share: which step failed, why, whether anything was published, whether the same thing may be sent again, and the
// service's own numbers. No I/O and no node import: the screen reads this file too.
//
// Rules:
//   - Numbers and fixed words of a service are kept (`ServiceFacts`), each checked for its shape and against what the
//     request sent (http.ts). Of sentences only Meta's (`said`), because it is the one lead when a number has no documented
//     meaning. What the request sent is taken out of it, then `redactSecrets` takes out what looks like a secret.
//   - `no_answer` is said only when no answer came. An answer Fishcut has no documented meaning for is `unmapped`.
//   - `published: "no"` needs evidence, because it frees the duplicate claim. Without it the answer is `unknown`.

import { defined, truthy } from "../kernel/index.ts";
import { redactSecrets } from "../protocol/failure.ts";
import { PublishError } from "./types.ts";

export const FAILURE_STEPS = [
	/** Reading the file, the words, the approval or the settings on this computer. */
	"check",
	/** The channel's token and which account it answers for. */
	"connection",
	/** Putting the file in Google Drive for Instagram. */
	"drive",
	/** Opening the upload: YouTube's session, Instagram's container, TikTok's init. */
	"start",
	/** Sending the video's bytes. */
	"transfer",
	/** The service preparing the video. */
	"processing",
	/** The call that makes the post (Instagram's media_publish). */
	"publish",
	/** Asking the service what became of it. */
	"confirm",
	"sign_in",
	/** Reading numbers, lists, comments or a profile. */
	"read",
	/** Changing a post or a comment. */
	"change",
	"schedule",
	/** Fishcut's own files and the keychain. */
	"storage",
] as const;
export type FailureStep = (typeof FAILURE_STEPS)[number];

export const FAILURE_REASONS = [
	/** The request went out and nothing came back: a time limit, or a connection that could not be made or broke. */
	"no_answer",
	/** The service refused, and its documentation says what the number means. */
	"refused",
	/** The service refused with a number Fishcut has no documented meaning for. */
	"unmapped",
	/** The service said that it failed itself (HTTP 5xx, or its own "temporary" number). */
	"service_failed",
	/** An answer came but not one Fishcut can read (no JSON, no number, a field missing). */
	"unreadable",
	/** The service never said how it ended. */
	"unconfirmed",
	"canceled",
	/** Stopped on this computer. */
	"local",
] as const;
export type FailureReason = (typeof FAILURE_REASONS)[number];

export const PUBLISHED_STATES = ["yes", "no", "unknown"] as const;
export type PublishedState = (typeof PUBLISHED_STATES)[number];

export const RETRY_ADVICE = [
	/** Safe, and nothing has to change first. */
	"now",
	/** Safe after a while. */
	"later",
	/** Safe once the cause is fixed. */
	"after_fix",
	/** Safe as to a second post, but the cause is not known, so it may be refused again. */
	"cause_unknown",
	/** Not safe until a person looked at the service: a second post could appear. */
	"after_check",
	/** There is nothing to send again. */
	"no_need",
] as const;
export type RetryAdvice = (typeof RETRY_ADVICE)[number];

/** The numbers and fixed words of one answer. Every field is absent when the service did not give it. */
export interface ServiceFacts {
	/** Who answered: `Instagram`, `YouTube`, `TikTok`, `Google Drive`, `Fishcut auth relay`. */
	readonly name?: string;
	readonly httpStatus?: number;
	/** Meta's `error.code`. */
	readonly code?: number;
	/** Meta's `error.error_subcode`. */
	readonly subcode?: number;
	/** A fixed word: Google's `reason`, TikTok's `error.code` or `fail_reason`, the relay's code. */
	readonly reason?: string;
	/** What the service's support asks for: Meta's `fbtrace_id`, TikTok's `log_id`. */
	readonly traceId?: string;
	/** Meta's own sentence (`error_user_msg`, else `message`), secrets taken out. Its words, not an explanation of ours. */
	readonly said?: string;
	/** No answer: what the network said (`timeout`, `ConnectionRefused`). */
	readonly network?: string;
	/** The service said that the failure passes by itself (Meta's `is_transient`). */
	readonly transient?: boolean;
	readonly retryAfterSeconds?: number;
}

/** What Fishcut saw when it asked the service what became of the send. */
export interface FailureCheck {
	/** The state word the service gave (`FINISHED`, `PUBLISHED`); absent when the look itself failed. */
	readonly state?: string;
	/**
	 * The service refused with a number and this state comes before publishing: probably nothing was published. Not proof: the
	 * failure stays `published: "unknown"` and holds the duplicate claim until a person looked (#2232).
	 */
	readonly likelyNotPublished?: true;
	/** The look itself failed: the facts of that failure. */
	readonly service?: ServiceFacts;
}

export interface PublishFailure {
	readonly step: FailureStep;
	readonly why: FailureReason;
	readonly published: PublishedState;
	readonly retry: RetryAdvice;
	readonly service?: ServiceFacts;
	readonly check?: FailureCheck;
}

/** What a service's documentation says a refusal means, and when sending again can help. */
export interface Meaning {
	readonly text: string;
	readonly retry: RetryAdvice;
}
export const later = (text: string) => ({ text, retry: "later" as const });
export const afterFix = (text: string) => ({
	text,
	retry: "after_fix" as const,
});

/** What a stored failure looks like (`PublishRecord.error`): records written before #2223 have no `failure`. */
export interface StoredFailure {
	readonly code: string;
	readonly message: string;
	readonly failure?: PublishFailure;
}

/** Why and what next, for the codes whose call sites do not say more. */
const BY_CODE: Readonly<Record<string, Pick<PublishFailure, "why" | "retry">>> =
	{
		network: { why: "no_answer", retry: "now" },
		relay_unreachable: { why: "no_answer", retry: "later" },
		service_error: { why: "service_failed", retry: "later" },
		rate_limited: { why: "refused", retry: "later" },
		quota: { why: "refused", retry: "later" },
		quota_exceeded: { why: "refused", retry: "later" },
		token_rejected: { why: "refused", retry: "after_fix" },
		scope_missing: { why: "refused", retry: "after_fix" },
		account_restricted: { why: "refused", retry: "after_fix" },
		api_disabled: { why: "refused", retry: "after_fix" },
		drive_api_disabled: { why: "refused", retry: "after_fix" },
		drive_full: { why: "refused", retry: "after_fix" },
		refused: { why: "refused", retry: "after_fix" },
		bad_request: { why: "refused", retry: "after_fix" },
		upload_not_started: { why: "refused", retry: "after_fix" },
		// TikTok Business sign-in (tiktok-business-auth.ts): what the relay said of the service's answer, or of itself
		no_advertiser: { why: "refused", retry: "after_fix" },
		business_request_rejected: { why: "refused", retry: "after_fix" },
		paused: { why: "local", retry: "later" },
		upload_failed: { why: "refused", retry: "after_fix" },
		bad_answer: { why: "unreadable", retry: "later" },
		upload_uncertain: { why: "unconfirmed", retry: "after_check" },
		comment_uncertain: { why: "unconfirmed", retry: "after_check" },
		canceled: { why: "canceled", retry: "now" },
		busy: { why: "local", retry: "later" },
		duplicate: { why: "local", retry: "after_check" },
		missed: { why: "local", retry: "now" },
		login_timeout: { why: "no_answer", retry: "now" },
	};

/**
 * The whole failure of an error: what its call site said, the rest from its code, and the step and the published state the
 * caller knows. An unknown published state is never safe to send again, whatever the cause was.
 */
export function failureOf(
	error: PublishError,
	known: { readonly step: FailureStep; readonly published: PublishedState },
): PublishFailure {
	const said = error.failure ?? {};
	const code = BY_CODE[error.code] ?? { why: "local", retry: "after_fix" };
	const published = said.published ?? known.published;
	return {
		step: said.step ?? known.step,
		why: said.why ?? code.why,
		published,
		retry:
			published === "unknown"
				? "after_check"
				: published === "yes"
					? "no_need"
					: (said.retry ?? code.retry),
		...truthy({ service: said.service, check: said.check }),
	};
}

/** An error of something that is no publish (a sign-in, a read, a sync) as it is kept and answered. */
export function storedFailure(
	error: PublishError,
	step: FailureStep,
): StoredFailure {
	return {
		code: error.code,
		message: error.message,
		failure: failureOf(error, {
			step,
			published: error.uncertain ? "unknown" : "no",
		}),
	};
}

/** Runs `work`; a PublishError that comes out and does not name its step takes this one. */
export async function atStep<T>(
	step: FailureStep,
	work: () => Promise<T>,
): Promise<T> {
	try {
		return await work();
	} catch (error) {
		if (error instanceof PublishError)
			error.failure = { step, ...error.failure };
		throw error;
	}
}

const isObject = (v: unknown): v is Record<string, unknown> =>
	typeof v === "object" && v !== null && !Array.isArray(v);
const WORD = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/;
const TRACE = /^[A-Za-z0-9_-]{6,64}$/;
const NAME = /^[A-Za-z][A-Za-z ]{0,31}$/;

const SAID_LIMIT = 300;
/** A service's sentence on one line, without control characters or what looks like a secret; undefined when none is left. */
export function saidText(value: unknown): string | undefined {
	if (typeof value !== "string") return undefined;
	const line = value.replace(/[\p{C}\s]+/gu, " ").trim();
	const safe = redactSecrets(line).replace(
		/[^\s@<>"']+@[^\s@<>"']+/g,
		"<redacted>",
	);
	return safe.length > SAID_LIMIT
		? `${safe.slice(0, SAID_LIMIT - 1)}…`
		: safe || undefined;
}

const word = (v: unknown, shape: RegExp) =>
	typeof v === "string" && shape.test(v) ? v : undefined;

/** The facts of one answer read back, each word checked again; undefined when none is left. */
export function readServiceFacts(value: unknown): ServiceFacts | undefined {
	if (!isObject(value)) return undefined;
	const int = (v: unknown) =>
		typeof v === "number" && Number.isSafeInteger(v) ? v : undefined;
	const facts = {
		name: word(value.name, NAME),
		httpStatus: int(value.httpStatus),
		code: int(value.code),
		subcode: int(value.subcode),
		reason: word(value.reason, WORD),
		traceId: word(value.traceId, TRACE),
		said: saidText(value.said),
		network: word(value.network, WORD),
		transient:
			typeof value.transient === "boolean" ? value.transient : undefined,
		retryAfterSeconds: int(value.retryAfterSeconds),
	};
	const kept = defined(facts);
	return Object.keys(kept).length
		? (kept as unknown as ServiceFacts)
		: undefined;
}

/**
 * A failure read back from a record, an answer or a metrics copy, or undefined when there is none (a record written before
 * #2223) or it is not this shape. Every word is checked again: a copy comes from outside.
 */
export function readFailure(value: unknown): PublishFailure | undefined {
	if (!isObject(value)) return undefined;
	const { step, why, published, retry } = value;
	if (
		!(FAILURE_STEPS as readonly unknown[]).includes(step) ||
		!(FAILURE_REASONS as readonly unknown[]).includes(why) ||
		!(PUBLISHED_STATES as readonly unknown[]).includes(published) ||
		!(RETRY_ADVICE as readonly unknown[]).includes(retry)
	)
		return undefined;
	const service = readServiceFacts(value.service);
	const check = isObject(value.check) ? value.check : undefined;
	const looked = readServiceFacts(check?.service);
	const state = word(check?.state, WORD);
	return {
		step: step as FailureStep,
		why: why as FailureReason,
		published: published as PublishedState,
		retry: retry as RetryAdvice,
		...truthy({
			service,
			check:
				(looked || state) &&
				truthy({
					state,
					likelyNotPublished: state && check?.likelyNotPublished === true,
					service: looked,
				}),
		}),
	};
}

/** `HTTP 400, code 9, subcode 2207042, trace A6L...`: the numbers of one answer, in one order. */
export function factsText(facts: ServiceFacts | undefined): string {
	if (!facts) return "";
	return [
		facts.httpStatus !== undefined ? `HTTP ${facts.httpStatus}` : "",
		facts.code !== undefined ? `code ${facts.code}` : "",
		facts.subcode !== undefined ? `subcode ${facts.subcode}` : "",
		facts.reason ?? "",
		facts.network ?? "",
		facts.retryAfterSeconds !== undefined
			? `retry after ${facts.retryAfterSeconds} s`
			: "",
		facts.traceId ? `trace ${facts.traceId}` : "",
	]
		.filter(Boolean)
		.join(", ");
}

type Lang = "ko" | "en";
type Words<K extends string> = Readonly<Record<K, readonly [string, string]>>;

const STEP_TEXT: Words<FailureStep> = {
	check: ["보내기 전 확인", "checks before sending"],
	connection: ["채널 연결 확인", "checking the channel's connection"],
	drive: ["Google Drive에 파일 올리기", "putting the file in Google Drive"],
	start: ["올리기 시작", "starting the upload"],
	transfer: ["영상 전송", "sending the video"],
	processing: ["서비스의 영상 처리", "the service processing the video"],
	publish: ["게시 요청", "the publish request"],
	confirm: ["결과 확인", "confirming the result"],
	sign_in: ["로그인", "sign-in"],
	read: ["서비스에서 읽기", "reading from the service"],
	change: ["게시물 변경", "changing the post"],
	schedule: ["예약", "the schedule"],
	storage: ["저장한 파일이나 키체인", "stored files or the keychain"],
};
const WHY_TEXT: Words<FailureReason> = {
	no_answer: ["서비스의 답이 없었습니다", "no answer came from the service"],
	refused: ["서비스가 거절했습니다", "the service refused"],
	unmapped: [
		"서비스가 거절했지만 그 번호의 뜻은 공식 문서에서 확인하지 못했습니다",
		"the service refused with a number that has no documented meaning in Fishcut",
	],
	service_failed: [
		"서비스 쪽에서 오류가 났습니다",
		"the service itself failed",
	],
	unreadable: [
		"답은 왔지만 읽을 수 없었습니다",
		"an answer came but it could not be read",
	],
	unconfirmed: [
		"서비스가 결과를 알려 주지 않았습니다",
		"the service did not say how it ended",
	],
	canceled: ["취소했습니다", "it was canceled"],
	local: ["이 컴퓨터에서 멈췄습니다", "it stopped on this computer"],
};
const PUBLISHED_TEXT: Words<PublishedState> = {
	yes: ["됨", "yes"],
	no: ["안 됨", "no"],
	unknown: ["모름", "unknown"],
};
const RETRY_TEXT: Words<RetryAdvice> = {
	now: ["지금 다시 해도 됩니다", "safe now"],
	later: ["시간을 두고 다시 하면 됩니다", "safe after a while"],
	after_fix: ["원인을 고친 뒤 다시 하세요", "safe once the cause is fixed"],
	cause_unknown: [
		"두 번 올라갈 위험은 없지만 원인을 몰라 다시 거절될 수 있습니다. 여러 편을 이어서 보내지 마세요",
		"it cannot make a second post, but the cause is unknown and it may be refused again: do not send a batch",
	],
	after_check: [
		"서비스에서 올라갔는지 확인하기 전에는 다시 보내지 마세요",
		"not before you looked at the service: it could make a second post",
	],
	no_need: ["다시 보낼 것이 없습니다", "nothing to send again"],
};

const pick = (pair: readonly [string, string], lang: Lang) =>
	pair[lang === "ko" ? 0 : 1];

/** A failure as labeled lines, the same facts in the terminal (en) and on the screen (ko). */
export function failureLines(f: PublishFailure, lang: Lang = "en"): string[] {
	const ko = lang === "ko";
	const numbers = factsText(f.service);
	const looked = f.check
		? f.check.state
			? ko
				? `서비스가 말한 상태 ${f.check.state}`
				: `the service's state was ${f.check.state}`
			: `${ko ? "상태를 읽지 못했습니다" : "the state could not be read"}${f.check.service ? ` (${factsText(f.check.service)})` : ""}`
		: "";
	return [
		`${ko ? "단계" : "step"}: ${pick(STEP_TEXT[f.step], lang)}`,
		`${ko ? "이유" : "why"}: ${pick(WHY_TEXT[f.why], lang)}${numbers ? ` (${f.service?.name ? `${f.service.name}: ` : ""}${numbers})` : ""}`,
		...(f.service?.said
			? [`${ko ? "서비스의 말" : "it said"}: ${JSON.stringify(f.service.said)}`]
			: []),
		...(looked ? [`${ko ? "확인" : "checked"}: ${looked}`] : []),
		...(f.check?.likelyNotPublished
			? [
					ko
						? "짐작: 아직 게시 전 상태라 게시되지 않았을 가능성이 크지만, 확인된 것은 아닙니다"
						: "likely: that state comes before publishing, so probably nothing was published; this is not confirmed",
				]
			: []),
		`${ko ? "게시 여부" : "published"}: ${pick(PUBLISHED_TEXT[f.published], lang)}`,
		`${ko ? "다시 하기" : "again"}: ${pick(RETRY_TEXT[f.retry], lang)}`,
	];
}
