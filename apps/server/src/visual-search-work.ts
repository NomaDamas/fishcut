// 사진과 영상 검색's fetch worker (visual-search-jobs.ts is the daemon side). One search result in, one picture or
// video file in the project's import folder out, with its 출처 기록; the worker never sees the document. The file is
// read from the source's media host without any key.
import { join } from "node:path";
import type { Json } from "@fishcut/core/kernel";
import {
	CAPABILITIES,
	loadProviders,
	type VisualSearch,
} from "@fishcut/core/providers";
import { fetchSearchItem, inProviderWorkDir } from "./provider-work.ts";
import { importVisualFile } from "./visual-import.ts";
import type { FetchedVisual } from "./visual-search-jobs.ts";
import type { WorkerJob } from "./worker.ts";

export const visualSearchFetchWorker: WorkerJob = {
	type: "visual_search.fetch",
	async run(params, ctx) {
		const provider = loadProviders().registry.require<VisualSearch>(
			String(params.provider),
			CAPABILITIES.visualSearch,
		);
		return inProviderWorkDir(ctx, "fetched-visual-", async (workDir) => {
			const raw = join(workDir, "media.bin");
			const { item, fetched } = await fetchSearchItem(
				provider,
				params,
				ctx,
				workDir,
				raw,
			);
			ctx.signal.throwIfAborted();
			const placed = await importVisualFile(
				raw,
				item.media,
				fetched.type,
				item.file_type,
				`${item.source}-${item.title}`,
				item.id.slice(0, 16),
				String(params.project_dir),
				ctx,
			);
			ctx.progress(1, `${item.media} ready`);
			const result: FetchedVisual = { ...placed, record: fetched.record, item };
			return result as unknown as Json;
		});
	},
};
