// Plainly fake draft folders for the tests of `draft-check.ts` and `capcut check` (#2444): the five places that name the
// timeline hold one id, and the media lists hold the paths a test gives. Every id and path is made up.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export const CHECK_TIMELINE = "11111111-2222-3333-4444-555555555555";
export const CHECK_OTHER_TIMELINE = "AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE";

export interface CheckDraftSpec {
	/** The folder name under `root`. */
	readonly name?: string;
	/** The timeline id all five places hold. */
	readonly timeline?: string;
	/** `path` of the `videos`, `audios` and `stickers` items. */
	readonly videos?: readonly string[];
	readonly audios?: readonly string[];
	readonly stickers?: readonly string[];
}

export function writeJson(path: string, value: unknown): void {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, JSON.stringify(value), "utf8");
}

/** Changes one key of an existing JSON object file. */
export function changeJson(path: string, key: string, value: unknown): void {
	const data = JSON.parse(readFileSync(path, "utf8")) as Record<
		string,
		unknown
	>;
	data[key] = value;
	writeFileSync(path, JSON.stringify(data), "utf8");
}

/** Writes a draft folder whose timeline ids agree, and returns its path. */
export function writeCheckDraft(
	root: string,
	spec: CheckDraftSpec = {},
): string {
	const draft = join(root, spec.name ?? "draft");
	const timeline = spec.timeline ?? CHECK_TIMELINE;
	const items = (paths: readonly string[] = []) =>
		paths.map((path) => ({ path }));
	const info = {
		id: timeline,
		materials: {
			videos: items(spec.videos),
			audios: items(spec.audios),
			stickers: items(spec.stickers),
			// a list that holds no supplied file: its path is CapCut's own cache, which the check leaves alone
			effects: [{ path: "/not/media/effect-cache" }],
		},
	};
	writeJson(join(draft, "draft_info.json"), info);
	writeJson(join(draft, "Timelines", timeline, "draft_info.json"), info);
	writeJson(join(draft, "Timelines", "project.json"), {
		main_timeline_id: timeline,
		timelines: [{ id: timeline }],
	});
	writeJson(join(draft, "timeline_layout.json"), {
		dockItems: [{ dockIndex: 0, timelineIds: [timeline] }],
	});
	return draft;
}
