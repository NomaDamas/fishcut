// HyperFrames composition job type (daemon side). The daemon checks a composition folder in the project (its entry
// HTML and root `data-composition-id` element), never hands the document to a provider, and turns the rendered
// clip into one asset and one segment:
//   composition.render  one system entry places a placeholder asset + segment as long as the root composition's
//                       data-duration, the worker renders it through the VisualComposition provider into
//                       <project>/media/composition/<run>/clip.mp4 (or .webm with alpha), and the clip goes in
//                       through history.writeBack (video, sha256 locator, provenance with the recipe and GPU mode)
// The worker side is composition-work.ts. Providers and models come from @fishcut/core/providers.
import {
	existsSync,
	lstatSync,
	readFileSync,
	realpathSync,
	statSync,
} from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import type { Command } from "@fishcut/core/commands";
import { createAsset, newId, type Provenance } from "@fishcut/core/document";
import { isPortablePath, type Json } from "@fishcut/core/kernel";
import { PROGRAM_ROOT } from "@fishcut/core/program-root";
import {
	CAPABILITIES,
	type CompositionClip,
	compositionOutline,
	type ProviderSet,
} from "@fishcut/core/providers";
import { findCompositionFrame, frameOfDocument } from "@fishcut/core/templates";
import { BUILD_MARKER } from "./composition-work.ts";
import { apiError, badParams, notFound } from "./errors.ts";
import { jsonHash } from "./generated-asset.ts";
import {
	atUs,
	inside,
	only,
	outputInside,
	pickModel,
	placeholderRefused,
	realInside,
	str,
	within,
} from "./job-params.ts";
import type { JobType, PreparedJob } from "./jobs.ts";

/**
 * The outline of the page a composition render draws. The entry is an `.html` file: a rerender takes it from the clip's
 * provenance, which a received project bundle brings, and the renderer draws whatever file it is given. A bundle
 * cannot bring an `.html` file (checkBundlePaths), so it cannot have a media file drawn as a page (#2651).
 */
export function compositionPage(
	entryFile: string,
	label: string,
): ReturnType<typeof compositionOutline> {
	if (!entryFile.toLowerCase().endsWith(".html"))
		throw badParams(`${label}: a composition entry is an .html file`);
	try {
		return compositionOutline(readFileSync(entryFile, "utf8"));
	} catch (error) {
		throw badParams(`${label}: ${(error as Error).message}`);
	}
}

