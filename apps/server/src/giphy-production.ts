// Personal production workflow, separate from the editor's licensed stock catalog (#156).

import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { Asset } from "@fishcut/core/document";
import { FFMPEG } from "@fishcut/core/ffmpeg";
import type { Json } from "@fishcut/core/kernel";
import { withCause } from "@fishcut/core/protocol/failure";
import {
	causeText,
	createKeyReader,
	safeExternalTail,
} from "@fishcut/core/providers";
import { discardGeneratedAudio } from "./audio-generation-jobs.ts";
import { ApiError, apiError, badParams } from "./errors.ts";
import type { AssetWorkspace } from "./import-file.ts";
import { guardHolds, hashFile, MediaCache } from "./media-cache.ts";
import type { Project } from "./project.ts";
import { importVisualFile } from "./visual-import.ts";

export const GIPHY_DEFAULT_LIMIT = 3;
export const GIPHY_DEFAULT_DURATION_US = 3_000_000;
const SEARCH_LIMIT = 12;
const MAX_RECEIPTS = 48;
const RECEIPT_MS = 20 * 60_000;
const MEDIA_LIMIT = 24 * 1024 * 1024;
const ID = /^[A-Za-z0-9_-]{1,80}$/;
const CDN = /^media\d*\.giphy\.com$/;
const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);
const NEVER = new AbortController().signal;

export type GiphyCandidate = {
	id: string;
	title: string;
	author: string;
	source_url: string;
};

interface Receipt {
	candidate: GiphyCandidate;
	mp4: URL;
	expires: number;
}

type GiphySource = GiphyCandidate & {
	provider: "giphy";
	rights_status: "unverified";
};

type GiphyImport = {
	asset_id: string;
	duration_us: number;
	source: GiphySource;
};

interface Options {
	dataDir: string;
	assetWorkspace?: AssetWorkspace;
	key?: () => string | undefined;
	env?: NodeJS.ProcessEnv;
}

function url(value: unknown): URL | undefined {
	if (typeof value !== "string" || value.length > 2048) return;
	try {
		const parsed = new URL(value);
		if (!parsed.username && !parsed.password) return parsed;
	} catch {}
}

function label(value: unknown, fallback = ""): string {
	return typeof value === "string"
		? value
				.replace(/[\p{Cc}\p{Cf}]/gu, " ")
				.trim()
				.slice(0, 180) || fallback
		: fallback;
}

function row(value: unknown): Record<string, unknown> | undefined {
	return value && typeof value === "object" && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: undefined;
}

function config(env: NodeJS.ProcessEnv): { base: URL; fixture: boolean } {
	const override = env.FISHCUT_API_BASE_GIPHY;
	const base = url(override || "https://api.giphy.com");
	const fixture = Boolean(override);
	if (
		!base ||
		(fixture &&
			(!LOOPBACK.has(base.hostname) ||
				!["http:", "https:"].includes(base.protocol))) ||
		(!fixture && env.FISHCUT_API_FAKE_ONLY === "1")
	)
		throw apiError(
			503,
			"giphy_unavailable",
			"GIPHY is unavailable in this daemon",
		);
	return { base, fixture };
}

function receipt(
	value: unknown,
	base: URL,
	fixture: boolean,
): Receipt | undefined {
	const item = row(value);
	const id = item?.id;
	if (typeof id !== "string" || !ID.test(id)) return;
	const mp4 = url(row(row(item?.images)?.original)?.mp4);
	if (
		!mp4 ||
		(fixture
			? mp4.origin !== base.origin
			: mp4.protocol !== "https:" || !!mp4.port || !CDN.test(mp4.hostname))
	)
		return;
	const page = url(item?.url);
	return {
		candidate: {
			id,
			title: label(item?.title, "GIPHY"),
			author: label(item?.username),
			source_url:
				page?.origin === "https://giphy.com"
					? `https://giphy.com${page.pathname}`
					: `https://giphy.com/gifs/${id}`,
		},
		mp4,
		expires: Date.now() + RECEIPT_MS,
	};
}

