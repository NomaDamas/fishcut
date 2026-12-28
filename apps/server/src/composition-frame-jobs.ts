// Jobs of the HyperFrames frames (canvas, product-stage; packages/core/templates/README.md):
//   composition.start     copies the frame's starter composition into the project (`hf/` by default) with the
//                         Pretendard fonts (packages/core/library/fonts) and the GSAP file of the pinned HyperFrames. No document
//                         change; `composition.render` then renders the folder onto the frame's screen track.
//   composition.rerender  renders the composition of an existing segment again after a person or the AI edited its
//                         HTML, into the same segment (like visual3d.regenerate_cut): a placeholder takes the
//                         segment's asset (asset.replace keeps the person's trims, position and volume) and the new
//                         clip fills it through writeBack.
// The worker sides are composition-frame-work.ts and composition-work.ts (the render itself).
import { existsSync, statSync } from "node:fs";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";
import {
	createAsset,
	findAsset,
	findSegment,
	newId,
	type Provenance,
} from "@fishcut/core/document";
import { isPortablePath, type Json } from "@fishcut/core/kernel";
import {
	CAPABILITIES,
	type CompositionClip,
	HYPERFRAMES_RUNTIME,
	hyperframesMissing,
	type ProviderSet,
	pinnedGsap,
} from "@fishcut/core/providers";
import {
	type Frame,
	findCompositionFrame,
	frameOfDocument,
} from "@fishcut/core/templates";
import {
	STARTER_FONTS,
	starterDir,
} from "@fishcut/core/templates/composition-start";
import { compositionPage } from "./composition-jobs.ts";
import { apiError, badParams, notFound } from "./errors.ts";
import { LIBRARY_FONTS } from "./export/fonts.ts";
import { jsonHash } from "./generated-asset.ts";
import {
	inside,
	only,
	outputInside,
	pickModel,
	placeholderRefused,
	realInside,
	str,
} from "./job-params.ts";
import type { JobType, PreparedJob } from "./jobs.ts";
import type { Project } from "./project.ts";

/** The asked frame, else the document's own; it must have a composition. */
function compositionFrame(project: Project, id: string | undefined): Frame {
	const frame = id ? findCompositionFrame(id) : frameOfDocument(project.doc);
	if (!frame)
		throw apiError(
			id ? 404 : 400,
			id ? "not_found" : "bad_params",
			id
				? `frame "${id}" does not exist`
				: project.doc.frame !== undefined
					? `params.frame is required (the document's frame "${project.doc.frame}" no longer exists)`
					: "params.frame is required (the document was not made from a frame)",
		);
	if (!frame.composition)
		throw apiError(
			400,
			"no_composition",
			`frame "${frame.id}" has no composition starter`,
		);
	return frame;
}

export const compositionStartJob: JobType = {
	type: "composition.start",
	description:
		"Copy a HyperFrames frame's starter composition into the project with its fonts and GSAP (params: frame? (default: the document's frame), dir? (default: the frame's, hf), title? (default: the project name)); no document change, render it with composition.render",
	prepare(project, params): PreparedJob {
		only(params, ["frame", "dir", "title"]);
		const frame = compositionFrame(project, str(params, "frame"));
		const composition = frame.composition as NonNullable<Frame["composition"]>;
		const dirParam = str(params, "dir") ?? composition.dir;
		const dest = inside(project, dirParam, "dir");
		if (existsSync(dest))
			throw apiError(
				409,
				"exists",
				`${dirParam} already exists in the project; render it with composition.render or pick another dir`,
			);
		outputInside(project, dest);
		const starter = starterDir(frame);
		if (!existsSync(starter))
			throw apiError(
				500,
				"starter_missing",
				`the starter of frame "${frame.id}" is missing (${starter})`,
			);
		const fonts = STARTER_FONTS.filter(
			(f) => !existsSync(join(LIBRARY_FONTS, f)),
		);
		if (fonts.length > 0)
			throw apiError(
				500,
				"fonts_missing",
				`${fonts.join(", ")} missing in ${LIBRARY_FONTS}`,
			);
		const missing = hyperframesMissing();
		const gsap = pinnedGsap(HYPERFRAMES_RUNTIME);
		if (missing || !gsap)
			throw apiError(503, "hyperframes_missing", missing ?? "no GSAP");
		const title = str(params, "title") ?? project.doc.name;
		return {
			worker: {
				frame: frame.id,
				dest,
				title,
				id: basename(project.dir),
				fonts_dir: LIBRARY_FONTS,
				gsap,
				project_dir: project.dir,
			},
			requiresOpenProject: false,
			finish: (_target, raw) => {
				const r = raw as { files?: Json };
				return {
					frame: frame.id,
					dir: dirParam,
					entry: composition.entry,
					files: r.files ?? [],
				};
			},
		};
	},
};

