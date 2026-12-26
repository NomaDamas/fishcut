// Reference datasets in the daemon (glossary 레퍼런스 데이터셋, #2215). The files and the checks are in
// `packages/core/discovery/dataset*.ts`; this holds what the daemon adds: the data folder, a dataset's rows kept in memory
// after the first query (a dataset can have 35,000 rows, so nothing is read for the list and the rows go away again when
// nobody asks for a while), and the refusals as API errors.
//
// A dataset is separate from the candidate store (`reference-discovery.json`): nothing here writes a candidate. A row
// becomes a candidate only through `candidateRecord`, whose answer the discovery routes hand to `import` and `save`.

import type { BrowseDataset } from "@fishcut/core/discovery/browse";
import {
	DatasetError,
	type DatasetErrorCode,
	type DatasetHeader,
	type DatasetIndex,
	type DatasetPage,
	type DatasetRowDetail,
	type DatasetSummary,
	datasetHeader,
	datasetPictureLink,
	datasetRowCandidate,
	datasetRowDetail,
	datasetRowOf,
	parseDatasetQuery,
	queryDataset,
} from "@fishcut/core/discovery/dataset";
import {
	datasetPictureFile,
	type InstallReport,
	installDataset,
	listDatasets,
	readDataset,
	readDatasetPictures,
	removeDataset,
	writeDatasetPicture,
} from "@fishcut/core/discovery/dataset-store";
import { type Json, truthy } from "@fishcut/core/kernel";
import { apiError, badParams } from "./errors.ts";
import { clientPath } from "./paths.ts";
import {
	requestCards,
	type ThumbnailFetcher,
	type ThumbnailItem,
	type ThumbnailStatus,
} from "./thumbnail-fetcher.ts";

/** How long a dataset's rows stay in memory after the last request that used them. */
const IDLE_MS = 10 * 60 * 1000;

const STATUS: Record<DatasetErrorCode, number> = {
	bad_path: 400,
	bad_query: 400,
	bad_manifest: 422,
	bad_rows: 422,
	empty: 422,
	too_large: 413,
	exists: 409,
	not_found: 404,
	not_saveable: 422,
};

/** A dataset refusal as the API says it: `dataset_<code>` with the status of that kind of refusal. Other errors pass through. */
export function datasetApiError(error: unknown): unknown {
	if (!(error instanceof DatasetError)) return error;
	return apiError(
		STATUS[error.code],
		`dataset_${error.code}`,
		error.message,
		truthy({ details: error.details as unknown as Json }),
	);
}

export class ReferenceDatasets {
	readonly #dataDir: string;
	readonly #idleMs: number;
	readonly #loaded = new Map<string, Promise<DatasetIndex>>();
	readonly #timers = new Map<string, ReturnType<typeof setTimeout>>();
	/** Dataset id -> its row id -> picture file name (the pictures the daemon fetched, #2229), read once and kept with the rows. */
	readonly #pictures = new Map<string, Record<string, string>>();
	readonly #fetcher: ThumbnailFetcher | undefined;

	constructor(
		dataDir: string,
		options: { idleMs?: number; fetcher?: ThumbnailFetcher } = {},
	) {
		this.#dataDir = dataDir;
		this.#idleMs = options.idleMs ?? IDLE_MS;
		this.#fetcher = options.fetcher;
	}

	/** The installed datasets. Reads each manifest, never the rows. */
	list(): DatasetSummary[] {
		return listDatasets(this.#dataDir);
	}

	/** Are this dataset's rows in memory now? */
	isLoaded(id: string): boolean {
		return this.#loaded.has(id);
	}

	/** Installs the folder named by `path` (this computer's file system: the daemon reads it). */
	async install(body: Record<string, unknown>): Promise<{
		dataset: DatasetSummary;
		report: InstallReport;
	}> {
		if (typeof body.path !== "string" || body.path === "")
			throw badParams(
				"path is required: the folder that holds manifest.json and rows.jsonl",
			);
		if (body.replace !== undefined && typeof body.replace !== "boolean")
			throw badParams("replace must be true or false");
		try {
			const done = await installDataset(this.#dataDir, clientPath(body.path), {
				replace: body.replace === true,
			});
			this.#forget(done.dataset.id);
			return done;
		} catch (error) {
			throw datasetApiError(error);
		}
	}

