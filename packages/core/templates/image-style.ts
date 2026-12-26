// Composes a generated image's prompt from an image style (glossary 그림체 프리셋) and a scene. One function, used by
// the `image.generate` job (apps/server/src/image-jobs.ts) and the CLI `templates image-styles` (so an agent that calls
// `codex exec` itself sends the same text). No style chosen ("자동") means the scene is sent as it is.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { findImageStyle, IMAGE_STYLES } from "./catalog.ts";

/** The longest image prompt, in characters: the `image.generate` job and the desktop Codex image path share it. */
export const IMAGE_PROMPT_MAX = 4000;

/** Text rule every composed prompt ends with: subtitles cover the bottom of the frame and lettering is drawn by the editor. */
export const IMAGE_STYLE_TEXT_RULE =
	"No text, letters, numbers, logos or watermarks unless the scene names an attached logo. Keep the bottom 25 percent calm and empty (the subtitle zone).";

export class ImageStyleError extends Error {
	constructor(
		readonly code: "unknown_image_style" | "prompt_too_long",
		message: string,
	) {
		super(message);
	}
}

/**
 * `Style: <fragment> [Palette: <colors>.] / Scene: <scene> / Avoid: <style's avoid> <text rule>`, one part per line.
 * Throws ImageStyleError for an id that is not a file in `image-styles/` (the message lists the ids) and when the
 * composed prompt is longer than IMAGE_PROMPT_MAX.
 */
export function imageStylePrompt(styleId: string, scene: string): string {
	const style = findImageStyle(styleId);
	if (!style)
		throw new ImageStyleError(
			"unknown_image_style",
			`unknown image style "${styleId}" (known: ${IMAGE_STYLES.map((s) => s.id).join(", ")})`,
		);
	const lines = [
		`Style: ${style.prompt}${style.palette ? ` Palette: ${style.palette}.` : ""}`,
		`Scene: ${scene.trim()}`,
		`Avoid: ${style.avoid ? `${style.avoid} ` : ""}${IMAGE_STYLE_TEXT_RULE}`,
	];
	const prompt = lines.join("\n");
	if (prompt.length > IMAGE_PROMPT_MAX)
		throw new ImageStyleError(
			"prompt_too_long",
			`the prompt with image style "${style.id}" is ${prompt.length} characters; the limit is ${IMAGE_PROMPT_MAX} (the style adds ${prompt.length - scene.trim().length})`,
		);
	return prompt;
}

/** The preview picture file of a preset, or undefined when the id is unknown or the preset has none. */
export function imageStylePreviewFile(styleId: string): string | undefined {
	const preview = findImageStyle(styleId)?.preview;
	if (!preview) return undefined;
	const file = join(import.meta.dir, "image-styles", preview);
	return existsSync(file) ? file : undefined;
}
