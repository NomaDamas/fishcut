// What a seeded frame skill (bundled-skills.ts) contains besides the template data: the SKILL.md text and the
// reference files. Both are pure of the data folder, so they can be tested without a daemon. The steps, styles,
// text styles and start details come from the frame, its styles and frameSteps. Only the names of the commands the
// app chat cannot send are typed here (they follow the allowlists in pi-production-cli.ts and pi-tools.ts, and no
// test ties them to those lists). The reference files are the guides the Pi guide reader already serves
// (PRODUCTION_GUIDE_PATHS), so an installed app and a checkout ship the same files.
import { join } from "node:path";
import { PROGRAM_ROOT } from "@fishcut/core/program-root";
import { maxBytes } from "@fishcut/core/skill-file";
import {
	type Frame,
	frameSteps,
	type Style,
	startsComposition,
} from "@fishcut/core/templates";
import {
	PRODUCTION_GUIDE_PATHS,
	readProductionGuideBytes,
} from "./pi-production-guide.ts";

const GUIDES = "packages/core/templates/guides";

export interface ReferenceFile {
	/** Where the file goes inside the skill folder, e.g. `references/frame/layout.md`. */
	readonly relativePath: string;
	/** The registered guide it was read from. */
	readonly sourcePath: string;
	/** The file as `readSkillFile` will serve it. */
	readonly body: string;
}

// What the skill reader serves besides SKILL.md: these extensions, at most 256 KiB, UTF-8 without NUL.
const SERVED = /\.(?:md|txt|csv|json|ya?ml|tsv|toml)$/i;
const byName = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** The text of a registered guide, or undefined when the skill reader would not serve it or the file cannot be read. */
function readable(path: string, root: string): string | undefined {
	try {
		const bytes = readProductionGuideBytes(path, root);
		if (bytes.length > maxBytes) return undefined;
		// ignoreBOM keeps the file's bytes as they are
		const text = new TextDecoder("utf-8", {
			fatal: true,
			ignoreBOM: true,
		}).decode(bytes);
		return text.includes("\0") ? undefined : text;
	} catch {
		return undefined;
	}
}

function collect(root: string, source: string, target: string) {
	const prefix = `${GUIDES}/${source}/`;
	const files: ReferenceFile[] = [];
	for (const path of PRODUCTION_GUIDE_PATHS) {
		if (!path.startsWith(prefix)) continue;
		const relativePath = `${target}/${path.slice(prefix.length)}`;
		const body = SERVED.test(relativePath) ? readable(path, root) : undefined;
		if (body !== undefined)
			files.push({ relativePath, sourcePath: join(root, path), body });
	}
	return files;
}

/**
 * The registered guides of one frame and its styles, as reference files of that frame's skill:
 * `guides/frames/<frame>/**` -> `references/frame/**`, `guides/styles/<style>/**` -> `references/styles/<style>/**`.
 * Only a path of PRODUCTION_GUIDE_PATHS is ever read (so no prompt log, approved original or unregistered file),
 * through the guide reader that refuses a link at any level. A missing or unreadable file is skipped, never an
 * error: a seed must not stop halfway. A new guide reaches the skills by being registered in that table.
 * `root` is the program folder (a test passes a fake one).
 */
export function bundledReferenceFiles(
	frame: Pick<Frame, "id">,
	styles: readonly Pick<Style, "id">[],
	root: string = PROGRAM_ROOT,
): ReferenceFile[] {
	return [
		...collect(root, `frames/${frame.id}`, "references/frame"),
		...styles.flatMap((style) =>
			collect(root, `styles/${style.id}`, `references/styles/${style.id}`),
		),
	].sort((a, b) => byName(a.relativePath, b.relativePath));
}

/**
 * The SKILL.md of a frame skill. `references` are the paths, inside the skill folder, of the reference files the app
 * ships with it (`bundledReferenceFiles`), so a link is listed for each of them. The frontmatter keeps the routing
 * sentence.
 */
export function bundledSkillMarkdown(
	frame: Frame,
	styles: readonly Style[],
	textStyles: readonly { id: string; label: string }[],
	references: readonly string[],
): string {
	const steps = frameSteps(frame);
	// A HyperFrames frame gets a starter composition from `create` and the start window (job composition.start).
	const starter = startsComposition(frame) ? frame.composition?.dir : undefined;
	const apply = `{"type":"frame.apply","params":{"frame":"${frame.id}","style":"<style>"}}`;
	return [
		"---",
		`name: ${frame.id}`,
		`description: ${JSON.stringify(`Use the Fishcut ${frame.id} template for this layout. ${frame.summary}`)}`,
		"---",
		"",
		`# ${frame.label}`,
		"",
		frame.summary,
		"",
		`Read [the frame](assets/frames/${frame.id}.json) for regions, tracks and text presets.`,
		"",
		"## Build steps",
		"",
		`A project of this frame is built in this order. Each step lists the commands or jobs the Fishcut CLI sends for it, and \`fishcut templates steps ${frame.id}\` prints the list for the frame as shipped. The app chat takes only some of them: \`composition.*\`, \`manim.render\`, \`segment.add\` and \`segment.set_anchors\` are not available there.`,
		"",
		...steps.map(
			(step, index) =>
				`${index + 1}. ${step.label} (\`${step.id}\`): ${step.sends.map((name) => `\`${name}\``).join(", ")}`,
		),
		"",
		"## Start a project",
		"",
		`Use the requested script style or start with \`${frame.default_style}\`.`,
		"",
		`- From a terminal or an external agent: \`fishcut create [<folder>] --frame ${frame.id} --style <style>\`. It creates the project and applies the frame and style in one undo step. Without a folder the daemon picks one.${
			starter
				? ` It then copies the frame's starter composition into the project's \`${starter}/\` folder (job \`composition.start\`, not an undo step).`
				: ""
		}`,
		starter
			? `- In the app chat: \`fishcut_cli\` with the arguments \`apply\` and \`${apply}\` applies the frame and style only. It does not copy the starter composition into \`${starter}/\`, and the chat has no command that does. Tell the person to start this frame from the start window or with \`fishcut create [<folder>] --frame ${frame.id} --style <style>\`: a project made with \`project_create\` would lack it.`
			: `- In the app chat: \`project_create\` makes the project (it takes a name only) and hands off to the new project's chat. There, call \`fishcut_cli\` with the arguments \`apply\` and \`${apply}\`. Before calling \`project_create\`, write the frame and style you chose in your reply: the new chat receives only the visible messages of this one, not tool results such as this file.`,
		"",
		"A style's JSON holds its content rules: `structure` is the story in order, `numeric` the limits, `checklist` what to verify. `fishcut style check --style <style>` checks a project against the style's numeric rules and the frame.",
		"",
		"## Script styles",
		"",
		...styles.map(
			(s) => `- [${s.label}](assets/styles/${s.id}.json) - ${s.summary}`,
		),
		...(textStyles.length
			? [
					"",
					"## Text styles",
					"",
					...textStyles.map(
						(t) => `- [${t.label}](assets/text-styles/${t.id}.json)`,
					),
				]
			: []),
		...(references.length
			? [
					"",
					"## References",
					"",
					"Read these with `fishcut_guide` (`skill` and `path`) when the work needs them.",
					"",
					...references.map((path) => `- [${path}](${path})`),
				]
			: []),
		"",
	].join("\n");
}