	remove(id: string): void {
		try {
			removeDataset(this.#dataDir, id);
		} catch (error) {
			throw datasetApiError(error);
		}
		this.#forget(id);
	}

	/**
	 * Every installed dataset that reads, its rows from memory, for 둘러보기 (#2837): one that does not read is left out.
	 */
	async browseSets(): Promise<BrowseDataset[]> {
		const sets: BrowseDataset[] = [];
		for (const { id } of this.list()) {
			try {
				const index = await this.#index(id);
				const names = this.#pictureNames(id);
				sets.push({
					index,
					picture: (rowId) => this.#pictureUrl(id, rowId, names),
				});
			} catch {}
		}
		return sets;
	}

	/** One page of rows under the request's filters (`parseDatasetQuery`), with the counts of every facet. */
	async query(
		id: string,
		params: URLSearchParams | Record<string, unknown>,
	): Promise<
		DatasetPage & { dataset: DatasetHeader; thumbnails?: ThumbnailStatus }
	> {
		try {
			const query = parseDatasetQuery(params);
			const index = await this.#index(id);
			const page = queryDataset(index, query);
			const pictures = this.#pictureNames(id);
			return {
				dataset: datasetHeader(index.manifest),
				...page,
				rows: page.rows.map((row) => ({
					...row,
					picture: row.picture ?? this.#pictureUrl(id, row.id, pictures),
				})),
				...truthy({ thumbnails: this.#fetcher?.status() }),
			};
		} catch (error) {
			throw datasetApiError(error);
		}
	}

	/** One row, whole (its beats, its reading, the full text), with the dataset it belongs to. */
	async row(
		id: string,
		rowId: string,
	): Promise<{ dataset: DatasetHeader; row: DatasetRowDetail }> {
		try {
			const { manifest, row } = await this.#row(id, rowId);
			const detail = datasetRowDetail(row);
			return {
				dataset: datasetHeader(manifest),
				row: {
					...detail,
					picture:
						detail.picture ??
						this.#pictureUrl(id, row.id, this.#pictureNames(id)),
				},
			};
		} catch (error) {
			throw datasetApiError(error);
		}
	}

	/** The `discover import` record of a row (an external observation), or the refusal that it cannot be one. */
	async candidateRecord(
		id: string,
		rowId: string,
	): Promise<Record<string, unknown>> {
		try {
			const { manifest, row } = await this.#row(id, rowId);
			return datasetRowCandidate(manifest, row);
		} catch (error) {
			throw datasetApiError(error);
		}
	}

	/** The stored picture of a row, if `name` (from the row's `picture` address) is the one it has now; else undefined. */
	pictureFile(id: string, rowId: string, name: string): string | undefined {
		return this.#pictureNames(id)[rowId] === name
			? datasetPictureFile(this.#dataDir, id, name)
			: undefined;
	}

	/**
	 * Asks for the pictures of TikTok and Instagram rows that have none (glossary 후보 썸네일, #2229). The request names
	 * rows by id; the link is the one the dataset holds for that row. A picture is kept in the dataset's own folder and
	 * goes with it. See `ReferenceDiscoveryService.requestThumbnails` for the answers.
	 */
	async requestPictures(
		id: string,
		rowIds: readonly string[],
		wait: boolean,
	): Promise<{ items: ThumbnailItem[]; thumbnails: ThumbnailStatus | null }> {
		let index: DatasetIndex;
		try {
			index = await this.#index(id);
		} catch (error) {
			// a dataset removed from the CLI while a page still asks for its cards: the same answer as for a row that is
			// not there (the candidate route answers a removed candidate the same way), not an error the page logs
			if (error instanceof DatasetError && error.code === "not_found")
				return {
					items: [...new Set(rowIds)].map((rowId) => ({
						id: rowId,
						state: "not_found",
						reason: "no_such_dataset",
					})),
					thumbnails: this.#fetcher?.status() ?? null,
				};
			throw datasetApiError(error);
		}
		const fetcher = this.#fetcher;
		const pictureOf = (rowId: string) =>
			this.#pictureUrl(id, rowId, this.#pictureNames(id));
		const items = await requestCards(
			rowIds,
			wait,
			(rowId) => {
				const row = datasetRowOf(index, rowId);
				if (!row) return { state: "not_found" };
				const picture = pictureOf(rowId);
				if (picture) return { state: "stored", picture };
				if (!fetcher) return { state: "unavailable" };
				const source = datasetPictureLink(row);
				if (!source) return { state: "skipped", reason: "no_picture_source" };
				return fetcher.request({
					key: `dataset:${id}:${rowId}`,
					platform: source.platform,
					link: source.link,
					store: (bytes, kind) => {
						const kept = writeDatasetPicture(
							this.#dataDir,
							id,
							rowId,
							bytes,
							kind,
						);
						this.#pictures.delete(id);
						return kept;
					},
				});
			},
			(item) => {
				const picture = pictureOf(item.id);
				if (picture) item.picture = picture;
			},
		);
		return { items, thumbnails: fetcher ? fetcher.status() : null };
	}

	#pictureNames(id: string): Record<string, string> {
		let names = this.#pictures.get(id);
		if (!names) {
			names = readDatasetPictures(this.#dataDir, id);
			this.#pictures.set(id, names);
		}
		return names;
	}

	/** The address a stored picture is served at (same origin; the page loads nothing else for it), or null. */
	#pictureUrl(
		id: string,
		rowId: string,
		names: Record<string, string>,
	): string | null {
		const name = names[rowId];
		return name && datasetPictureFile(this.#dataDir, id, name)
			? `/api/discover/datasets/${encodeURIComponent(id)}/rows/${encodeURIComponent(rowId)}/picture?f=${name}`
			: null;
	}

	stop(): void {
		for (const timer of this.#timers.values()) clearTimeout(timer);
		this.#timers.clear();
		this.#loaded.clear();
		this.#pictures.clear();
	}

	/** The rows of a dataset, read once and shared by requests that come while they are being read. */
	#index(id: string): Promise<DatasetIndex> {
		let loading = this.#loaded.get(id);
		if (!loading) {
			loading = readDataset(this.#dataDir, id);
			this.#loaded.set(id, loading);
			const started = loading;
			started.catch(() => {
				if (this.#loaded.get(id) === started) this.#forget(id);
			});
		}
		this.#touch(id);
		return loading;
	}

	async #row(id: string, rowId: string) {
		const index = await this.#index(id);
		const row = datasetRowOf(index, rowId);
		if (!row)
			throw new DatasetError("not_found", `no row ${rowId} in dataset ${id}`);
		return { manifest: index.manifest, row };
	}

	#touch(id: string): void {
		const old = this.#timers.get(id);
		if (old) clearTimeout(old);
		const timer = setTimeout(() => this.#forget(id), this.#idleMs);
		// it never keeps the daemon alive
		timer.unref();
		this.#timers.set(id, timer);
	}

	#forget(id: string): void {
		this.#loaded.delete(id);
		this.#pictures.delete(id);
		const timer = this.#timers.get(id);
		if (timer) clearTimeout(timer);
		this.#timers.delete(id);
	}
}
