// A skill may supply data and one explicitly approved, self-contained browser renderer.
// A project can provide different scene data. It cannot select an executable or grant permission.
import { join } from "node:path";
import { isCutId, stage3dOutline } from "@fishcut/core/providers";
import { maxBytes, readSkillFile } from "@fishcut/core/skill-file";
import { apiError, badParams, notFound } from "../errors.ts";
import { findElectron } from "../export/electron.ts";
import type { P } from "../job-params.ts";
import { readApprovedRenderer } from "./approval.ts";
import limits from "./limits.json" with { type: "json" };

export const SKILL_RENDERER = "skill-renderer";
const badCut = (message: string) => apiError(400, "bad_cut", message);

/**
 * The skill that draws: the one the request (or the recorded cut) names, else the document's own frame. A scene is a
 * picture like any other, so it may go into a video of another frame. Which skills may run is not decided here:
 * `credentials` accepts only a renderer the installer approved.
 */
export function selectSkill(
	dataDir: string | undefined,
	local: boolean,
	named: string | undefined,
	frame: string | undefined,
) {
	if (!local || !dataDir)
		throw apiError(
			403,
			"local_only",
			"Skill rendering requires the local CLI or the local AI workspace.",
		);
	const name = named ?? frame;
	if (!name)
		throw badParams(
			"Name the installed skill in params.skill, or apply its frame first.",
		);
	return { dataDir, name };
}
type Selection = ReturnType<typeof selectSkill>;

function isBinding(value: unknown): value is { name: string; sha256: string } {
	return (
		!!value &&
		typeof value === "object" &&
		!Array.isArray(value) &&
		"name" in value &&
		typeof value.name === "string" &&
		"sha256" in value &&
		typeof value.sha256 === "string"
	);
}

/** The skill a finished cut was drawn by, as its provenance records it. */
export function recordedSkill(stage: P): string | undefined {
	const binding = stage.skill_renderer;
	return isBinding(binding) ? binding.name : undefined;
}

export function readScene(selection: Selection, scene: string) {
	if (!isCutId(scene))
		throw badParams(
			"params.scene must be a scene name, without a path or extension.",
		);
	const path = `assets/scenes/${scene}.json`;
	let input: string;
	try {
		input = readSkillFile(selection.dataDir, selection.name, path);
	} catch {
		throw notFound(
			`Cannot read ${path} from skill "${selection.name}". params.skill names the skill that has the scene.`,
		);
	}
	try {
		return { path, stage: JSON.parse(input) as P };
	} catch {
		throw badCut(`${path} is not JSON.`);
	}
}

function checkLimits(stage: P) {
	const { w, h, fps, cuts } = stage3dOutline(stage);
	if (
		w % 2 ||
		h % 2 ||
		w > limits.maxSide ||
		h > limits.maxSide ||
		w * h > limits.maxPixels ||
		fps > limits.maxFps ||
		cuts.length > limits.maxCuts ||
		cuts.reduce((n, c) => n + c.frames, 0) > limits.maxFrames
	)
		throw badCut(
			"Skill scene needs even dimensions within the renderer size, frame rate and cut limits.",
		);
	if ("modules" in stage || Buffer.byteLength(JSON.stringify(stage)) > maxBytes)
		throw badCut("Skill scenes must be bounded JSON data without modules.");
}

function credentials(selection: Selection) {
	try {
		return readApprovedRenderer(selection.dataDir, selection.name);
	} catch (error) {
		throw apiError(403, "skill_renderer_denied", (error as Error).message);
	}
}

// The provenance and cache key carry the binding, never the program. An existing clip
// must remain bound to the original renderer even if the project was moved or re-opened.
export function bindScene(
	selection: Selection,
	stage: P,
	regenerate = false,
): P {
	const { skill_renderer: recorded, ...data } = stage;
	checkLimits(data);
	const { sha256 } = credentials(selection);
	if (regenerate) {
		if (
			!isBinding(recorded) ||
			recorded.name !== selection.name ||
			recorded.sha256 !== sha256
		)
			throw apiError(
				409,
				"skill_renderer_changed",
				"The original skill or approved renderer no longer matches this cut. Render the scene again.",
			);
	} else if (recorded !== undefined)
		throw badCut("skill_renderer is reserved for Fishcut.");
	return { ...data, skill_renderer: { name: selection.name, sha256 } };
}

// Resolve the captured bytes again in the worker *before* consulting the cache.
export function captureRuntime(dataDir: string, stage: P) {
	const { skill_renderer: binding, ...data } = stage;
	if (!isBinding(binding)) throw new Error("Missing skill renderer binding");
	checkLimits(data);
	const { source, sha256 } = readApprovedRenderer(dataDir, binding.name);
	if (sha256 !== binding.sha256)
		throw new Error("Skill renderer changed after job preparation");
	if (
		Buffer.byteLength(JSON.stringify({ source, scene: data })) + 128 >
		limits.maxJobBytes
	)
		throw new Error("Skill rendering job is too large");
	return {
		source,
		electron: findElectron(),
		entry: join(import.meta.dir, "main.cjs"),
	};
}
