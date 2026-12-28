// 둘러보기 and 적어 둔 말 (glossary, #2837): the daemon's half of core discovery/browse.ts.
//  - `GET /api/discover/browse` puts together what is already held: the candidates of followed accounts and kept
//    searches, the installed datasets, and the links the person's videos hold as references. It writes nothing and asks
//    no service (not the re-read of old API data the saved list starts); API data past its 30 days is not answered.
//  - `GET /api/discover/browse/row?id=`: one row of that list with its whole text, under the same conditions.
//  - `GET /api/discover/words`, `POST /api/discover/words`, `.../words/remove`: the words the person keeps.
//  - This computer's window and the socket only: it tells what the person searched and reads project folders.
import { createHash } from "node:crypto";
import { DISCOVERY_IMPORT_PROVIDER } from "@fishcut/core/discovery";
import {
	BROWSE_ID,
	BrowseError,
	type BrowseInput,
	type BrowsePage,
	type BrowsePost,
	browsePage,
	browsePost,
	browseQuery,
} from "@fishcut/core/discovery/browse";
import { shelfLink } from "@fishcut/core/discovery/shelf";
import { sourceLinks } from "@fishcut/core/project";
import type { Publisher } from "@fishcut/core/publishing";
import { candidateViews } from "./discover-routes.ts";
import { apiError, badParams, notFound } from "./errors.ts";
import type { ProjectAnalysisStore } from "./project-analysis.ts";
import type { ProjectRegistry } from "./projects.ts";
import { isPublishError, publishFailure } from "./publishing/publishing.ts";
import type { ReferenceDiscoveryService } from "./reference-discovery.ts";
import { recordedFolders, shelfDocuments } from "./reference-shelf.ts";
import { remoteForbidden } from "./remote-access.ts";

export interface BrowseSources {
	readonly discovery: ReferenceDiscoveryService;
	readonly projects: ProjectRegistry;
	readonly publisher: Publisher;
	readonly analysis: Pick<ProjectAnalysisStore, "snapshot">;
}

const hash = (text: string) => createHash("sha256").update(text).digest("hex");

/** The candidates as they may be answered now, each with why it is gathered. */
function browseCandidates(
	{ discovery, projects }: BrowseSources,
	from: { socket: boolean; remote: boolean },
) {
	const { candidates, searches } = discovery.snapshot();
	// the candidates a kept search holds, with its words; an import's record holds its links under no word of anyone
	const held = new Map<string, string[]>();
	for (const search of searches)
		for (const id of search.candidate_ids) {
			const words = held.get(id) ?? [];
			if (search.provider !== DISCOVERY_IMPORT_PROVIDER)
				words.push(search.query);
			held.set(id, words);
		}
	return candidateViews(candidates, discovery, projects, from).map(
		(candidate) => {
			const follow =
				candidate.account !== undefined &&
				discovery.follow.has(candidate.account);
			return {
				candidate,
				gathered: follow || held.has(candidate.id),
				follow,
				queries: held.get(candidate.id) ?? [],
			};
		},
	);
}

/** The shelf's ids of the references the person's videos hold. */
function referenceIds(sources: BrowseSources): Set<string> {
	const ids = new Set<string>();
	for (const { doc } of shelfDocuments(
		sources,
		recordedFolders(sources.publisher),
	))
		for (const { url } of sourceLinks(doc)) {
			const link = shelfLink(url, hash);
			if (link) ids.add(link.id);
		}
	return ids;
}

/** Everything the list is made of, as it may be answered now. */
async function browseInput(
	sources: BrowseSources,
	from: { socket: boolean; remote: boolean },
	words: readonly string[],
): Promise<BrowseInput> {
	const datasets = await sources.discovery.datasets.browseSets();
	return {
		candidates: browseCandidates(sources, from),
		datasets,
		words,
		references: referenceIds(sources),
		hash,
		now: Date.now(),
	};
}

async function readBrowse(
	url: URL,
	sources: BrowseSources,
	from: { socket: boolean; remote: boolean },
): Promise<BrowsePage> {
	const words = sources.discovery.words();
	const query = browseQuery(url.searchParams, words);
	return browsePage(await browseInput(sources, from, words), query);
}

async function readPost(
	url: URL,
	sources: BrowseSources,
	from: { socket: boolean; remote: boolean },
): Promise<BrowsePost> {
	const id = url.searchParams.get("id");
	if (!id) throw badParams("id is required");
	const words = sources.discovery.words();
	const post = browsePost(await browseInput(sources, from, words), id);
	if (!post)
		throw notFound(
			"No post of 둘러보기 has this id: its search may have expired or its dataset was removed. discover browse lists the ids.",
		);
	return post;
}

/**
 * The id of the row of 둘러보기 that `id` names as the list holds it now (#2857), to tell a conversation about that post:
 * the list's own, never the request's text. Undefined when the list has none, or its id is not one a sentence may hold.
 */
export async function attachedId(
	sources: BrowseSources,
	id: string,
): Promise<string | undefined> {
	try {
		const post = browsePost(
			{
				candidates: browseCandidates(sources, { socket: false, remote: false }),
				datasets: await sources.discovery.datasets.browseSets(),
				// the screen's own words: the dataset rows keep which of them they hold
				words: sources.discovery.words(),
				// which posts videos were made from reads every project, and no id depends on it
				references: new Set(),
				hash,
				now: Date.now(),
			},
			id,
		);
		return post && BROWSE_ID.test(post.id) ? post.id : undefined;
	} catch (error) {
		if (isPublishError(error)) throw publishFailure(error, "storage");
		throw error;
	}
}

/** The routes of 둘러보기 and 적어 둔 말; undefined for any other request. */
export async function browseRoute(
	method: string,
	parts: readonly string[],
	url: URL,
	body: () => Promise<Record<string, unknown>>,
	sources: BrowseSources,
	from: { socket: boolean; remote: boolean; thisComputer: boolean },
): Promise<object | undefined> {
	const route = `${method} /${parts.join("/")}`;
	if (
		route !== "GET /api/discover/browse" &&
		route !== "GET /api/discover/browse/row" &&
		route !== "GET /api/discover/words" &&
		route !== "POST /api/discover/words" &&
		route !== "POST /api/discover/words/remove"
	)
		return undefined;
	if (from.remote || !from.thisComputer) throw remoteForbidden(route);
	const { discovery } = sources;
	try {
		if (route === "GET /api/discover/browse")
			return await readBrowse(url, sources, from);
		if (route === "GET /api/discover/browse/row")
			return await readPost(url, sources, from);
		if (method === "GET") return { words: discovery.words() };
		const { text } = await body();
		if (typeof text !== "string") throw badParams("text is required");
		return {
			words:
				parts.length === 3
					? discovery.addWord(text)
					: discovery.removeWord(text),
		};
	} catch (error) {
		if (error instanceof BrowseError)
			throw error.code === "words_full"
				? apiError(409, "words_full", error.message)
				: badParams(error.message);
		if (isPublishError(error)) throw publishFailure(error, "storage");
		throw error;
	}
}
