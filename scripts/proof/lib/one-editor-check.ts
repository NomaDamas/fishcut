// AC-11 (one editor): the tree has one editor and `./fishcut` is the current CLI.
//   bun scripts/proof/lib/one-editor-check.ts refs [--root <dir>] [--data <file>]   only the reference scan
//   bun scripts/proof/lib/one-editor-check.ts help [--root <dir>] [--fishcut <exe>]   only ./fishcut vs current CLI help
// WHEN the tree is checked THE SYSTEM SHALL have
//  1. no `editor/` directory;
//  2. no reference to the reference editors (post, hf, short, Studio reference server, `editor/` paths, reference-only `./fishcut` editor
//     subcommands) in the Markdown files the data file includes (docs, skills, AGENTS.md, README, CONTRIBUTING...);
//     the patterns, files and exclusions are in scripts/proof/fixtures/reference-editor-refs.json;
//  3. `./fishcut <command> --help` printing what `bun apps/cli/main.ts <command> --help` prints (program names
//     normalised: the data file's, the path the check ran ./fishcut by and `fishcut`, which its help names when that
//     name on PATH is the checkout's ./fishcut, #2248) for the commands the data file lists.
// The AC-3 flow through `./fishcut` (fake speech) is run by checks/ac-11.sh, which needs a daemon.
// `refs` prints hits as `path:line: <pattern id> <match>`; every mode prints one summary line last and exits 0
// when it holds, 1 when it does not, 2 on a tool error.
import { existsSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { ToolError } from "./exec.ts";

export const DATA_FILE = resolve(
	import.meta.dir,
	"../fixtures/reference-editor-refs.json",
);
const ROOT = resolve(import.meta.dir, "../../..");

export interface RefPattern {
	id: string;
	regex: string;
	what: string;
	sample: string;
	control: string;
}

export interface RefData {
	files: { include: string[]; exclude: string[] };
	patterns: RefPattern[];
	help: { commands: string[][]; program_names: string[] };
}

export interface Hit {
	path: string;
	line: number;
	id: string;
	match: string;
}

export function loadRefData(file = DATA_FILE): RefData {
	return JSON.parse(readFileSync(file, "utf8")) as RefData;
}

/** Lines quoted as history (Markdown block quotes) are not references. */
export function isQuoted(line: string): boolean {
	return /^\s*>/.test(line);
}

export function scanText(
	path: string,
	text: string,
	patterns: RefPattern[],
): Hit[] {
	const compiled = patterns.map((p) => ({ p, re: new RegExp(p.regex, "g") }));
	const hits: Hit[] = [];
	text.split("\n").forEach((line, i) => {
		if (isQuoted(line)) return;
		for (const { p, re } of compiled) {
			re.lastIndex = 0;
			for (const m of line.matchAll(re))
				hits.push({ path, line: i + 1, id: p.id, match: m[0].trim() });
		}
	});
	return hits;
}

export function selected(path: string, files: RefData["files"]): boolean {
	const any = (globs: string[]) =>
		globs.some((g) => new Bun.Glob(g).match(path));
	return any(files.include) && !any(files.exclude);
}

/** Files git tracks (plus untracked, not ignored) under root, as repo-relative paths. */
export async function trackedFiles(root: string): Promise<string[]> {
	const proc = Bun.spawn(
		["git", "ls-files", "--cached", "--others", "--exclude-standard", "-z"],
		{ cwd: root, stdout: "pipe", stderr: "pipe" },
	);
	const [out, err, code] = await Promise.all([
		new Response(proc.stdout).text(),
		new Response(proc.stderr).text(),
		proc.exited,
	]);
	if (code !== 0) throw new ToolError(`git ls-files failed: ${err.trim()}`);
	return [...new Set(out.split("\0").filter(Boolean))].sort();
}

export async function scanTree(root: string, data: RefData): Promise<Hit[]> {
	const hits: Hit[] = [];
	for (const path of await trackedFiles(root)) {
		if (!selected(path, data.files)) continue;
		const file = join(root, path);
		if (!existsSync(file) || !statSync(file).isFile()) continue;
		hits.push(...scanText(path, readFileSync(file, "utf8"), data.patterns));
	}
	return hits;
}

/** "editor-dir 120, studio-reference 4": hit counts per pattern, most first. */
export function countById(hits: Hit[]): string {
	const counts = new Map<string, number>();
	for (const h of hits) counts.set(h.id, (counts.get(h.id) ?? 0) + 1);
	return [...counts]
		.sort((a, b) => b[1] - a[1])
		.map(([id, n]) => `${id} ${n}`)
		.join(", ");
}

export function normaliseHelp(text: string, programs: string[]): string {
	let out = text;
	for (const p of [...programs].sort((a, b) => b.length - a.length))
		out = out.replaceAll(p, "<cli>");
	return out.replace(/[ \t]+$/gm, "").trim();
}

async function capture(cmd: string[], cwd: string) {
	const proc = Bun.spawn(cmd, {
		cwd,
		stdout: "pipe",
		stderr: "pipe",
		stdin: "ignore",
	});
	const [out, err, code] = await Promise.all([
		new Response(proc.stdout).text(),
		new Response(proc.stderr).text(),
		proc.exited,
	]);
	return { out, err, code };
}

export interface HelpResult {
	command: string;
	same: boolean;
	why: string;
}

/**
 * `./fishcut <cmd> --help` against `bun apps/cli/main.ts <cmd> --help`, program names normalised: the data file's,
 * `fishcut` (the path this runs it by) and the bare `fishcut` (the name ./fishcut passes when that name on PATH is
 * itself). The CLI's help names the command it was run by (#2248); both texts get the same replacements.
 */
export async function compareHelp(
	root: string,
	data: RefData,
	fishcut = join(root, "fishcut"),
): Promise<HelpResult[]> {
	const results: HelpResult[] = [];
	for (const args of data.help.commands) {
		const name = ["--help", ...args].join(" ");
		const current = await capture(
			["bun", join(root, "apps/cli/main.ts"), ...args, "--help"],
			root,
		);
		if (current.code !== 0) {
			results.push({
				command: name,
				same: false,
				why: `the current CLI's ${args.join(" ") || "top"} --help exits ${current.code}`,
			});
			continue;
		}
		const fc = await capture([fishcut, ...args, "--help"], root);
		const names = [...data.help.program_names, fishcut, "fishcut"];
		const want = normaliseHelp(current.out, names);
		const got = normaliseHelp(fc.out, names);
		if (fc.code === 0 && got === want)
			results.push({ command: name, same: true, why: "" });
		else {
			// what it printed, before the names are replaced (a bare `fishcut` is one of them)
			const first = fc.out.trim().split("\n")[0] ?? "";
			results.push({
				command: name,
				same: false,
				why: `./fishcut ${[...args, "--help"].join(" ")} (exit ${fc.code}) prints "${first.slice(0, 60)}", not the current CLI's "${(want.split("\n")[0] ?? "").slice(0, 60)}"`,
			});
		}
	}
	return results;
}

if (import.meta.main) {
	try {
		const { values, positionals } = parseArgs({
			args: Bun.argv.slice(2),
			allowPositionals: true,
			options: {
				root: { type: "string" },
				data: { type: "string" },
				max: { type: "string" },
				fishcut: { type: "string" },
			},
		});
		const root = values.root ? resolve(values.root) : ROOT;
		const data = loadRefData(values.data ? resolve(values.data) : DATA_FILE);
		const mode = positionals[0];
		if (mode === "refs") {
			const max = Number(values.max ?? 200);
			const hits = await scanTree(root, data);
			for (const h of hits.slice(0, max))
				console.error(`${h.path}:${h.line}: ${h.id} ${h.match}`);
			if (hits.length > max)
				console.error(`... ${hits.length - max} more (--max N)`);
			const files = new Set(hits.map((h) => h.path)).size;
			console.log(
				hits.length === 0
					? "0 references to the reference editors"
					: `${hits.length} references to the reference editors in ${files} files (${countById(hits)}); first ${hits[0]?.path}:${hits[0]?.line}`,
			);
			process.exit(hits.length === 0 ? 0 : 1);
		} else if (mode === "help") {
			const results = await compareHelp(
				root,
				data,
				values.fishcut ? resolve(values.fishcut) : undefined,
			);
			for (const r of results)
				console.error(`${r.same ? "same" : "DIFF"} ${r.command} ${r.why}`);
			const diff = results.filter((r) => !r.same);
			console.log(
				diff.length === 0
					? `./fishcut help = current CLI help for ${results.length} commands`
					: `${diff.length}/${results.length} ./fishcut help texts differ from the current CLI; first: ${diff[0]?.why}`,
			);
			process.exit(diff.length === 0 ? 0 : 1);
		} else {
			throw new ToolError(
				"usage: one-editor-check.ts refs|help [--root DIR] [--data FILE]",
			);
		}
	} catch (e) {
		console.error(e instanceof Error ? (e.stack ?? e.message) : String(e));
		console.log(
			`AC-11 check could not run: ${e instanceof Error ? e.message : String(e)}`,
		);
		process.exit(2);
	}
}