export function compositionRenderJob(set: ProviderSet): JobType {
	return {
		type: "composition.render",
		description:
			"Render a HyperFrames composition folder in the project into one video asset and segment (params: dir, entry? (an .html file), alpha?, model?, track_id?, at_us?)",
		prepare(project, params): PreparedJob {
			only(params, ["dir", "entry", "alpha", "model", "track_id", "at_us"]);
			const dirParam = str(params, "dir");
			if (!dirParam)
				throw badParams(
					"params.dir is required (a composition folder in the project)",
				);
			const asked = inside(project, dirParam, "dir");
			if (!existsSync(asked) || !statSync(asked).isDirectory())
				throw notFound(`${dirParam} is not a folder in the project`);
			const dir = realInside(project, asked, `params.dir ${dirParam}`);
			const entry = str(params, "entry") ?? "index.html";
			if (!isPortablePath(entry) || entry.startsWith("-"))
				throw badParams(
					"params.entry must be a portable path inside params.dir",
				);
			const entryFile = resolve(dir, entry);
			const entryRel = relative(dir, entryFile);
			if (entryRel.startsWith(`..${sep}`) || isAbsolute(entryRel))
				throw badParams("params.entry leaves params.dir");
			if (!existsSync(entryFile) || !statSync(entryFile).isFile())
				throw notFound(`${dirParam}/${entry} does not exist`);
			realInside(project, entryFile, `params.entry ${entry}`);
			const outline = compositionPage(entryFile, `${dirParam}/${entry}`);
			const alpha = params.alpha ?? false;
			if (typeof alpha !== "boolean")
				throw badParams("params.alpha must be true or false");
			const model = pickModel(
				set,
				CAPABILITIES.visualComposition,
				str(params, "model"),
			);
			const at = atUs(params);
			const rel = `media/composition/${newId("run")}`;
			const clipPath = `${rel}/clip.${alpha ? "webm" : "mp4"}`;
			// media/ or media/composition/ may already exist; a link there must not send the clip elsewhere
			outputInside(project, join(project.dir, clipPath));
			const commands: Command[] = [];
			let trackId = str(params, "track_id");
			if (trackId) {
				const track = project.doc.tracks.find((t) => t.id === trackId);
				if (track?.type !== "visual")
					throw notFound(`no visual track "${trackId}"`);
			} else {
				trackId = newId("trk");
				commands.push({
					type: "track.add",
					params: { id: trackId, type: "visual", name: "HyperFrames" },
				});
			}
			const settings = {
				model: model.id,
				composition_dir: dirParam,
				entry,
				alpha,
				composition_id: outline.id,
			};
			const provenance: Provenance = {
				provider: model.served_by,
				recipe_hash: jsonHash({
					provider: model.served_by,
					...settings,
					params: model.params,
				}),
				params: settings,
			};
			const placeholderId = newId("asset");
			const segmentId = newId("seg");
			commands.push({
				type: "segment.add",
				params: {
					track_id: trackId,
					id: segmentId,
					asset: {
						id: placeholderId,
						kind: "placeholder",
						name: outline.id,
						provenance: provenance as unknown as Json,
						props: {
							for_kind: "video",
							label: outline.id,
							expected_duration_us: outline.duration_us,
						},
					},
					at_us: at,
					duration_us: outline.duration_us,
				},
			});
			const applied = project.apply({
				commands,
				actor: "system",
				label: "컴포지션 렌더 시작",
			});
			if (!applied.ok)
				throw placeholderRefused("composition placeholder", applied.errors);
			return {
				worker: {
					provider: model.served_by,
					model: model.id,
					dir,
					entry,
					alpha,
					out: join(project.dir, clipPath),
					project_dir: project.dir,
				},
				finish: (target, raw, job) => {
					const clip = raw as unknown as CompositionClip;
					const file = resolve(target.dir, clipPath);
					if (
						typeof clip.file !== "string" ||
						resolve(clip.file) !== file ||
						!existsSync(file)
					)
						throw new Error(
							`the clip was written to ${clip.file}, not ${clipPath}`,
						);
					if (!within(realpathSync(file), realpathSync(target.dir)))
						throw new Error(
							`the clip ${clipPath} resolves outside the project folder`,
						);
					const asset = createAsset(target.runner.kinds, {
						kind: "video",
						name: outline.id,
						source: {
							root: "project",
							path: clipPath,
							sha256: clip.sha256,
							bytes: clip.bytes,
						},
						provenance: {
							...provenance,
							params: {
								...provenance.params,
								render_recipe: clip.recipe,
								browser_gpu: clip.browser_gpu,
							},
							job_id: job.id,
						},
						props: {
							duration_us: clip.duration_us,
							width: clip.w,
							height: clip.h,
							has_alpha: clip.alpha,
							has_audio: clip.has_audio,
						},
					});
					const written = target.writeBack(placeholderId, asset, {
						duration_us: clip.duration_us,
						source: { in_us: 0, out_us: clip.duration_us },
					});
					return {
						track_id: trackId,
						segment_id: segmentId,
						asset_id: asset.id,
						path: clipPath,
						alpha: clip.alpha,
						duration_us: clip.duration_us,
						frames: clip.frames,
						browser_gpu: clip.browser_gpu,
						write_back: written,
					};
				},
			};
		},
	};
}

/**
 * composition.build: makes a composition frame's composition folder in the project (list-card: `hf/`) from the
 * project's input files and the measured word times, so `composition.render` can turn it into the clip. The document
 * does not change (the folder is a project file, like the media folder), so there is no history entry. The work is in
 * the frame's tool (a Python shim over the existing scripts, `composition.tool`); the daemon only checks the request and
 * hands the worker plain data: the repository paths and each script line's word times in seconds.
 */