export function compositionRerenderJob(set: ProviderSet): JobType {
	return {
		type: "composition.rerender",
		description:
			"Render the composition of a segment again (after its HTML was edited) into the same segment, keeping the person's trims, position and volume (params: segment_id, model?)",
		prepare(project, params): PreparedJob {
			only(params, ["segment_id", "model"]);
			const segmentId = str(params, "segment_id");
			if (!segmentId) throw badParams("params.segment_id is required");
			const segment = findSegment(project.doc, segmentId)?.segment;
			if (!segment) throw notFound(`segment "${segmentId}" does not exist`);
			const asset = findAsset(project.doc, segment.asset_id);
			if (asset?.kind === "placeholder")
				throw apiError(
					409,
					"busy",
					`segment "${segmentId}" is still rendering`,
					{ retryable: true },
				);
			const made = asset?.provenance?.params;
			const dirParam = made?.composition_dir;
			const entry = made?.entry;
			if (typeof dirParam !== "string" || typeof entry !== "string")
				throw apiError(
					422,
					"not_a_composition",
					`segment "${segmentId}" was not made by a composition render`,
				);
			const alpha = made?.alpha === true;
			const asked = inside(project, dirParam, "dir");
			if (!existsSync(asked) || !statSync(asked).isDirectory())
				throw notFound(`the composition folder ${dirParam} is gone`);
			const dir = realInside(project, asked, `composition folder ${dirParam}`);
			const entryFile = resolve(dir, entry);
			const entryRel = relative(dir, entryFile);
			if (
				!isPortablePath(entry) ||
				entryRel.startsWith(`..${sep}`) ||
				isAbsolute(entryRel) ||
				!existsSync(entryFile)
			)
				throw notFound(`${dirParam}/${entry} is gone`);
			realInside(project, entryFile, `entry ${entry}`);
			const outline = compositionPage(entryFile, `${dirParam}/${entry}`);
			const asked_model =
				str(params, "model") ??
				(typeof made?.model === "string" ? made.model : undefined);
			const model = pickModel(set, CAPABILITIES.visualComposition, asked_model);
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
			const rel = `media/composition/${newId("run")}`;
			const clipPath = `${rel}/clip.${alpha ? "webm" : "mp4"}`;
			outputInside(project, join(project.dir, clipPath));
			const placeholderId = newId("asset");
			const applied = project.apply({
				commands: [
					// rendering in place: the segment keeps its trims, so the placeholder claims no length
					{
						type: "asset.add",
						params: {
							id: placeholderId,
							kind: "placeholder",
							name: outline.id,
							provenance: provenance as unknown as Json,
							props: { for_kind: "video", label: outline.id },
						},
					},
					{
						type: "asset.replace",
						params: { segment_id: segmentId, asset_id: placeholderId },
					},
				],
				actor: "system",
				label: "컴포지션 다시 만들기",
			});
			if (!applied.ok)
				throw placeholderRefused("render placeholder", applied.errors);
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
					// a link swapped in during the render must not make the asset point outside the project
					realInside(target, file, `the clip ${clipPath}`);
					const next = createAsset(target.runner.kinds, {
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
					const written = target.writeBack(placeholderId, next, {
						duration_us: clip.duration_us,
						source: { in_us: 0, out_us: clip.duration_us },
					});
					return {
						segment_id: segmentId,
						asset_id: next.id,
						path: clipPath,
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

export function compositionFrameJobTypes(set: ProviderSet): JobType[] {
	return [compositionStartJob, compositionRerenderJob(set)];
}
