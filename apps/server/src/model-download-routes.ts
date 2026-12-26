import type { ModelDownloadService } from "./model-downloads.ts";

/** Model preparation jobs are daemon-owned and do not belong to a project. */
export function modelDownloadRoute(
	method: string,
	parts: readonly string[],
	service: ModelDownloadService,
): Record<string, unknown> | undefined | Promise<Record<string, unknown>> {
	if (parts[0] !== "api") return undefined;
	if (
		method === "GET" &&
		parts.length === 3 &&
		parts[1] === "model-downloads"
	) {
		return { download: service.get(decodeURIComponent(parts[2] ?? "")) };
	}
	if (
		method === "POST" &&
		parts.length === 4 &&
		parts[1] === "model-downloads" &&
		parts[3] === "cancel"
	)
		return { download: service.cancel(decodeURIComponent(parts[2] ?? "")) };
	if (
		method === "POST" &&
		parts.length === 6 &&
		parts[1] === "providers" &&
		parts[3] === "models" &&
		parts[5] === "download"
	) {
		return {
			download: service.start(
				decodeURIComponent(parts[2] ?? ""),
				decodeURIComponent(parts[4] ?? ""),
			),
		};
	}
	return undefined;
}
