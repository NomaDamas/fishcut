// Manim diagram job type (daemon side). The daemon checks a Manim folder in the project (`scene.py`), reads the cue
// times off the script words itself (the provider and its Python never see the document), and turns the drawn clip
// into one asset and one segment:
//   manim.render  one system entry places a placeholder asset + segment (at at_us, as long as duration_us or the
//                 rest of the video), the worker draws the scene through the VisualManim provider into
//                 <project>/media/manim/<run>/clip.mp4, and the clip goes in through history.writeBack (video,
//                 sha256 locator, provenance with the clock and the recipe). No other record step.
// The clock: `cues` names word times ({group: {key: word}}; a word is "l1.w2" for its start or
// {word_id, edge?, offset_us?}) the scene reads with self.cue(group, key); `scenes` names the words scene spans start
// on (self.tl.start(id)). Times are measured from the clip's first frame, so a word before at_us is refused.
// The worker side is manim-work.ts. Providers and models come from @fishcut/core/providers.
import { existsSync, realpathSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Command } from "@fishcut/core/commands";
import {
	createAsset,
	newId,
	type Provenance,
	type VideoDocument,
} from "@fishcut/core/document";
import type { Json } from "@fishcut/core/kernel";
import { Planner } from "@fishcut/core/planner";
import {
	CAPABILITIES,
	MANIM_SCENE_CLASS,
	MANIM_SCENE_FILE,
	type ManimClip,
	type ManimClock,
	type ProviderSet,
} from "@fishcut/core/providers";
import { badParams, notFound } from "./errors.ts";
import { jsonHash } from "./generated-asset.ts";
import {
	atUs,
	inside,
	only,
	outputInside,
	type P,
	pickModel,
	placeholderRefused,
	realInside,
	str,
	within,
} from "./job-params.ts";
import type { JobType, PreparedJob } from "./jobs.ts";

const NAME = /^[A-Za-z_][\w-]*$/;
const isObject = (v: Json | undefined): v is { [key: string]: Json } =>
	typeof v === "object" && v !== null && !Array.isArray(v);

/** A word anchor as the job takes it: "l1.w2" (its start) or {word_id, edge?, offset_us?}. */
interface WordRef {
	readonly word_id: string;
	readonly edge: "start" | "end";
	readonly offset_us: number;
}

function wordRef(v: Json, where: string): WordRef {
	if (typeof v === "string" && v !== "")
		return { word_id: v, edge: "start", offset_us: 0 };
	if (!isObject(v))
		throw badParams(
			`${where} must be a word id ("l1.w2") or {word_id, edge?, offset_us?}`,
		);
	for (const key of Object.keys(v))
		if (!["word_id", "edge", "offset_us"].includes(key))
			throw badParams(`${where} has unknown key "${key}"`);
	const edge = v.edge ?? "start";
	const offset = v.offset_us ?? 0;
	if (typeof v.word_id !== "string" || v.word_id === "")
		throw badParams(`${where}.word_id must be a word id`);
	if (edge !== "start" && edge !== "end")
		throw badParams(`${where}.edge must be start or end`);
	if (typeof offset !== "number" || !Number.isSafeInteger(offset))
		throw badParams(`${where}.offset_us must be an integer`);
	return { word_id: v.word_id, edge, offset_us: offset };
}

/** The time (µs on the video) of a word anchor; refused when the word is missing or has no time yet. */
function wordTime(doc: VideoDocument, ref: WordRef, where: string): number {
	const word = doc.script.lines
		.flatMap((l) => l.words)
		.find((w) => w.id === ref.word_id);
	if (!word) throw notFound(`${where}: no script word "${ref.word_id}"`);
	const t = ref.edge === "start" ? word.start_us : word.end_us;
	if (t === undefined)
		throw badParams(
			`${where}: word ${ref.word_id} has no time yet; set the word times first (speech.align, script.set_word_times or script.estimate)`,
		);
	return t + ref.offset_us;
}

/**
 * The clip's clock from the params and the script words: cue times and scene spans in µs from the clip's first frame
 * (`at` on the video), each inside [0, duration]. Without `scenes` the clip is one scene `main`.
 */
