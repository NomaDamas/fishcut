// The check that no caller finds ffmpeg or ffprobe on PATH (#1114): TypeScript and JavaScript take FFMPEG/FFPROBE from
// packages/core/ffmpeg, Python and shell take $FISHCUT_FFMPEG/$FISHCUT_FFPROBE that their caller sets (ffmpegEnv).
// It reads every tracked code file of a checkout and reports a program name in a command position. callers.test.ts
// runs it; `bun packages/core/ffmpeg/path-callers.ts` prints the hits.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PROGRAM_ROOT } from "../program-root.ts";

const NAME = "(?:ffmpeg|ffprobe)";
const Q = "[\"'`]";

/** Command positions per language. Each match is a caller that would run whatever PATH finds first. */
const RULES: { lang: RegExp; why: string; re: RegExp }[] = [
	{
		lang: /\.(?:[cm]?[jt]sx?|py)$/,
		why: "argv starts with the bare program name",
		// `["ffmpeg", "ffprobe"]` is the list of the two names, not an argv
		re: new RegExp(
			`(?<![\\w\\])])\\[\\s*${Q}${NAME}${Q}\\s*[,\\]](?!\\s*${Q}${NAME}${Q})`,
			"g",
		),
	},
	{
		lang: /\.(?:[cm]?[jt]sx?|py)$/,
		why: "a PATH lookup or a spawn of the bare name",
		re: new RegExp(
			`(?:which|onPath|_tool|spawn|spawnSync|execFile|execFileSync|execSync|exec|run|Popen|check_output|check_call)\\(\\s*${Q}${NAME}${Q}`,
			"g",
		),
	},
	{
		lang: /\.(?:[cm]?[jt]sx?|py)$/,
		why: "the bare name as a fallback",
		re: new RegExp(`(?:\\?\\?|\\|\\||\\bor)\\s*${Q}${NAME}${Q}`, "g"),
	},
	{
		lang: /\.(?:[cm]?[jt]sx?|py)$/,
		why: "a list of tools to look up on PATH",
		re: new RegExp(
			`\\[\\s*${Q}(?:uv|uvx|swift|node|bun)${Q}\\s*,[^\\]\\n]*${Q}${NAME}${Q}`,
			"g",
		),
	},
	{
		lang: /\.(?:sh|bash)$|^[^.]+$/,
		why: "the bare name in a command position",
		re: new RegExp(
			`(?:^|[;&|({]|\\$\\(|\\bthen\\b|\\bdo\\b|\\bexec\\b|\\btime\\b|command -v|\\bwhich\\b)[ \\t]*${NAME}(?=[ \\t]|$)`,
			"gm",
		),
	},
];

/** Comment lines are prose, not callers. */
function code(path: string, text: string): string {
	const hash = /\.(?:py|sh|bash)$|^[^.]+$/.test(path.split("/").at(-1) ?? "");
	return text
		.split("\n")
		.map((line) => {
			const t = line.trimStart();
			if (hash ? t.startsWith("#") : t.startsWith("//") || t.startsWith("*"))
				return "";
			// a shell case label (`hf | ffmpeg | check)`) names a subcommand
			if (hash && /^[\w.-]+(?:\s*\|\s*[\w.-]+)*\)$/.test(t.trim())) return "";
			return line;
		})
		.join("\n");
}

/** A named tool catalog is data, even when one of its entries is ffmpeg. */
function isToolCatalog(text: string, index: number): boolean {
	const before = text.slice(Math.max(0, index - 120), index);
	return /(?:const|let|var)\s+[A-Za-z_$][\w$]*_?TOOLS?\s*(?::[^=]+)?=\s*$/.test(
		before,
	);
}

export function pathCallers(root: string = PROGRAM_ROOT): string[] {
	const out = Bun.spawnSync(["git", "ls-files", "-z"], { cwd: root });
	if (out.exitCode !== 0) throw new Error("git ls-files failed");
	const files = out.stdout
		.toString()
		.split("\0")
		.filter(Boolean)
		// documents and data say the name; this file says the patterns
		.filter(
			(f) =>
				!/\.(?:md|json|jsonl|txt|lock|yml|yaml|toml|html|css|svg)$/.test(f),
		)
		// this check and its own test spell the patterns out
		.filter(
			(f) =>
				f !== "packages/core/ffmpeg/path-callers.ts" &&
				f !== "packages/core/ffmpeg/callers.test.ts",
		);
	const hits: string[] = [];
	for (const file of files) {
		const base = file.split("/").at(-1) ?? "";
		let text: string;
		try {
			text = readFileSync(join(root, file), "utf8");
		} catch {
			continue;
		}
		if (!/\b(?:ffmpeg|ffprobe)\b/.test(text)) continue;
		const body = code(file, text);
		for (const rule of RULES) {
			if (!rule.lang.test(base)) continue;
			// an extensionless file counts as shell only with a shell shebang
			if (!base.includes(".") && !/^#!.*\b(?:ba)?sh\b/.test(text)) continue;
			for (const m of body.matchAll(rule.re)) {
				if (
					rule === RULES[0] &&
					m.index !== undefined &&
					isToolCatalog(body, m.index)
				)
					continue;
				const line = body.slice(0, m.index).split("\n").length;
				hits.push(
					`${file}:${line}: ${rule.why}: ${m[0].replace(/\s+/g, " ").trim()}`,
				);
			}
		}
	}
	return hits;
}

if (import.meta.main) for (const hit of pathCallers()) console.log(hit);
