// Why the browser did not play, read or record a sound (#2224). Only the browser's name for the cause goes on the screen:
// its own sentence is English and differs between browsers.

/** `NotSupportedError`, `EncodingError`, ...; undefined for an error that names nothing. */
export function errorKind(error: unknown): string | undefined {
	if (typeof error !== "object" || error === null || !("name" in error))
		return undefined;
	const { name } = error;
	return typeof name === "string" && /^[A-Z][A-Za-z]+Error$/.test(name)
		? name
		: undefined;
}

/** `text (NotFoundError)`: a sentence with the browser's name for the cause. */
export const withKind = (text: string, error: unknown): string =>
	`${text.replace(/\.$/, "")} (${errorKind(error) ?? "원인 미확인"})`;

/** The line for a `play()` that was refused; null when it was only stopped before it began. */
export const playFailure = (error: unknown): string | null =>
	errorKind(error) === "AbortError"
		? null
		: withKind("소리를 재생할 수 없습니다", error);

const MEDIA_ERRORS: { readonly [code: number]: string } = {
	1: "읽기가 중단되었습니다",
	2: "파일을 받는 중에 연결이 끊겼습니다",
	3: "소리를 해독하지 못했습니다",
	4: "파일을 받지 못했거나 지원하지 않는 형식입니다",
};

/** The line for a media element's `error`. */
export const mediaFailure = (
	error: { readonly code: number } | null | undefined,
): string =>
	`오디오 파일을 읽을 수 없습니다 (${MEDIA_ERRORS[error?.code ?? 0] ?? "원인 미확인"})`;