export function manimClock(
	doc: VideoDocument,
	params: P,
	at: number,
	duration: number,
	fps: number,
): ManimClock {
	const local = (t: number, where: string) => {
		const us = t - at;
		if (us < 0 || us > duration)
			throw badParams(
				`${where} falls at ${t} µs, outside the clip (${at} to ${at + duration} µs)`,
			);
		return us;
	};
	/** A word anchor's time on the clip. */
	const timeOf = (value: Json, where: string) =>
		local(wordTime(doc, wordRef(value, where), where), where);
	const cuesParam = params.cues ?? {};
	if (!isObject(cuesParam))
		throw badParams("params.cues must be {group: {key: word}}");
	const cues: { [group: string]: { [key: string]: number } } = {};
	for (const [group, keys] of Object.entries(cuesParam)) {
		if (!NAME.test(group))
			throw badParams(`cue group "${group}" is not a name`);
		if (!isObject(keys))
			throw badParams(`params.cues.${group} must be {key: word}`);
		cues[group] = {};
		for (const [key, value] of Object.entries(keys)) {
			if (!NAME.test(key))
				throw badParams(`cue "${group}.${key}" is not a name`);
			(cues[group] as { [key: string]: number })[key] = timeOf(
				value,
				`params.cues.${group}.${key}`,
			);
		}
	}
	const scenesParam = params.scenes;
	let scenes: ManimClock["scenes"] = [
		{ id: "main", start_us: 0, end_us: duration },
	];
	if (scenesParam !== undefined) {
		if (!isObject(scenesParam) || Object.keys(scenesParam).length === 0)
			throw badParams(
				"params.scenes must be {scene id: the word it starts on}",
			);
		const starts = Object.entries(scenesParam)
			.map(([id, value]) => {
				if (!NAME.test(id)) throw badParams(`scene "${id}" is not a name`);
				return { id, start_us: timeOf(value, `params.scenes.${id}`) };
			})
			.sort((a, b) => a.start_us - b.start_us);
		scenes = starts.map((s, i) => ({
			...s,
			end_us: starts[i + 1]?.start_us ?? duration,
		}));
	}
	if (!Number.isInteger(fps))
		throw badParams(
			`a Manim diagram needs whole frames per second; the canvas has ${fps}`,
		);
	return { fps, duration_us: duration, cues, scenes };
}

export function manimRenderJob(set: ProviderSet): JobType {
	return {
		type: "manim.render",
		description:
			"Draw a Manim diagram folder in the project (scene.py, class Main) into one video asset and segment on a clock read from the script words (params: dir, cues?, scenes?, duration_us?, model?, track_id?, at_us?)",
		prepare(project, params): PreparedJob {
			only(params, [
				"dir",
				"cues",
				"scenes",
				"duration_us",
				"model",
				"track_id",
				"at_us",
			]);
			const dirParam = str(params, "dir");
			if (!dirParam)
				throw badParams(
					`params.dir is required (a folder in the project with ${MANIM_SCENE_FILE})`,
				);
			const asked = inside(project, dirParam, "dir");
			if (!existsSync(asked) || !statSync(asked).isDirectory())
				throw notFound(`${dirParam} is not a folder in the project`);
			const dir = realInside(project, asked, `params.dir ${dirParam}`);
			const scene = join(dir, MANIM_SCENE_FILE);
			if (!existsSync(scene) || !statSync(scene).isFile())
				throw notFound(`${dirParam}/${MANIM_SCENE_FILE} does not exist`);
			realInside(project, scene, `${dirParam}/${MANIM_SCENE_FILE}`);
			const model = pickModel(
				set,
				CAPABILITIES.visualManim,
				str(params, "model"),
			);
			const doc = project.doc;
			const at = atUs(params);
			let duration = params.duration_us;
			if (duration === undefined) {
				duration = new Planner(doc).duration - at;
				if (duration <= 0)
					throw badParams(
						"the video has nothing after params.at_us; give params.duration_us",
					);
			}
			if (
				typeof duration !== "number" ||
				!Number.isSafeInteger(duration) ||
				duration <= 0
			)
				throw badParams("params.duration_us must be a positive integer");
			const fps = doc.canvas.fps.num / doc.canvas.fps.den;
			const clock = manimClock(doc, params, at, duration, fps);
			const rel = `media/manim/${newId("run")}`;
			const clipPath = `${rel}/clip.mp4`;
			// media/ or media/manim/ may already exist; a link there must not send the clip elsewhere
			outputInside(project, join(project.dir, clipPath));
			const commands: Command[] = [];
			let trackId = str(params, "track_id");
			if (trackId) {
				const track = doc.tracks.find((t) => t.id === trackId);
				if (track?.type !== "visual")
					throw notFound(`no visual track "${trackId}"`);
			} else {
				trackId = newId("trk");
				commands.push({
					type: "track.add",
					params: { id: trackId, type: "visual", name: "Manim" },
				});
			}
			const settings = {
				model: model.id,
				manim_dir: dirParam,
				scene: MANIM_SCENE_CLASS,
				clock: clock as unknown as Json,
				width: doc.canvas.width,
				height: doc.canvas.height,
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
						name: dirParam,
						provenance: provenance as unknown as Json,
						props: {
							for_kind: "video",
							label: `Manim ${dirParam}`,
							expected_duration_us: duration,
						},
					},
					at_us: at,
					duration_us: duration,
				},
			});
			const applied = project.apply({
				commands,
				actor: "system",
				label: "Manim 도식 시작",
			});
			if (!applied.ok)
				throw placeholderRefused("Manim placeholder", applied.errors);
			return {
				worker: {
					provider: model.served_by,
					model: model.id,
					dir,
					clock: clock as unknown as Json,
					w: doc.canvas.width,
					h: doc.canvas.height,
					out: join(project.dir, clipPath),
					project_dir: project.dir,
				},
				finish: (target, raw, job) => {
					const clip = raw as unknown as ManimClip;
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
						name: dirParam,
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
							},
							job_id: job.id,
						},
						props: {
							duration_us: clip.duration_us,
							width: clip.w,
							height: clip.h,
							has_alpha: false,
							has_audio: false,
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
						duration_us: clip.duration_us,
						frames: clip.frames,
						late: [...clip.late],
						write_back: written,
					};
				},
			};
		},
	};
}

export function manimJobTypes(set: ProviderSet): JobType[] {
	return [manimRenderJob(set)];
}
