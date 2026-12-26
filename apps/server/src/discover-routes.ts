import { programCliName } from "@fishcut/core/addons";
import type { Actor } from "@fishcut/core/commands";
import type {
	DiscoveryCandidate,
	DiscoveryCandidateView,
	DiscoveryPreview,
} from "@fishcut/core/discovery";
import { REFERENCE_KIND } from "@fishcut/core/document";
import { deviceImport } from "./device-requests.ts";
import { apiError, badParams, notFound } from "./errors.ts";
import { fileResponse } from "./files.ts";
import { clientPath } from "./paths.ts";
import type { ProjectRegistry } from "./projects.ts";
import type { ReferenceDiscoveryService } from "./reference-discovery.ts";
import { remoteForbidden } from "./remote-access.ts";
import { canonicalDir, readProjectDocument } from "./style-references.ts";

/** Where a discovery request came from. */
export interface DiscoverOrigin {
	/** The Unix socket (the CLI), not the port. */
	readonly socket: boolean;
	/** The remote address (a public Host, Tailscale): a read-only viewer. */
	readonly remote: boolean;
}

/** A downloaded reference's own media as a card's picture: the browser draws its first frame. */
export const referenceMedia = (
	projectId: string,
	assetId: string,
): DiscoveryPreview => ({
	kind: "video",
	url: `/api/projects/${encodeURIComponent(projectId)}/media/${encodeURIComponent(assetId)}`,
});

/**
 * The candidates as the API answers them (glossary 후보 썸네일): the stored record without the picture file's name, plus
 * the `preview` its card shows when the candidate has no `thumbnail_url`. The picture the daemon holds comes first, then the
 * first frame of the newest downloaded reference (받은 자리) whose project is open, as the project's own media (the
 * route the remote list already has). The remote address gets no stored picture (the file's route is not on its list).
 * Built on a copy: the store's records are never changed here.
 */
export function candidateViews(
	rows: readonly DiscoveryCandidate[],
	service: ReferenceDiscoveryService,
	projects: ProjectRegistry,
	from: DiscoverOrigin,
): DiscoveryCandidateView[] {
	const open = new Map(projects.list().map((p) => [p.dir, p]));
	return rows.map((c) => {
		const { thumbnail_file: _file, ...rest } = c;
		const preview = ((): DiscoveryPreview | undefined => {
			if (!from.remote && service.hasThumbnail(c))
				return {
					kind: "image",
					url: `/api/discover/candidates/${encodeURIComponent(c.id)}/thumbnail?f=${c.thumbnail_file}`,
				};
			for (const d of [...(c.downloads ?? [])].reverse()) {
				const project = open.get(d.project_dir);
				const asset = project?.doc.assets.find(
					(a) => a.id === d.asset_id && a.kind === REFERENCE_KIND,
				);
				if (project && asset) return referenceMedia(project.id, asset.id);
			}
			return undefined;
		})();
		return preview ? { ...rest, preview } : rest;
	});
}

/** Is this a GET of `path`, where `*` stands for any one part? */
function isGet(req: Request, parts: readonly string[], path: string): boolean {
	const names = path.split("/");
	return (
		req.method === "GET" &&
		parts.length === names.length &&
		names.every((name, i) => name === "*" || name === parts[i])
	);
}

/** One part of an address, read back. */
function decoded(part: string | undefined): string {
	try {
		return decodeURIComponent(part ?? "");
	} catch {
		throw badParams("the address has a bad %-escape");
	}
}

/** `GET /api/discover/candidates/:id/thumbnail`: the picture the daemon holds for a candidate, as a user file (image types only, sandboxed). */
export function discoverThumbnail(
	req: Request,
	parts: readonly string[],
	service: ReferenceDiscoveryService,
): Response | undefined {
	if (!isGet(req, parts, "api/discover/candidates/*/thumbnail"))
		return undefined;
	const file = service.thumbnailOf(decodeURIComponent(parts[3] ?? ""));
	if (!file) throw notFound("This candidate has no thumbnail file");
	return fileResponse(req, file.path, {
		cache: "private, max-age=31536000, immutable",
	});
}

/** The most card ids one request for pictures may name. */
const MAX_PICTURE_IDS = 50;
/** A list of card ids out of a request body: 1 to MAX_PICTURE_IDS texts. */
function idList(value: unknown, name: string): string[] {
	if (
		!Array.isArray(value) ||
		value.length < 1 ||
		value.length > MAX_PICTURE_IDS ||
		value.some((v) => typeof v !== "string" || v === "" || v.length > 200)
	)
		throw badParams(`${name} must be a list of 1 to ${MAX_PICTURE_IDS} ids`);
	return value as string[];
}

