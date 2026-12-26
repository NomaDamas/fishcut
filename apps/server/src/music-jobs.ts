// Music recognition job type (daemon side). Identify the music in a file of the project folder:
//   music.recognize  checks the path and windows now, the worker listens through the MusicRecognition provider,
//                    and the matches are the job's result. It is not an edit: the document and the history
//                    stay as they are (like export.render), so nothing lands in undo.
// The worker side is music-work.ts. Providers and models come from @fishcut/core/providers.
import { existsSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { isPortablePath, type Json } from "@fishcut/core/kernel";
import {
	CAPABILITIES,
	checkMusicSegments,
	modelWindowUs,
	type ProviderSet,
} from "@fishcut/core/providers";
import { badParams, notFound } from "./errors.ts";
import { only, pickModel, str } from "./job-params.ts";
import type { JobType, PreparedJob } from "./jobs.ts";

/** Absolute path of a project file, kept inside the project folder (also through symbolic links). */
function projectFile(dir: string, path: Json | undefined): string {
	if (typeof path !== "string" || !isPortablePath(path))
		throw badParams(
			"params.path must be a portable path relative to the project folder",
		);
	const file = resolve(dir, path);
	const outside = (p: string, base: string) => {
		const rel = relative(base, p);
		return rel.startsWith(`..${sep}`) || rel === ".." || isAbsolute(rel);
	};
	if (outside(file, dir))
		throw badParams("params.path leaves the project folder");
	if (!existsSync(file) || !statSync(file).isFile())
		throw notFound(`${path} does not exist in the project`);
	if (outside(realpathSync(file), realpathSync(dir)))
		throw badParams("params.path leaves the project folder");
	return file;
}

export function musicRecognizeJob(set: ProviderSet): JobType {
	return {
		type: "music.recognize",
		description:
			"Identify the music in a file of the project folder; returns matches and does not edit the document (params: path, segments?, model?)",
		prepare(project, params): PreparedJob {
			only(params, ["path", "segments", "model"]);
			const path = params.path as string;
			const model = pickModel(
				set,
				CAPABILITIES.musicRecognition,
				str(params, "model"),
			);
			const file = projectFile(project.dir, params.path);
			let segments: Json = null;
			if (params.segments !== undefined) {
				try {
					segments = checkMusicSegments(
						params.segments,
						modelWindowUs(model),
					) as unknown as Json;
				} catch (error) {
					throw badParams(`params.${(error as Error).message}`);
				}
			}
			return {
				worker: {
					provider: model.served_by,
					model: model.id,
					file,
					segments,
				},
				requiresOpenProject: false,
				finish(_project, raw) {
					const result = raw as { matches: Json };
					return {
						path,
						provider: model.served_by,
						model: model.id,
						matches: result.matches,
					};
				},
			};
		},
	};
}

export function musicJobTypes(set: ProviderSet): JobType[] {
	return [musicRecognizeJob(set)];
}
