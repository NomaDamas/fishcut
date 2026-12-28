// What a tool's answer says that the conversation goes on showing: the project it made, the skill it read, the 컷 it
// looked at. The same whoever ran the tool: Pi keeps the whole answer in the journal, a turn of Claude Code only these
// facts (claude-turn.ts).
import { relative, resolve, sep } from "node:path";
import type { PiCliActivity, PiLanguageVersion } from "@fishcut/core/agent";
import { validName } from "@fishcut/core/skill-file";
import { cutsInResult, type LookedCut } from "./looked-cuts.ts";

export interface ToolFacts {
	/** The project the call made, which the request goes on in. */
	readonly project?: string;
	/** That project is a 새 판 (#2725). */
	readonly edition?: true;
	/** What a finished `create --lang` made. */
	readonly version?: PiLanguageVersion;
	/** The installed skill the call read. */
	readonly skill?: string;
	readonly cuts?: readonly LookedCut[];
}

/** The facts in the answer of a call that succeeded. `details` may be a line of a file, so nothing in it is certain. */
export function toolFacts(
	tool: string,
	details: unknown,
	operation?: PiCliActivity,
): ToolFacts {
	const answer = Object(details) as Record<string, unknown>;
	const text = (field: string) => {
		const value = answer.ok === true ? answer[field] : undefined;
		return typeof value === "string" ? value : undefined;
	};
	const cli = tool === "fishcut_cli";
	// only that answer has `continue_in_project`
	const edition = cli ? text("continue_in_project") : undefined;
	const project = tool === "project_create" ? text("project_id") : edition;
	const version =
		cli && operation === "language_version" ? text("project_id") : undefined;
	const skill = tool === "fishcut_guide" ? text("skill") : undefined;
	const cuts = cutsInResult(tool, details);
	return {
		...(project === undefined ? {} : { project }),
		...(edition === undefined ? {} : { edition: true }),
		...(version === undefined
			? {}
			: {
					version: {
						project_id: version,
						name: text("name") ?? "",
						language: text("language") ?? "",
					},
				}),
		...(skill !== undefined && validName(skill) ? { skill } : {}),
		...(cuts.length ? { cuts } : {}),
	};
}

/** The installed skill whose SKILL.md is at `path`. */
export function skillAt(dataDir: string, path: string): string | undefined {
	const parts = relative(resolve(dataDir, "skills"), resolve(path)).split(sep);
	const [name, file] = parts;
	return parts.length === 2 && file === "SKILL.md" && name && validName(name)
		? name
		: undefined;
}
