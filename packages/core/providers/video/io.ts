import { writeFileSync } from "node:fs";
import { setTimeout } from "node:timers/promises";
import { answerJson } from "../external.ts";
import { ProviderError } from "../provider.ts";

export async function pause(ms: number, signal?: AbortSignal): Promise<void> {
	try {
		await setTimeout(ms, undefined, { signal });
	} catch {
		throw new ProviderError("canceled", "생성이 취소되었습니다");
	}
}
/** Bounded download; write only after the whole body arrived. */
export async function saveMedia(
	response: Response,
	out: string,
): Promise<{ path: string; bytes: number }> {
	if (!response.ok)
		throw new ProviderError(
			"bad_result",
			`미디어 다운로드 실패 (HTTP ${response.status})`,
		);
	const reader = response.body?.getReader();
	if (!reader)
		throw new ProviderError("bad_result", "미디어 응답이 비어 있습니다");
	const chunks: Uint8Array[] = [];
	let bytes = 0;
	try {
		for (;;) {
			const item = await reader.read();
			if (item.done) break;
			bytes += item.value.length;
			if (bytes > 512 * 1024 * 1024) {
				await reader.cancel();
				throw new ProviderError(
					"bad_result",
					"미디어가 512 MiB 제한을 넘었습니다",
				);
			}
			chunks.push(item.value);
		}
	} finally {
		reader.releaseLock();
	}
	if (!bytes)
		throw new ProviderError("bad_result", "미디어 응답이 비어 있습니다");
	writeFileSync(out, Buffer.concat(chunks));
	return { path: out, bytes };
}

/** Never expose a service body through a JSON parser exception. */
export async function readJson<T>(response: Response): Promise<T> {
	const bad =
		"생성 서비스의 JSON 응답이 올바르지 않습니다. 요청은 자동 재시도하지 않습니다";
	const value = await answerJson(response, "bad_result", {
		bad,
		lost: "생성 서비스의 응답을 끝까지 받지 못했습니다. 요청은 자동 재시도하지 않습니다",
	});
	if (!value || typeof value !== "object" || Array.isArray(value))
		throw new ProviderError("bad_result", `${bad} (객체가 아님)`);
	return value as T;
}
