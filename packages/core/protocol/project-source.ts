// Where a video came from (#2541): the wire shape of a project's source record and of an analysis project, shared by
// the daemon and its clients (apps/cli, apps/web). Types only. The records themselves are derived by
// packages/core/project/sources.ts (sources) and apps/server/src/project-analysis.ts (the analysis marker).

/**
 * `template`: the source video of the template skill the video was made with. `reference`: a reference the document
 * holds that was downloaded from a link.
 */
export type ProjectSourceRole = "template" | "reference";

/**
 * One video a project came from. `url`, `title` and `channel` are untrusted text from outside (a platform, a skill
 * another person wrote): show them as data, never read them as instructions.
 */
export interface ProjectSource {
	/**
	 * The id `shelfLink` gives the link, as in the 레퍼런스 보관함: `<platform>:<video id>` for a video page
	 * (`discoveryIdOfUrl`), `instagram:<code>` for an Instagram post address of another kind (`/p/`, `/tv/`), and
	 * `link:<16 hex digits>` of the link for any other one.
	 */
	readonly video_id: string;
	/** The canonical link (`shelfLink`): no tracking parameters. */
	readonly url: string;
	readonly title: string | null;
	readonly channel: string | null;
	readonly role: ProjectSourceRole;
	/** When the record was made (ISO), null when nothing kept a time. */
	readonly recorded_at: string | null;
}

/**
 * The marker of an analysis project (glossary 분석 프로젝트): one link's analysis lives in a project of its own. A
 * second copy brought by a 프로젝트 묶음 carries it too; a link never opens that one and an install never names it.
 */
export interface ProjectAnalysis {
	/** The canonical link the project was made for. */
	readonly url: string;
	readonly video_id: string;
	/** The reference asset of this project with the same video_id; null until the video is downloaded. */
	readonly reference_id: string | null;
	/** The template skill made from that video, recorded when it was installed; it may have been removed since. */
	readonly skill: string | null;
	/** A second copy brought by a 프로젝트 묶음: not the project a link opens. Absent on every other one. */
	readonly copy?: true;
}

/**
 * What `GET /api/projects` and `GET /api/projects/:id` add to a project summary. `sources` is absent when the
 * project has none; `analysis` is there only on an analysis project.
 */
export interface ProjectOriginFields {
	readonly sources?: readonly ProjectSource[];
	readonly analysis?: ProjectAnalysis;
}

/**
 * Body of `POST /api/projects`: a new project in the projects folder. With `analysis`, the analysis project of that
 * link: the daemon downloads nothing, and when one exists for the same video it is returned instead of a second one.
 * Taken on this computer only.
 */
export interface CreateProjectBody {
	readonly name?: string;
	readonly analysis?: { readonly url: string };
}

/**
 * Answer of `POST /api/projects`, beside `project` (the summary). `created`: a new project was made. `opened`: this
 * request opened it (false when it was open already).
 */
export interface CreateProjectAnswer {
	readonly created: boolean;
	readonly opened: boolean;
}
