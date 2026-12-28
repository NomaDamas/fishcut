export function checkPreviewAbort(signal?: AbortSignal): void {
	if (signal?.aborted)
		throw (
			signal.reason ??
			new DOMException("미리보기 준비가 취소되었습니다.", "AbortError")
		);
}

// Stop waiting when the user cancels, or when a browser/network operation never settles.
// Neither path leaves a timer or abort listener attached to an otherwise healthy preview.
export function waitForPreview<T>(
	work: Promise<T>,
	signal: AbortSignal | undefined,
	timeoutMs: number,
): Promise<T> {
	checkPreviewAbort(signal);
	return new Promise((resolve, reject) => {
		const clean = () => {
			clearTimeout(timer);
			signal?.removeEventListener("abort", abort);
		};
		const abort = () => {
			clean();
			reject(
				signal?.reason ??
					new DOMException("미리보기 준비가 취소되었습니다.", "AbortError"),
			);
		};
		const timer = setTimeout(() => {
			clean();
			reject(
				new DOMException(
					"미리보기 미디어가 응답하지 않습니다. 다시 시도하세요.",
					"TimeoutError",
				),
			);
		}, timeoutMs);
		signal?.addEventListener("abort", abort, { once: true });
		work.then(
			(value) => {
				clean();
				resolve(value);
			},
			(error) => {
				clean();
				reject(error);
			},
		);
	});
}
