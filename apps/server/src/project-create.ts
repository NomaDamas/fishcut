// `POST /api/projects` (#2541): a new project in the projects folder, or with `analysis` the 분석 프로젝트 of a link.
// The link is only checked and canonicalised here: nothing is downloaded. The caller has refused a remote client; an allowed
// tailnet device gives a name and never an `analysis` (device-requests.ts, #2717).
import { rmSync } from "node:fs";
import { videoPage } from "@fishcut/core/project";
import type { CreateProjectAnswer } from "@fishcut/core/protocol";
import { createWorkspaceProject } from "./agent-routes.ts";
import { apiError, safeDiagnostic } from "./errors.ts";
import type { Project } from "./project.ts";
import type { AnalysisMarker } from "./project-analysis.ts";
import type { RouteContext } from "./route-context.ts";

/** The `analysis` of a request body: undefined when absent, the canonical link and video id otherwise. */
function analysisLink(value: unknown) {
	if (value === undefined) return undefined;
	const url =
		typeof value === "object" && value !== null && !Array.isArray(value)
			? (value as { url?: unknown }).url
			: undefined;
	if (typeof url !== "string")
		throw apiError(400, "bad_params", '"analysis" must be {"url": "<link>"}');
	const page = videoPage(url.trim());
	if (!page)
		throw apiError(
			400,
			"analysis_link_unsupported",
			"an analysis project takes the link of a YouTube video or Shorts, an Instagram reel or a TikTok video; short share links are not supported",
		);
	return page;
}

/**
 * The project each named request made (#2717). A phone that lost the answer sends the same request again and gets that
 * project: a second one would stay in the lists with nothing in it. In memory alone, so a daemon that started again since
 * makes a new one.
 */
const MADE = new Map<string, string>();
const MADE_MAX = 100;

/**
 * Runs without an await, so two requests for one link, or of one name, cannot both make a project. `analysis.url` is checked
 * before any folder is made.
 */
export function createProject(
	ctx: RouteContext,
	{
		name,
		analysis,
		request,
	}: {
		name: string | undefined;
		analysis?: unknown;
		/** What the caller calls this request; undefined for one that is not sent twice. */
		request?: string | undefined;
	},
): CreateProjectAnswer & { project: Project } {
	const earlier = request === undefined ? undefined : MADE.get(request);
	const made = earlier && ctx.projects.list().find((p) => p.id === earlier);
	if (made) return { created: false, opened: false, project: made };
	const page = analysisLink(analysis);
	if (page) {
		const open = new Map(ctx.projects.list().map((p) => [p.id, p]));
		const entry = ctx.analysis.find(page.video_id, new Set(open.keys()));
		if (entry) {
			// `open` marks it opened; a project taken off the list comes back
			const known = open.get(entry.id);
			const { project, opened } = ctx.projects.open(known?.dir ?? entry.path);
			return { created: false, opened, project };
		}
	}
	const { project, opened } = createWorkspaceProject(ctx, name);
	if (request !== undefined) {
		MADE.set(request, project.id);
		for (const old of MADE.keys()) {
			if (MADE.size <= MADE_MAX) break;
			MADE.delete(old);
		}
	}
	if (page)
		try {
			ctx.analysis.set({
				id: project.id,
				path: project.dir,
				...page,
				skill: null,
			});
		} catch (error) {
			const dir = project.dir;
			ctx.projects.close(project.id);
			rmSync(dir, { recursive: true, force: true });
			throw apiError(
				500,
				"analysis_not_saved",
				`the analysis project could not be saved to project-analysis.json in the data folder: ${safeDiagnostic(error)}`,
			);
		}
	return { created: true, opened, project };
}

/**
 * A 프로젝트 묶음 brought its 분석 프로젝트 marker: the imported project takes it whatever this workspace already has,
 * since its chat must stay restricted. Beside an analysis project of the same video it is a second copy (hidden like
 * any, but a link never opens it and an install never writes to it). Throws when it cannot be saved.
 */
export function keepImportedMarker(
	ctx: RouteContext,
	project: Project,
	marker: AnalysisMarker,
): void {
	// a project this workspace already marks stays what it is
	const own = ctx.analysis.of(project.id);
	const others = new Set(
		ctx.projects
			.list()
			.map((p) => p.id)
			.filter((id) => id !== project.id),
	);
	const copy = own
		? own.copy === true
		: ctx.analysis.find(marker.video_id, others) !== undefined;
	try {
		ctx.analysis.set({
			id: project.id,
			path: project.dir,
			...marker,
			skill: marker.skill ?? own?.skill ?? null,
			...(copy ? { copy: true as const } : {}),
		});
	} catch (error) {
		throw apiError(
			500,
			"analysis_not_saved",
			`the imported analysis project could not be saved to project-analysis.json in the data folder: ${safeDiagnostic(error)}`,
		);
	}
}