/** Status and sizes only: neither the service URL (contains a key) nor its body enter an error. */
async function read(
	target: URL,
	max: number,
	signal: AbortSignal,
): Promise<Uint8Array> {
	const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(20_000)]);
	try {
		const answer = await fetch(target, {
			signal: requestSignal,
			redirect: "error",
		});
		if (!answer.ok) {
			await answer.body?.cancel();
			if (answer.status === 429)
				throw apiError(429, "rate_limited", "GIPHY request limit reached", {
					retryable: true,
				});
			if (answer.status === 401 || answer.status === 403)
				throw apiError(403, "key_rejected", "GIPHY rejected the API key");
			throw apiError(502, "giphy_unavailable", "GIPHY returned an error");
		}
		if (!answer.body)
			throw apiError(502, "bad_result", "GIPHY returned an empty response");
		const reader = answer.body.getReader();
		const chunks: Uint8Array[] = [];
		let size = 0;
		try {
			for (;;) {
				const next = await reader.read();
				if (next.done) break;
				size += next.value.length;
				if (size > max)
					throw apiError(502, "bad_result", "GIPHY response is too large");
				chunks.push(next.value);
			}
			return new Uint8Array(Buffer.concat(chunks, size));
		} finally {
			void reader.cancel().catch(() => {});
		}
	} catch (error) {
		signal.throwIfAborted();
		if (error instanceof ApiError) throw error;
		throw apiError(
			502,
			"giphy_unavailable",
			withCause("GIPHY could not be reached", error),
		);
	}
}

function projectDirectories(projectDir: string): void {
	for (const name of ["media", "media/imported"]) {
		const path = join(projectDir, name);
		const existing = lstatSync(path, { throwIfNoEntry: false });
		if (existing && !existing.isDirectory())
			throw apiError(
				409,
				"bad_destination",
				"project media import directory is invalid",
			);
	}
}

async function encode(
	raw: string,
	out: string,
	durationUs: number,
	signal: AbortSignal,
): Promise<void> {
	signal.throwIfAborted();
	const runSignal = AbortSignal.any([signal, AbortSignal.timeout(45_000)]);
	const encoder = Bun.spawn(
		[
			FFMPEG,
			"-nostdin",
			"-v",
			"error",
			"-y",
			"-protocol_whitelist",
			"file",
			"-stream_loop",
			"-1",
			"-i",
			raw,
			"-map",
			"0:v:0",
			"-an",
			"-sn",
			"-dn",
			"-vf",
			"fps=30,scale=w='min(1080,iw)':h='min(1080,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1",
			"-t",
			String(durationUs / 1_000_000),
			"-c:v",
			"libx264",
			"-threads",
			"2",
			"-pix_fmt",
			"yuv420p",
			"-movflags",
			"+faststart",
			out,
		],
		{ stdin: "ignore", stdout: "ignore", stderr: "pipe" },
	);
	const cancel = () => encoder.kill("SIGKILL");
	runSignal.addEventListener("abort", cancel, { once: true });
	try {
		if (runSignal.aborted) cancel();
		const [said, status] = await Promise.all([
			new Response(encoder.stderr).text(),
			encoder.exited,
		]);
		signal.throwIfAborted();
		if (status !== 0)
			throw apiError(
				422,
				"bad_result",
				runSignal.aborted
					? "GIPHY media could not be converted (stopped after 45 s)"
					: `GIPHY media could not be converted (ffmpeg exited ${status}${said.trim() ? `: ${safeExternalTail(said)}` : ""})`,
			);
	} finally {
		runSignal.removeEventListener("abort", cancel);
	}
}

/** One instance per daemon. Only this open project's recent search can authorize a download. */
export class GiphyProduction {
	readonly #receipts = new WeakMap<Project, Map<string, Receipt>>();
	readonly #working = new WeakSet<Project>();
	readonly #env: NodeJS.ProcessEnv;
	readonly #key: () => string | undefined;

