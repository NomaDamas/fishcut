// The one rule for a folder path that a client hands to the daemon or the CLI (#1008). A leading `~` or `~/` is
// the home folder; any other path must be absolute (the daemon has no meaningful working folder, so a relative
// path would land wherever it was started); `~user` is rejected, not guessed. The result is normalised (`..`
// resolved). Node-only (node:path): not exported from the protocol index, which the web app imports.
import { isAbsolute, join, resolve } from "node:path";

export type ClientPathProblem = "not_absolute" | "user_home";

export class ClientPathError extends Error {
	constructor(
		readonly problem: ClientPathProblem,
		readonly input: string,
		message: string,
	) {
		super(message);
	}
}

export interface ClientPathOptions {
	/** The home folder `~` stands for. */
	readonly home: string;
	/** Resolve a relative path against this folder (the CLI's own cwd). Without it a relative path is rejected. */
	readonly cwd?: string;
}

export function resolveClientPath(
	input: string,
	options: ClientPathOptions,
): string {
	const text = input.trim();
	if (text === "~" || text.startsWith("~/"))
		return resolve(join(options.home, text.slice(1)));
	if (text.startsWith("~"))
		throw new ClientPathError(
			"user_home",
			input,
			`${input} is a ~user path, which is not expanded; write the absolute path, or ~/ for your own home folder (절대 경로나 ~/로 시작하는 경로를 적으세요)`,
		);
	if (isAbsolute(text)) return resolve(text);
	if (options.cwd !== undefined && text !== "")
		return resolve(options.cwd, text);
	throw new ClientPathError(
		"not_absolute",
		input,
		`${input === "" ? "(empty)" : input} is not an absolute path; write an absolute path or one starting with ~/ (절대 경로 또는 ~/로 시작하는 경로를 적으세요)`,
	);
}
