// Fake ReferenceDownload provider for tests: no network and no yt-dlp. It "downloads" the file named by
// FISHCUT_FAKE_DOWNLOAD_FILE (copied into the work folder) and answers fixed source facts. A link with "fail" in it
// fails like a site that refuses; a link with "slow" holds the run for 20 s (FISHCUT_FAKE_DOWNLOAD_DELAY_MS holds
// every run) and a cancel stops it, so a test can see the job running. Load into a daemon with
// FISHCUT_PROVIDER_MODULES=<this file>; the last registered provider of a capability is the default, so this
// one takes over from yt-dlp.
import { copyFileSync } from "node:fs";
import { basename, join } from "node:path";
import { CAPABILITIES } from "../capabilities.ts";
import type { ModelCatalog } from "../catalog.ts";
import {
	Provider,
	ProviderError,
	type ProviderRegistry,
	type RunContext,
} from "../provider.ts";
import {
	checkDownloadUrl,
	type DownloadRequest,
	type DownloadResult,
	type ReferenceDownload,
} from "../reference/download.ts";

export const FAKE_DOWNLOAD_FACTS = {
	title: "Fake 쇼츠 제목",
	description: "Fake 첫 줄\n\n#fake #쇼츠",
	uploader: "Fake Uploader",
	channel: "Fake Channel",
	upload_date: "2026-11-01",
	view_count: 12345,
	license: "Creative Commons Attribution license (reuse allowed)",
} as const;

export class FakeDownloadProvider
	extends Provider
	implements ReferenceDownload
{
	readonly id = "fake-download";
	readonly label = "Fake 내려받기 (a file from FISHCUT_FAKE_DOWNLOAD_FILE)";
	readonly capabilities = [CAPABILITIES.referenceDownload];
	readonly runs = "local" as const;

	async download(
		req: DownloadRequest,
		ctx: RunContext,
	): Promise<DownloadResult> {
		const url = checkDownloadUrl(req.url);
		const delay = url.includes("slow")
			? 20_000
			: Number(process.env.FISHCUT_FAKE_DOWNLOAD_DELAY_MS ?? 0);
		const until = Date.now() + delay;
		while (Date.now() < until) {
			if (ctx.signal?.aborted)
				throw new ProviderError("cancelled", "fake-download: cancelled", true);
			ctx.progress?.(0.5, "내려받는 중");
			await Bun.sleep(25);
		}
		if (url.includes("fail"))
			throw new ProviderError(
				"provider_failed",
				"fake-download: ERROR: Video unavailable",
			);
		const source = process.env.FISHCUT_FAKE_DOWNLOAD_FILE;
		if (!source)
			throw new ProviderError(
				"tool_missing",
				"set FISHCUT_FAKE_DOWNLOAD_FILE to the file the fake downloads",
			);
		const file = join(
			ctx.workDir,
			`download.${basename(source).split(".").pop()}`,
		);
		copyFileSync(source, file);
		ctx.progress?.(1, "내려받음");
		return {
			file,
			facts: {
				source_url: url,
				duration_s: 3,
				...FAKE_DOWNLOAD_FACTS,
				// a site that sends terminal escapes in its text (the daemon must clean them)
				...(url.includes("evil")
					? {
							title:
								"Evil \u001b]8;;http://evil\u0007link\u001b]8;;\u0007\u001b[2J title",
							channel: "Chan\u001b[2Jnel",
						}
					: {}),
			},
			tool: { name: this.id, version: "0.0-fake" },
		};
	}
}

export function registerProviders(
	registry: ProviderRegistry,
	_catalog: ModelCatalog,
): void {
	registry.register(new FakeDownloadProvider());
}