export function compositionBuildJob(): JobType {
	return {
		type: "composition.build",
		description:
			"Build a composition frame's composition folder from the project's input files and the measured word times (params: frame?, dir?)",
		prepare(project, params): PreparedJob {
			only(params, ["frame", "dir"]);
			const frameId = str(params, "frame");
			const frame = frameId
				? findCompositionFrame(frameId)
				: frameOfDocument(project.doc);
			if (!frame)
				throw apiError(
					frameId ? 404 : 400,
					frameId ? "not_found" : "bad_params",
					frameId
						? `frame "${frameId}" does not exist`
						: project.doc.frame !== undefined
							? `params.frame is required: the document's frame "${project.doc.frame}" no longer exists`
							: "params.frame is required: the document was not made from a frame",
				);
			const spec = frame.composition;
			if (!spec?.tool || !spec.inputs)
				throw apiError(
					400,
					"no_composition_tool",
					`frame "${frame.id}" has no composition tool to build with (composition.start starts the HyperFrames frames)`,
				);
			const dirParam = str(params, "dir") ?? spec.dir;
			const out = inside(project, dirParam, "dir");
			if (existsSync(out)) {
				if (!lstatSync(out).isDirectory())
					throw badParams(`${dirParam} is not a folder`);
				if (!existsSync(join(out, BUILD_MARKER)))
					throw badParams(
						`${dirParam} already exists and was not built by composition.build; choose another params.dir`,
					);
			}
			outputInside(project, out);
			for (const [what, rel] of Object.entries(spec.inputs)) {
				const file = inside(project, rel, `inputs.${what}`);
				if (!existsSync(file))
					throw notFound(
						`${rel} (the ${frame.id} ${what} input) does not exist in the project`,
					);
				realInside(project, file, `${rel} (the ${frame.id} ${what} input)`);
			}
			const lines = project.doc.script.lines;
			if (lines.length === 0)
				throw apiError(422, "no_script", "the script has no lines");
			const timed = lines.map((l) => {
				const words = l.words.map((w) => ({
					start: w.start_us,
					end: w.end_us,
				}));
				if (
					words.length === 0 ||
					words.some((w) => w.start === undefined || w.end === undefined)
				)
					throw apiError(
						422,
						"words_not_timed",
						`line ${l.id} has words without a measured time; narrate and align (or script.set_word_times) first`,
					);
				const first = words[0]?.start as number;
				const last = words[words.length - 1]?.end as number;
				return {
					id: l.id,
					start: first / 1e6,
					end: last / 1e6,
					words: words.map((w) => ({
						start: (w.start as number) / 1e6,
						end: (w.end as number) / 1e6,
					})),
				};
			});
			// the narration file (to size the sound effects the way the existing mix sizes them), when one is placed
			let narration: string | undefined;
			const narrationIds = new Set(
				frame.tracks.filter((t) => t.role === "narration").map((t) => t.id),
			);
			for (const track of project.doc.tracks) {
				if (!narrationIds.has(track.id) || narration) continue;
				for (const seg of track.segments) {
					const asset = project.doc.assets.find((a) => a.id === seg.asset_id);
					const src = asset?.source;
					if (
						asset?.kind === "audio" &&
						src?.root === "project" &&
						isPortablePath(src.path)
					) {
						const file = resolve(project.dir, src.path);
						if (existsSync(file)) {
							narration = realInside(project, file, `narration ${src.path}`);
							break;
						}
					}
				}
			}
			return {
				worker: {
					...(narration ? { narration } : {}),
					repo: PROGRAM_ROOT,
					starter: spec.starter,
					tool: spec.tool,
					project_dir: project.dir,
					out,
					title: project.doc.name,
					lines: timed as unknown as Json,
					frame: frame.id,
				},
				requiresOpenProject: false,
				finish: (_target, raw) => {
					const built = raw as { dir?: unknown; duration?: unknown };
					return {
						frame: frame.id,
						dir: dirParam,
						entry: spec.entry,
						duration: built.duration as number,
					} as unknown as Json;
				},
			};
		},
	};
}

export function compositionJobTypes(set: ProviderSet): JobType[] {
	return [compositionBuildJob(), compositionRenderJob(set)];
}