/** `GET /api/discover/datasets/:id/rows/:row/picture?f=<name>`: the picture the daemon fetched for a dataset row (#2229). */
export function datasetPicture(
	req: Request,
	url: URL,
	parts: readonly string[],
	service: ReferenceDiscoveryService,
	from: DiscoverOrigin,
): Response | undefined {
	if (!isGet(req, parts, "api/discover/datasets/*/rows/*/picture"))
		return undefined;
	if (from.remote) throw remoteForbidden(`GET /${parts.join("/")}`);
	const file = service.datasets.pictureFile(
		decoded(parts[3]),
		decoded(parts[5]),
		url.searchParams.get("f") ?? "",
	);
	if (!file) throw notFound("This row has no picture file");
	return fileResponse(req, file, {
		cache: "private, max-age=31536000, immutable",
	});
}

export async function discoverRoute(
	method: string,
	parts: readonly string[],
	url: URL,
	body: () => Promise<Record<string, unknown>>,
	service: ReferenceDiscoveryService,
	projects: ProjectRegistry,
	/** The same actor rule as `POST /api/projects/:id/apply`: the local socket is the AI unless the body says so. */
	actorOf: (body: Record<string, unknown>) => Actor,
	from: DiscoverOrigin,
): Promise<Record<string, unknown> | undefined> {
	if (parts[0] !== "api" || parts[1] !== "discover") return undefined;
	/** Is this the method, a path of so many parts, and (when given) its last part? */
	const is = (verb: "GET" | "POST", length: number, last?: string) =>
		method === verb &&
		parts.length === length &&
		(last === undefined || parts[length - 1] === last);
	const views = (rows: readonly DiscoveryCandidate[]) =>
		candidateViews(rows, service, projects, from);
	const view = (row: DiscoveryCandidate) => views([row])[0];
	if (is("GET", 3)) {
		if (parts[2] === "providers")
			return {
				providers: service.providers(),
				store_error: service.storeError,
				thumbnails: service.thumbnailStatus(),
			};
		if (parts[2] === "searches") return { searches: service.searches() };
		if (parts[2] === "results")
			return {
				candidates: views(
					service.results(url.searchParams.get("search_id") ?? undefined),
				),
			};
		// the remote address only looks: reading the saved list there starts no refresh of API data (an outbound call)
		if (parts[2] === "saved")
			return { candidates: views(service.saved(!from.remote)) };
	}
	if (is("POST", 3)) {
		if (parts[2] === "search") return { search: service.start(await body()) };
		// card pictures for TikTok and Instagram candidates (#2229): this Mac only, since it makes the daemon call out
		if (parts[2] === "thumbnails") {
			if (from.remote) throw remoteForbidden("POST /api/discover/thumbnails");
			const b = await body();
			return {
				...(await service.requestThumbnails(
					idList(b.ids, "ids"),
					b.wait === true,
				)),
			};
		}
		if (parts[2] === "import") {
			const b = await body();
			if (b.tiktok_oembed !== undefined && b.candidates !== undefined)
				throw badParams("tiktok_oembed is available only for a single URL");
			if (from.remote && b.tiktok_oembed === true)
				throw apiError(
					403,
					"remote_forbidden",
					"TikTok metadata lookup is available on this Mac only",
				);
			// a `thumbnail` is a path on this computer that the daemon reads: only the CLI on the socket may name one
			const gives = (r: unknown) =>
				!!r &&
				typeof r === "object" &&
				(r as { thumbnail?: unknown }).thumbnail != null;
			if (
				!from.socket &&
				(gives(b) || (Array.isArray(b.candidates) && b.candidates.some(gives)))
			)
				throw apiError(
					403,
					"socket_only",
					`a thumbnail is a file on this computer that the daemon reads: give it with \`${programCliName()} discover import --thumbnail <file>\` (the Unix socket)`,
				);
			if (from.remote) deviceImport(b);
			return b.candidates !== undefined
				? { candidates: views(service.importMany(b.candidates)) }
				: { candidate: view(await service.importOne(b)) };
		}
		// 받은 자리 of the references a project already has: `{project_id}` (an open project) or `{project}` (a folder, read
		// without opening it). Records the candidates whose link is a reference's `source_url`; changes no project.
		if (parts[2] === "link") {
			const b = await body();
			const open =
				typeof b.project_id === "string"
					? projects.get(b.project_id)
					: undefined;
			if (!open && typeof b.project !== "string")
				throw badParams(
					"project_id (an open project) or project (a project folder) is required",
				);
			const dir = open ? open.dir : canonicalDir(clientPath(String(b.project)));
			const read = open
				? { ok: true as const, doc: open.doc }
				: readProjectDocument(projects, dir);
			if (!read.ok)
				throw apiError(
					read.reason === "missing" ? 404 : 422,
					read.reason === "missing" ? "project_not_found" : "document_invalid",
					`no readable document.json in ${dir}`,
				);
			return { project_dir: dir, ...service.linkProject(dir, read.doc) };
		}
	}
	// followed accounts (glossary 팔로우 계정, #1650)
	if (parts[2] === "accounts") {
		const follow = service.follow;
		if (parts.length === 3) {
			if (method === "GET") return { accounts: follow.list() };
			if (method === "POST") return { ...(await follow.follow(await body())) };
		}
		if (is("POST", 4, "refresh"))
			return { results: await follow.refreshFeeds() };
		const account = parts[3] ? decodeURIComponent(parts[3]) : "";
		if (account) {
			if (is("GET", 4)) return { account: follow.view(account) };
			if (is("GET", 5, "candidates"))
				return { candidates: views(follow.candidates(account)) };
			if (is("POST", 5, "refresh"))
				return { ...(await follow.refresh(account)) };
			if (is("POST", 5, "unfollow"))
				return { account: follow.unfollow(account) };
		}
	}
	// reference datasets (glossary 레퍼런스 데이터셋, #2215): this Mac only. The remote address's list has no row for them
	// (remote-access.ts), and the refusal here is the second lock. Installing and removing read and delete a folder of this
	// computer, so only the socket (the CLI) may.
	if (parts[2] === "datasets") {
		if (from.remote) throw remoteForbidden(`${method} /${parts.join("/")}`);
		const datasets = service.datasets;
		const socketOnly = (what: string) => {
			if (!from.socket)
				throw apiError(
					403,
					"socket_only",
					`${what} reads or deletes a folder on this computer: use \`${programCliName()} discover dataset ...\` (the Unix socket)`,
				);
		};
		if (is("GET", 3)) return { datasets: datasets.list() };
		if (is("POST", 3)) {
			socketOnly("installing a dataset");
			return { ...(await datasets.install(await body())) };
		}
		const dataset = decoded(parts[3]);
		if (dataset && parts[4] === "rows") {
			if (is("GET", 5))
				return { ...(await datasets.query(dataset, url.searchParams)) };
			const row = decoded(parts[5]);
			if (is("GET", 6) && row) return { ...(await datasets.row(dataset, row)) };
			// "후보로 저장": the row becomes a saved candidate through the same `import` and `save` the screen's link import uses
			if (is("POST", 7, "candidate") && row) {
				const imported = service.import(
					await datasets.candidateRecord(dataset, row),
				);
				return { candidate: view(service.save(imported.id, {})) };
			}
		}
		if (dataset && is("POST", 5, "pictures")) {
			const b = await body();
			return {
				...(await datasets.requestPictures(
					dataset,
					idList(b.rows, "rows"),
					b.wait === true,
				)),
			};
		}
		if (dataset && is("POST", 5, "remove")) {
			socketOnly("removing a dataset");
			datasets.remove(dataset);
			return { removed: dataset };
		}
	}
	const id = parts[3] ? decodeURIComponent(parts[3]) : "";
	if (parts[2] === "searches" && id) {
		if (is("GET", 4)) return { search: service.search(id) };
		if (is("POST", 5, "cancel")) return { search: service.cancel(id) };
	}
	if (parts[2] === "candidates" && id) {
		if (is("GET", 4)) return { candidate: view(service.candidate(id)) };
		for (const change of ["save", "unsave", "tag", "untag"] as const)
			if (is("POST", 5, change))
				return { candidate: view(service[change](id, await body())) };
		if (is("POST", 5, "attach")) {
			const b = await body();
			if (typeof b.project_id !== "string")
				throw badParams(
					"project_id is required; create or open a project first",
				);
			const c = service.candidate(id);
			const project = projects.get(b.project_id);
			// A deterministic note id makes retries safe and preserves all subsequent human edits.
			const noteId = `discovery_${c.platform}_${c.source_id}`;
			const actor = actorOf(b);
			if (!project.doc.notes?.some((n) => n.id === noteId)) {
				// the project keeps the note for good, so it holds no API data (YouTube API data lives at most 30 days)
				const api = new Set(c.api_data?.fields ?? []);
				// an observation from another source (not API data) is written with its own source and time
				const observed = (o: Pick<typeof c, "metrics" | "evidence">) => [
					`출처: ${o.evidence.source} / 확인: ${o.evidence.observed_at}`,
					`조회수: ${o.metrics.views ?? "미확인"} / 아웃라이어 배수: ${o.metrics.outlier ?? "미확인"}`,
					`근거 한계: ${o.evidence.limitations.join(" ")}`,
				];
				const { title, creator } = c.external?.details ?? {};
				const text = [
					`레퍼런스 후보: ${api.has("title") || !c.url ? c.url || c.title : c.title}`,
					c.url,
					...(api.has("metrics")
						? [`출처: ${c.evidence.source.split(":")[0]}`]
						: observed(c)),
					title && `외부 관측 제목: ${title}`,
					creator && `외부 관측 채널: ${creator}`,
					...(c.external ? observed(c.external) : []),
					c.interpretation && `에이전트 해석: ${c.interpretation}`,
					c.user_notes && `사용자 메모: ${c.user_notes}`,
				]
					.filter(Boolean)
					.join("\n");
				const applied = project.apply({
					actor,
					label: "레퍼런스 후보 연결",
					commands: [
						{ type: "note.add", params: { id: noteId, text, at_us: 0 } },
					],
				});
				if (!applied.ok)
					throw apiError(
						400,
						"batch_rejected",
						"Could not attach candidate note",
					);
			}
			return { project_id: project.id, note_id: noteId };
		}
	}
	return undefined;
}
