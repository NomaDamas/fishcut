// Python floor check (#2358): the 3D kit and the files it imports compile on the oldest Python they promise to run on.
//
// Why: the kit runs with the user's python3 (`fishcut 3d`, the daemon's 3D provider) and inside Blender, whose own Python
// is 3.11. This repository is developed on a newer Python, so a 3.12+ syntax (PEP 701 f-strings that repeat their own
// quote, `type` statements, generic class syntax) passes every other check and fails only on the person's machine (#2357).
//
// The floor is `PYTHON_MIN` of the kit's CLI (stage3d/kit/cli.py), the value that file's own guard and error message use;
// this check reads it and does not repeat it. The interpreter is the one `uv python find <floor>` names. When there is
// none the check fails and says what to install, so a machine without it cannot pass by not looking. CI sets
// FISHCUT_PYTHON_FLOOR_INSTALL=1 to let the check install it (the runner has no 3.11), so the version stays in one place.
//
// Scope: every .py under packages/core/providers/visual/stage3d except tests/ and third_party/ (the kit, its modules that
// run in Blender, the toon3d renderer and the ledger reader), plus packages/core/addons/addons.py, which the kit's error
// messages load (#2354). Only `compile()` runs: no import, no bytecode written.
// CLI: bun python-floor-check.ts [--root <repo>]   Prints one `file:line python-floor: message` per problem; exits 1.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { parseArgs } from "node:util";

const STAGE3D = "packages/core/providers/visual/stage3d";
/** The file that holds the floor. */
export const FLOOR_FILE = `${STAGE3D}/kit/cli.py`;
/** Files outside the stage3d folder the kit loads. */
const EXTRA_FILES = ["packages/core/addons/addons.py"];
const SKIP_DIRS = new Set([
	"tests",
	"third_party",
	"__pycache__",
	"node_modules",
]);

/** `[major, minor]` from the `PYTHON_MIN = (3, 11)` line of the kit's CLI, or undefined when it is not there. */
export function readFloor(source: string): [number, number] | undefined {
	const m = /^PYTHON_MIN\s*=\s*\((\d+),\s*(\d+)\)/m.exec(source);
	return m ? [Number(m[1]), Number(m[2])] : undefined;
}

function walk(dir: string, out: string[]): string[] {
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		if (SKIP_DIRS.has(entry.name)) continue;
		const path = join(dir, entry.name);
		if (entry.isDirectory()) walk(path, out);
		else if (entry.name.endsWith(".py")) out.push(path);
	}
	return out;
}

/** The files the check compiles, as absolute paths. */
export function floorFiles(root: string): string[] {
	const files = walk(join(root, STAGE3D), []);
	for (const extra of EXTRA_FILES) files.push(join(root, extra));
	return files.filter((f) => existsSync(f)).sort();
}

/** Compiles each file and prints `<file>\t<line>\t<message>` for each syntax error; reads no more than the source. */
const COMPILE = `
import sys
bad = 0
for path in sys.argv[1:]:
    try:
        compile(open(path, encoding="utf-8").read(), path, "exec")
    except SyntaxError as e:
        bad += 1
        print(f"{path}\\t{e.lineno or 0}\\t{e.msg}")
print(f"version\\t{sys.version_info[0]}.{sys.version_info[1]}")
`;

export interface FloorResult {
	problems: string[];
	/** What ran, for the PASS line. */
	summary: string;
}

/** The interpreter of `major.minor` that uv has installed, or undefined. */
export function findPython(floor: string): string | undefined {
	try {
		const found = Bun.spawnSync(["uv", "python", "find", floor], {
			stdout: "pipe",
			stderr: "pipe",
		});
		const path = found.stdout.toString().trim();
		return found.exitCode === 0 && path ? path : undefined;
	} catch {
		return undefined; // uv itself is not installed
	}
}

/** Where CI lets the check fetch the floor's Python itself (`uv python install <floor>`); a person's machine installs it on purpose. */
export const INSTALL_ENV = "FISHCUT_PYTHON_FLOOR_INSTALL";

/** `findPython`, and with $FISHCUT_PYTHON_FLOOR_INSTALL=1 an install first when uv has none. */
export function findOrInstallPython(floor: string): string | undefined {
	const found = findPython(floor);
	if (found || process.env[INSTALL_ENV] !== "1") return found;
	try {
		Bun.spawnSync(["uv", "python", "install", floor], {
			stdout: "inherit",
			stderr: "inherit",
		});
	} catch {
		return undefined;
	}
	return findPython(floor);
}

export function checkFloor(
	root: string,
	python: (floor: string) => string | undefined = findOrInstallPython,
): FloorResult {
	let source: string;
	try {
		source = readFileSync(join(root, FLOOR_FILE), "utf8");
	} catch {
		return {
			problems: [
				`${FLOOR_FILE}:1 python-floor: the file with PYTHON_MIN is missing`,
			],
			summary: "",
		};
	}
	const floor = readFloor(source);
	if (!floor)
		return {
			problems: [
				`${FLOOR_FILE}:1 python-floor: no \`PYTHON_MIN = (major, minor)\` line`,
			],
			summary: "",
		};
	const name = `${floor[0]}.${floor[1]}`;
	const interpreter = python(name);
	if (!interpreter)
		return {
			problems: [
				`${FLOOR_FILE}:1 python-floor: no Python ${name} (the floor in PYTHON_MIN) is installed for uv; install it with \`uv python install ${name}\` and run this again`,
			],
			summary: "",
		};
	const files = floorFiles(root);
	let run: Bun.SyncSubprocess<"pipe", "pipe">;
	try {
		run = Bun.spawnSync([interpreter, "-I", "-c", COMPILE, ...files], {
			stdout: "pipe",
			stderr: "pipe",
		});
	} catch (error) {
		return {
			problems: [
				`${FLOOR_FILE}:1 python-floor: ${interpreter} did not start: ${(error as Error).message}`,
			],
			summary: "",
		};
	}
	const lines = run.stdout.toString().split("\n").filter(Boolean);
	const problems: string[] = [];
	let ran = "";
	for (const line of lines) {
		const [path = "", at = "0", ...message] = line.split("\t");
		if (path === "version") ran = at;
		else
			problems.push(
				`${relative(root, path)}:${at} python-floor: ${message.join("\t")} (Python ${name} cannot compile this)`,
			);
	}
	if (run.exitCode !== 0 && problems.length === 0)
		problems.push(
			`${FLOOR_FILE}:1 python-floor: ${interpreter} did not run: ${run.stderr.toString().trim().split("\n").pop()}`,
		);
	if (ran && ran !== name && problems.length === 0)
		problems.push(
			`${FLOOR_FILE}:1 python-floor: ${interpreter} is Python ${ran}, not ${name}`,
		);
	return {
		problems,
		summary: `${files.length} files compile on Python ${ran || name}`,
	};
}

if (import.meta.main) {
	const { values } = parseArgs({ options: { root: { type: "string" } } });
	const root = values.root ?? join(import.meta.dir, "../../..");
	const { problems, summary } = checkFloor(root);
	if (problems.length > 0) {
		for (const p of problems) console.log(p);
		process.exit(1);
	}
	console.log(`python floor ok: ${summary}`);
}