	constructor(readonly options: Options) {
		this.#env = options.env ?? process.env;
		const keys = createKeyReader(this.#env);
		this.#key = options.key ?? (() => keys("GIPHY_API_KEY"));
	}

	async search(
		project: Project,
		q: string,
		limit = GIPHY_DEFAULT_LIMIT,
		signal = NEVER,
	): Promise<{ candidates: GiphyCandidate[] }> {
		const term = q.trim();
		if (
			!term ||
			term.length > 160 ||
			!Number.isInteger(limit) ||
			limit < 1 ||
			limit > SEARCH_LIMIT
		)
			throw badParams(
				"GIPHY needs a query up to 160 characters and a limit from 1 to 12",
			);
		signal.throwIfAborted();
		const { base, fixture } = config(this.#env);
		const key = this.#key();
		if (!key)
			throw apiError(
				412,
				"key_missing",
				"Connect GIPHY_API_KEY to search GIPHY",
			);
		const target = new URL("/v1/gifs/search", base);
		target.search = new URLSearchParams({
			api_key: key,
			q: term,
			limit: String(limit),
			rating: "pg-13",
		}).toString();
		let answer: unknown;
		try {
			answer = JSON.parse(
				new TextDecoder().decode(await read(target, 1024 * 1024, signal)),
			);
		} catch (error) {
			if (error instanceof SyntaxError)
				throw apiError(502, "bad_result", "GIPHY returned invalid search data");
			throw error;
		}
		const data = row(answer)?.data;
		if (!Array.isArray(data))
			throw apiError(502, "bad_result", "GIPHY returned invalid search data");
		const saved = this.#receipts.get(project) ?? new Map<string, Receipt>();
		const candidates = new Map<string, GiphyCandidate>();
		for (const wire of data.slice(0, limit)) {
			const found = receipt(wire, base, fixture);
			if (!found || candidates.has(found.candidate.id)) continue;
			const id = found.candidate.id;
			saved.delete(id);
			saved.set(id, found);
			candidates.set(id, { ...found.candidate });
		}
		for (const id of saved.keys()) {
			if (saved.size <= MAX_RECEIPTS) break;
			saved.delete(id);
		}
		this.#receipts.set(project, saved);
		return { candidates: [...candidates.values()] };
	}

	async import(
		project: Project,
		id: string,
		durationUs = GIPHY_DEFAULT_DURATION_US,
		signal = NEVER,
	): Promise<GiphyImport> {
		if (
			!ID.test(id) ||
			!Number.isSafeInteger(durationUs) ||
			durationUs < 100_000 ||
			durationUs > 60_000_000
		)
			throw badParams(
				"GIPHY needs a candidate ID and a duration from 0.1 to 60 seconds",
			);
		signal.throwIfAborted();
		const found = this.#receipts.get(project)?.get(id);
		if (!found || found.expires < Date.now())
			throw apiError(
				404,
				"giphy_candidate_missing",
				"Search GIPHY in this project before importing that candidate",
			);
		const source: GiphySource = {
			...found.candidate,
			provider: "giphy",
			rights_status: "unverified",
		};
		const recipe = createHash("sha256")
			.update(JSON.stringify(["giphy", id, durationUs, 1]))
			.digest("hex");
		projectDirectories(project.dir);
		const existing = project.doc.assets.find(
			(asset) =>
				asset.provenance?.provider === "giphy" &&
				asset.provenance.recipe_hash === recipe,
		);
		if (this.#working.has(project))
			throw apiError(
				409,
				"giphy_import_running",
				"A GIPHY import is already running in this project",
				{ retryable: true },
			);
		this.#working.add(project);
		const closed = new AbortController();
		const unsubscribe = project.subscribe((event) => {
			if (event.event === "closed" || event.event === "stopping")
				closed.abort(
					apiError(
						409,
						"project_closed",
						"The project was closed during GIPHY import",
					),
				);
		});
		const active = AbortSignal.any([signal, closed.signal]);
		let work: string | undefined;
		let placed: Awaited<ReturnType<typeof importVisualFile>> | undefined;
		try {
			if (existing) {
				const reused = await this.#reuse(project, existing, id, durationUs);
				active.throwIfAborted();
				if (!project.doc.assets.includes(existing))
					throw apiError(
						409,
						"giphy_import_changed",
						"The existing GIPHY asset changed during verification. No file was replaced.",
					);
				return reused;
			}
			if (!existsSync(FFMPEG))
				throw apiError(
					503,
					"tool_missing",
					"The pinned Fishcut FFmpeg is unavailable",
				);
			const data = await read(found.mp4, MEDIA_LIMIT, active);
			if (
				data.length < 12 ||
				Buffer.from(data.subarray(4, 8)).toString("ascii") !== "ftyp"
			)
				throw apiError(422, "bad_result", "GIPHY media is not an MP4");
			const tmp = join(this.options.dataDir, "tmp");
			mkdirSync(tmp, { recursive: true, mode: 0o700 });
			work = mkdtempSync(join(tmp, "giphy-"));
			const raw = join(work, "raw.mp4");
			const out = join(work, "loop.mp4");
			await Bun.write(raw, data);
			await encode(raw, out, durationUs, active);
			projectDirectories(project.dir);
			placed = await importVisualFile(
				out,
				"video",
				"video/mp4",
				"mp4",
				"giphy",
				recipe.slice(0, 16),
				project.dir,
				{
					dataDir: this.options.dataDir,
					assetWorkspace: this.options.assetWorkspace,
					signal: active,
				},
			);
			const file = placed;
			const { width, height, duration_us } = file.metadata;
			if (!width || !height || !duration_us)
				throw apiError(
					422,
					"bad_result",
					"The converted GIPHY video has no usable duration or size",
				);
			const commit = () => {
				active.throwIfAborted();
				const result = project.apply({
					actor: "system",
					label: "GIPHY 영상 가져오기",
					commands: [
						{
							type: "asset.add",
							params: {
								kind: "video",
								name: source.title,
								source: {
									root: "project",
									path: file.path,
									sha256: file.sha256,
									bytes: file.bytes,
								},
								provenance: {
									provider: "giphy",
									recipe_hash: recipe,
									params: { ...source, requested_duration_us: durationUs },
								},
								props: { width, height, duration_us, has_audio: false },
							},
						},
					],
				});
				const assetId = result.ok && result.changed_ids[0];
				if (!assetId)
					throw apiError(
						422,
						"giphy_import_rejected",
						"The project refused the GIPHY asset",
					);
				return { asset_id: assetId, duration_us, source };
			};
			return project.isDraft
				? await project.draftTurn(true, async () => commit())
				: commit();
		} catch (error) {
			if (placed) discardGeneratedAudio(project, placed as unknown as Json);
			throw error;
		} finally {
			unsubscribe();
			this.#working.delete(project);
			if (work) rmSync(work, { force: true, recursive: true });
		}
	}

	async #reuse(
		project: Project,
		asset: Asset,
		id: string,
		durationUs: number,
	): Promise<GiphyImport> {
		const locator = asset.source;
		const saved = asset.provenance?.params;
		const page = url(saved?.source_url);
		const changed = (what: string) =>
			apiError(
				409,
				"giphy_import_changed",
				`The existing GIPHY import could not be verified against the project record (${what}). Its file and asset were left untouched.`,
			);
		if (
			asset.kind !== "video" ||
			locator?.root !== "project" ||
			!/^media\/imported\/[^/]+$/.test(locator.path) ||
			saved?.id !== id ||
			saved.provider !== "giphy" ||
			saved.rights_status !== "unverified" ||
			saved.requested_duration_us !== durationUs ||
			typeof saved.title !== "string" ||
			typeof saved.author !== "string" ||
			page?.origin !== "https://giphy.com" ||
			page.search ||
			page.hash
		)
			throw changed("the asset's record is not this GIPHY item at this length");

		const path = join(project.dir, locator.path);
		try {
			if (!lstatSync(path, { throwIfNoEntry: false })?.isFile())
				throw changed("its file is not there");
			const hashed = await hashFile(path);
			if (
				hashed.sha256 !== locator.sha256 ||
				(locator.bytes !== undefined && hashed.bytes !== locator.bytes) ||
				!guardHolds(path, hashed.guard)
			)
				throw changed("its file has other content than the record says");
			const { metadata } = await new MediaCache(
				join(this.options.dataDir, "cache", "media"),
			).get(path, undefined, hashed);
			if (
				!metadata.has_video ||
				metadata.has_audio ||
				!metadata.duration_us ||
				metadata.duration_us !== asset.props.duration_us ||
				!metadata.width ||
				metadata.width !== asset.props.width ||
				!metadata.height ||
				metadata.height !== asset.props.height ||
				asset.props.has_audio !== false ||
				!guardHolds(path, hashed.guard)
			)
				throw changed("its length, size or sound is not what the record says");
			return {
				asset_id: asset.id,
				duration_us: metadata.duration_us,
				source: {
					id,
					provider: "giphy",
					rights_status: "unverified",
					title: saved.title,
					author: saved.author,
					source_url: `https://giphy.com${page.pathname}`,
				},
			};
		} catch (error) {
			if (
				error instanceof ApiError &&
				error.body.code === "giphy_import_changed"
			)
				throw error;
			throw changed(causeText(error));
		}
	}
}
