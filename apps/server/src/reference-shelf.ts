// 레퍼런스 보관함 (glossary, #2827): `GET /api/discover/shelf`, the daemon's half of core discovery/shelf.ts. It reads the
// saved candidates, the publish records, the metrics and the documents of the projects they name, and keeps nothing.
//  - Projects: the open ones, and the folders the publish records name (a video taken off the list was still made). An
//    분석 프로젝트 is not a made video. A folder that is gone or cannot be read is left out and the rest are answered.
//  - Writes: only what `GET /api/publishing/metrics` and `discover saved` do on a read (data past its 30 days goes, a
//    saved candidate's old API data is read again). A closed project is read from its `document.json` without opening it.
//  - This computer's window and the socket only: it tells the person's numbers and reads project folders. No path is in
//    the answer.
import { createHash } from "node:crypto";
import { statSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import {
	type ShelfEntry,
	type ShelfProject,
	shelfEntries,
} from "@fishcut/core/discovery/shelf";
import type { VideoDocument } from "@fishcut/core/document";
import { sourceLinks } from "@fishcut/core/project";
import type { Publisher } from "@fishcut/core/publishing";
import { candidateViews, referenceMedia } from "./discover-routes.ts";
import { DOCUMENT_FILE, type Project } from "./project.ts";
import type { ProjectAnalysisStore } from "./project-analysis.ts";
import type { ProjectRegistry } from "./projects.ts";
import type { PostPictures } from "./publishing/post-pictures.ts";
import {
	isPublishError,
	metricsModel,
	projectKey,
	publishFailure,
} from "./publishing/publishing.ts";
import type { ReferenceDiscoveryService } from "./reference-discovery.ts";
import { remoteForbidden } from "./remote-access.ts";
import { canonicalDir, readProjectDocument } from "./style-references.ts";

export interface ShelfSources {
	readonly discovery: ReferenceDiscoveryService;
	readonly projects: ProjectRegistry;
	readonly publisher: Publisher;
	readonly analysis: Pick<ProjectAnalysisStore, "snapshot">;
	readonly postPictures: Pick<PostPictures, "withPictures">;
}

/** The hash that names a link which is no video page (`shelfLink`). */
export const linkHash = (text: string): string =>
	createHash("sha256").update(text).digest("hex");

/** The folders the publish records name; a kept record is a disconnected channel's (#1769). Reads only. */
export function recordedFolders(publisher: Publisher): string[] {
	return folders([
		...publisher.store.records().map((r) => r.project),
		...publisher.store.preservedProjects(),
	]);
}

/** A restored record has no folder. */
const folders = (list: readonly unknown[]) =>
	list.filter((f): f is string => typeof f === "string" && f !== "");

/**
 * The documents whose references are in the shelf: the open projects and the recorded folders, those that can be read.
 * An 분석 프로젝트 is not a made video. Reads only (a closed project is not opened).
 */
export function shelfDocuments(
	{ projects, analysis }: Pick<ShelfSources, "projects" | "analysis">,
	recorded: readonly string[],
): {
	dir: string;
	/** The name its records give the folder. */
	folder: string;
	project: Project | undefined;
	doc: VideoDocument;
}[] {
	const open = new Map(projects.list().map((p) => [p.dir, p]));
	// by the folder as it is on disk, with the name its records give it (its key is made from that)
	const names = new Map([...open.keys()].map((dir) => [dir, dir]));
	for (const folder of recorded) {
		if (!isAbsolute(folder)) continue;
		const dir = canonicalDir(folder);
		if (!names.has(dir)) names.set(dir, folder);
	}
	const analysisOf = analysis.snapshot();
	return [...names].flatMap(([dir, folder]) => {
		try {
			const project = open.get(dir);
			let doc: VideoDocument;
			if (project) doc = project.doc;
			else {
				const read = readProjectDocument(projects, dir);
				if (!read.ok) return [];
				doc = read.doc;
			}
			return analysisOf(doc) ? [] : [{ dir, folder, project, doc }];
		} catch {
			// gone or unreadable between the look and the read: this one only
			return [];
		}
	});
}

/** The projects the shelf reads, with what it shows of each. */
function shelfProjects(
	sources: ShelfSources,
	recorded: readonly string[],
	keyOf: (folder: string) => string,
): ShelfProject[] {
	return shelfDocuments(sources, recorded).flatMap(
		({ dir, folder, project, doc }) => {
			try {
				// the folder is made with the project, so it is when the project was made
				const made = statSync(dir).birthtime;
				return [
					{
						key: keyOf(folder),
						id: project?.id,
						name: doc.name,
						made_at: made.getTime() > 0 ? made.toISOString() : null,
						changed_at:
							statSync(join(dir, DOCUMENT_FILE), { throwIfNoEntry: false })
								?.mtimeMs ?? 0,
						references: sourceLinks(doc).map(
							({ url, title, channel, asset_id }) => ({
								url,
								title,
								channel,
								...(project && asset_id
									? { preview: referenceMedia(project.id, asset_id) }
									: {}),
							}),
						),
					},
				];
			} catch {
				return [];
			}
		},
	);
}

function readShelf(
	sources: ShelfSources,
	from: { socket: boolean; remote: boolean },
): ShelfEntry[] {
	const { discovery, projects, publisher, postPictures } = sources;
	publisher.expireStoredData();
	const metrics = postPictures.withPictures(
		metricsModel(publisher, projects.list()),
	);
	const editions = publisher.store.state().editions ?? {};
	const keyOf = (folder: string) => projectKey(folder, editions);
	const complete = (r: { status: string }) => r.status === "complete";
	const published = new Set(
		folders([
			...publisher.store
				.records()
				.filter(complete)
				.map((r) => r.project),
			...publisher.store.preservedProjects(complete),
		]).map(keyOf),
	);
	return shelfEntries({
		saved: candidateViews(discovery.saved(), discovery, projects, from),
		projects: shelfProjects(sources, recordedFolders(publisher), keyOf),
		metrics,
		published,
		now: Date.now(),
		hash: linkHash,
	});
}

/** `GET /api/discover/shelf`; undefined for any other request. */
export function shelfRoute(
	method: string,
	parts: readonly string[],
	sources: ShelfSources,
	from: { socket: boolean; remote: boolean; thisComputer: boolean },
): { entries: ShelfEntry[] } | undefined {
	if (method !== "GET" || parts.join("/") !== "api/discover/shelf")
		return undefined;
	if (from.remote || !from.thisComputer)
		throw remoteForbidden("GET /api/discover/shelf");
	try {
		return { entries: readShelf(sources, from) };
	} catch (error) {
		if (isPublishError(error)) throw publishFailure(error, "storage");
		throw error;
	}
}
