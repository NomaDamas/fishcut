// The one place that turns a thrown value into the line the screen shows (#1681, #1743). `String(error)` of an Error
// is `name: message`, so a DaemonError (`shared/api/daemon.ts`) printed as "DaemonError: <the daemon's sentence>" and a
// failed `fetch` as "TypeError: ...". The screen shows the sentence only, and never the daemon's code: a code the
// table in `error-sentences.ts` knows shows its Korean sentence, any other failure shows the sentence it carries.
import { errorSentence } from "./error-sentences.ts";

/** What the screen shows for a failure that carries no sentence (a daemon answer without a `message`, `throw ""`). */
export const UNKNOWN_ERROR_MESSAGE = "알 수 없는 오류입니다.";

/** The `code` a failure carries (a DaemonError, a `{code, message}` the daemon sent inside an answer), if any. */
function errorCode(error: unknown): string | undefined {
	if (typeof error !== "object" || error === null || !("code" in error))
		return undefined;
	const { code } = error;
	return typeof code === "string" ? code : undefined;
}

/** `<code>: <sentence>`: a snake_case code (or a one-word one), a colon, the sentence. */
const CODED = /^([a-z][a-z0-9]*(?:_[a-z0-9]+)*): (\S[\s\S]*)$/;

/**
 * A worker's failure reaches the page as one string, `<code>: <sentence>` (the daemon writes `${error.code}:
 * ${error.message}` into the job record, which has no field for the code). The code never shows: the table's sentence
 * for it, else the sentence that follows it.
 */
export function plainSentence(text: string): string {
	const coded = CODED.exec(text);
	const code = coded?.[1];
	const rest = coded?.[2];
	if (code === undefined || rest === undefined) return text;
	return errorSentence(code) ?? rest;
}

const record = (value: unknown): { readonly [key: string]: unknown } =>
	typeof value === "object" && value !== null
		? (value as { [key: string]: unknown })
		: {};

/** `FrameFailureReason` (packages/core/compositor/webcodecs-source.ts) in the screen's words. */
const FRAME_FAILURES: { readonly [reason: string]: string } = {
	decoder_error: "디코더가 오류를 냈습니다",
	read_failed: "영상 데이터를 읽지 못했습니다",
	deadline_exceeded: "디코더가 제시간에 답하지 않았습니다",
	flushed_without_frame:
		"디코더가 오류 없이 끝났지만 이 프레임을 내지 않았습니다",
	frame_released: "프레임이 그리기 전에 해제되었습니다",
};

/** A frame that was not decoded (#2222): which file and time, and what happened. The preview and the export say the same. */
function frameSentence(error: unknown): string | undefined {
	const e = record(error);
	const d = record(e.details);
	const reason = FRAME_FAILURES[String(d.reason)];
	if (e.code !== "frame_not_decoded" || reason === undefined) return undefined;
	const said = record(d.error);
	const words = [said.name, said.message].filter(
		(word) => typeof word === "string" && word !== "",
	);
	const at =
		typeof d.frame_time_us === "number"
			? ` ${(d.frame_time_us / 1e6).toFixed(2)}초`
			: "";
	return `${typeof d.file === "string" ? d.file : "영상"}${at} 프레임을 읽지 못했습니다: ${reason}${words.length > 0 ? ` (${words.join(": ")})` : ""}.${e.retryable === true ? ` 다시 시도하면 될 수 있습니다.${d.reason === "decoder_error" ? " 파일이 망가졌으면 다시 해도 실패합니다." : ""}` : ""}`;
}

/** The sentence of a job that failed: from its parts when the daemon sends them, else from its `error` string. */
export function jobErrorMessage(job: {
	readonly error: string | null;
	readonly failure?: unknown;
}): string | null {
	return (
		frameSentence(job.failure) ??
		(job.error === null ? null : plainSentence(job.error))
	);
}

export function errorMessage(error: unknown): string {
	const frame = frameSentence(error);
	if (frame !== undefined) return frame;
	const code = errorCode(error);
	const known = code === undefined ? undefined : errorSentence(code);
	if (known !== undefined) return known;
	const sentence =
		typeof error === "string"
			? error
			: typeof error === "object" &&
					error !== null &&
					"message" in error &&
					typeof error.message === "string"
				? error.message
				: "";
	return plainSentence(sentence.trim()) || UNKNOWN_ERROR_MESSAGE;
}
