// `capcut check <draft folder>... [--media-root <folder>]... [--json]` (#2444, glossary 초안 넘김 점검): the files of a
// written CapCut draft that decide whether CapCut opens it, read before the draft is handed to a person. The checks are
// core's (`packages/core/capcut/draft/draft-check.ts`); this file reads the command line and prints. It reads files only:
// no daemon, and nothing is written.
// Exit codes: 0 every check of every draft passed, 1 a check failed or a file could not be read, 2 the command line was
// wrong. The CLI's other commands answer a usage error with 1; here a script tells "not ready" from "asked wrongly" by the code.
import { statSync } from "node:fs";
import { parseArgs } from "node:util";
import {
	type CheckLine,
	checkDraft,
	type DraftCheck,
	type DraftCheckOptions,
} from "@fishcut/core/capcut/draft-check";
import { leftoverWarnings, userPath } from "./capcut-edit/engine.ts";
import { failure } from "./client.ts";
import { terminalLines } from "./terminal.ts";

export const CHECK_FLAGS = {
	"media-root": { type: "string", multiple: true },
	json: { type: "boolean" },
	help: { type: "boolean" },
} as const;

export const CHECK_USAGE = `  capcut check <draft folder>... [--media-root <folder>]... [--json]
                                 read the files of written CapCut drafts before one is handed over (초안 넘김 점검).
                                 One PASS or FAIL line per check and READY or NOT READY per draft. Checks: the id
                                 of draft_info.json is the same in the folder name under Timelines/, in that folder's
                                 draft_info.json, in Timelines/project.json (main_timeline_id) and in
                                 timeline_layout.json (timelineIds); every media path (videos, audios, stickers) of
                                 draft_info.json and of its Timelines/ copy is a file that exists, is not in a
                                 temporary folder or inside another draft, and with --media-root (once per folder
                                 the media comes from, usually the video's project folder) lies in the draft or one
                                 of them. Reads files only: no daemon, nothing is changed. It does not open CapCut.
                                 Exit 0 only when every check of every draft passed; 1 when one failed or a file
                                 could not be read; 2 for a wrong command line`;

export interface CheckIo {
	out(text: string): void;
	err?(text: string): void;
	cwd: string;
}

/** What a test may set: the temporary folders (a test's draft lies in the system's own one). */
export type CheckRunOptions = Pick<DraftCheckOptions, "scratchRoots">;

/** One printed line: a draft's own words (a path in it) never drive the terminal. */
const oneLine = (text: string): string =>
	terminalLines(text).replace(/\n/g, " ");

function usageError(message: string, json: boolean, io: CheckIo): number {
	if (json)
		io.out(
			JSON.stringify({
				ok: false,
				error: failure("usage", message, {
					next: ["capcut", "check", "--help"],
				}).error,
			}),
		);
	else {
		const err = io.err ?? io.out;
		err(`error usage: ${message}`);
		for (const text of CHECK_USAGE.split("\n")) err(text);
	}
	return 2;
}

export function checkLines(
	result: DraftCheck,
	warnings: readonly string[],
): string[] {
	const lines = [oneLine(result.draft)];
	for (const c of result.checks) {
		lines.push(`  ${c.ok ? "PASS" : "FAIL"} ${oneLine(c.text)}`);
		for (const detail of c.details) lines.push(`       ${oneLine(detail)}`);
	}
	const failed = result.checks.filter((c) => !c.ok).length;
	lines.push(
		result.ready
			? "  READY"
			: `  NOT READY: ${failed} of ${result.checks.length} checks failed`,
	);
	for (const w of warnings) lines.push(`  warning: ${oneLine(w)}`);
	return lines;
}

const jsonCheck = (c: CheckLine) => ({
	id: c.id,
	ok: c.ok,
	text: c.text,
	details: c.details,
	...(c.unusable
		? {
				unusable: c.unusable.map((u) => ({ path: u.path, problem: u.problem })),
			}
		: {}),
});

/** Runs `capcut check` for a whole command line (`capcut check ...`). */
export function runCheck(
	argv: readonly string[],
	io: CheckIo,
	options: CheckRunOptions = {},
): number {
	const json = argv.includes("--json");
	let parsed: ReturnType<typeof parse>;
	try {
		parsed = parse(argv);
	} catch (error) {
		const text = error instanceof Error ? error.message : String(error);
		const unknown = /^Unknown option '([^']+)'/.exec(text);
		return usageError(
			unknown ? `capcut check does not take ${unknown[1]}` : text,
			json,
			io,
		);
	}
	const { values, positionals } = parsed;
	if (values.help) {
		io.out(CHECK_USAGE);
		return 0;
	}
	const drafts = positionals.slice(2);
	if (drafts.length === 0)
		return usageError("capcut check takes one or more draft folders", json, io);
	const mediaRoots = (values["media-root"] ?? []).map((root) =>
		userPath(root, io.cwd),
	);
	const results = drafts.map((input) => {
		const draft = userPath(input, io.cwd);
		const result = checkDraft(draft, { mediaRoots, ...options });
		const warnings = statSync(draft, { throwIfNoEntry: false })?.isDirectory()
			? leftoverWarnings(draft)
			: [];
		return { result, warnings };
	});
	const ok = results.every((r) => r.result.ready);
	if (json)
		io.out(
			JSON.stringify({
				ok,
				drafts: results.map(({ result, warnings }) => ({
					draft: result.draft,
					ready: result.ready,
					checks: result.checks.map(jsonCheck),
					warnings,
				})),
			}),
		);
	else
		for (const { result, warnings } of results)
			for (const text of checkLines(result, warnings)) io.out(text);
	return ok ? 0 : 1;
}

function parse(argv: readonly string[]) {
	return parseArgs({
		args: [...argv],
		options: CHECK_FLAGS,
		allowPositionals: true,
		strict: true,
	});
}
