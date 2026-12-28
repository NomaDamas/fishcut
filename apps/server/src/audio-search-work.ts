// 소리 검색's fetch worker (audio-search-jobs.ts is the daemon side). One search result in, one audio file in the
// project's import folder out, with its 출처 기록; the worker never sees the document. The file is read from the
// source's media host without any key.

import { join } from "node:path";
import { sha256File } from "@fishcut/core/file-hash";
import type { Json } from "@fishcut/core/kernel";
import {
	type AudioSearch,
	CAPABILITIES,
	loadProviders,
} from "@fishcut/core/providers";
import { importAudioFile } from "./audio-import.ts";
import type { FetchedAudio } from "./audio-search-jobs.ts";
import { fetchSearchItem, inProviderWorkDir } from "./provider-work.ts";
import type { WorkerJob } from "./worker.ts";

export const audioSearchFetchWorker: WorkerJob = {
	type: "audio_search.fetch",
	async run(params, ctx) {
		const provider = loadProviders().registry.require<AudioSearch>(
			String(params.provider),
			CAPABILITIES.audioSearch,
		);
		return inProviderWorkDir(ctx, "fetched-audio-", async (workDir) => {
			const raw = join(workDir, "audio.bin");
			const { item, fetched } = await fetchSearchItem(
				provider,
				params,
				ctx,
				workDir,
				raw,
			);
			const want = typeof params.sha256 === "string" ? params.sha256 : null;
			if (want) {
				const got = (await sha256File(raw)).sha256;
				if (got !== want)
					throw new Error(
						`sha256_mismatch: the fetched file is ${got}, the pinned item says ${want}; nothing was added`,
					);
			}
			ctx.signal.throwIfAborted();
			const placed = await importAudioFile(
				raw,
				`${item.source}-${item.title}`,
				item.id.slice(0, 12),
				String(params.project_dir),
				ctx,
			);
			ctx.progress(1, "audio ready");
			const result: FetchedAudio = { ...placed, record: fetched.record, item };
			return result as unknown as Json;
		});
	},
};
