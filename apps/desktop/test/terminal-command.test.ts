// The terminal command (#2239): the launcher in the program folder (apps/desktop/terminal/fishcut) and the app menu's
// install and removal (terminal-command.cjs). Every change happens in a temp folder; the administrator prompt is
// never run (the same osascript script runs unprivileged on a temp folder instead, and a fake stands in for the prompt).
import { afterAll, describe, expect, test } from "bun:test";
import {
	chmodSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readlinkSync,
	realpathSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sourceStamp } from "../../server/src/build.ts";
import {
	stageTerminalLauncher,
	TERMINAL_LAUNCHER,
	TERMINAL_LAUNCHER_SOURCE,
} from "../stage.ts";

interface Outcome {
	kind: string;
	path?: string;
	paths?: string[];
	detail?: string;
}
interface Asked {
	dir: string;
	noUserFolder: boolean;
}
/** What every call needs; a test that does not name a `dir` names the login PATH, home, uid and brew prefixes too. */
interface PlaceInput {
	askAdmin: (asked: Asked) => Promise<boolean>;
	run?: unknown;
	loginPath?: () => Promise<string[] | null>;
	home?: string;
	uid?: number;
	brewPrefixes?: string[];
	fallbackDir?: string;
}
interface Spec {
	file: string;
	args: string[];
}
const terminal = require("../terminal-command.cjs") as {
	TARGET_DIR: string;
	adminCommand(
		op: string,
		paths: { dir: string; launcher: string; target: string },
		privileged?: boolean,
	): Spec;
	elevationDialog(
		op: string,
		dir?: string,
		options?: { noUserFolder?: boolean },
	): {
		buttons: string[];
		defaultId: number;
		cancelId: number;
		detail: string;
	};
	inspectTarget(target: string): { kind: string; to?: string; what?: string };
	installTerminalCommand(
		input: PlaceInput & {
			launcher: string;
			dir?: string;
		},
	): Promise<Outcome>;
	readLoginPath(input: {
		shell?: string;
		timeoutMs?: number;
		env?: Record<string, string>;
	}): Promise<string[] | null>;
	parseLoginPath(output: string): string[] | null;
	homebrewPrefixes(
		env?: Record<string, string>,
		exists?: (p: string) => boolean,
	): string[];
	isOurLauncher(path: string): boolean;
	launcherProblem(
		launcher: string,
		exists?: (p: string) => boolean,
		real?: (p: string) => string,
	): string | undefined;
	outcomeDialog(
		op: string,
		outcome: Outcome,
	): { type: string; message: string; detail?: string } | null;
	removeTerminalCommand(input: PlaceInput & { dir?: string }): Promise<Outcome>;
	runAdmin(
		spec: Spec,
		run?: unknown,
	): Promise<{ code: number; stderr: string }>;
	userCanceled(stderr: string): boolean;
};
const program = require("../program.cjs") as {
	PROGRAM_DIR: string;
	TERMINAL_LAUNCHER: string;
	UV_BIN: string;
	terminalLauncher(resourcesPath: string): string;
};

const base = realpathSync(mkdtempSync(join(tmpdir(), "fishcut-terminal-")));
afterAll(() => {
	for (const entry of ["apps", "elsewhere"].map((n) => join(base, n)))
		rmSync(entry, { recursive: true, force: true });
	rmSync(base, { recursive: true, force: true });
});
let counter = 0;
const fresh = (name: string) => {
	const dir = join(base, `${name}-${counter++}`);
	mkdirSync(dir, { recursive: true });
	return dir;
};

/** A fake packed program folder: bin/fishcut (the real launcher) and a bin/bun that prints what it was called with. */
function fakeApp(parent: string, appName = "fishcut.app") {
	const root = join(parent, appName, "Contents/Resources", program.PROGRAM_DIR);
	mkdirSync(join(root, "bin"), { recursive: true });
	mkdirSync(join(root, "apps/cli"), { recursive: true });
	writeFileSync(join(root, "apps/cli/main.ts"), "// fake\n");
	writeFileSync(
		join(root, "bin/bun"),
		'#!/bin/sh\nprintf "cwd=%s\\n" "$PWD"\nfor a in "$@"; do printf "arg=%s\\n" "$a"; done\n[ -z "$SHOW_PATH" ] || printf "path=%s\\n" "$PATH"\n',
		{ mode: 0o755 },
	);
	const launcher = stageTerminalLauncher(root);
	return { root, launcher };
}

function run(cmd: string, args: string[], cwd: string) {
	const out = Bun.spawnSync([cmd, ...args], {
		cwd,
		stdout: "pipe",
		stderr: "pipe",
	});
	return {
		code: out.exitCode,
		stdout: out.stdout.toString(),
		stderr: out.stderr.toString(),
	};
}

describe("the launcher in the program folder", () => {
	test("is staged as bin/fishcut, executable, and program.cjs names the same file", () => {
		expect(TERMINAL_LAUNCHER).toBe(program.TERMINAL_LAUNCHER);
		const { root, launcher } = fakeApp(fresh("stage"));
		expect(launcher).toBe(join(root, TERMINAL_LAUNCHER));
		expect(statSync(launcher).mode & 0o777).toBe(0o755);
		expect(readFileSync(launcher, "utf8")).toBe(
			readFileSync(TERMINAL_LAUNCHER_SOURCE, "utf8"),
		);
		expect(program.terminalLauncher("/A.app/Contents/Resources")).toBe(
			`/A.app/Contents/Resources/${program.PROGRAM_DIR}/${TERMINAL_LAUNCHER}`,
		);
	});

	test("adding it does not change the build stamp, so the app and the checkout still name one build", () => {
		const root = fresh("stamp");
		mkdirSync(join(root, "apps/server"), { recursive: true });
		writeFileSync(join(root, "apps/server/main.ts"), "export {};\n");
		const before = sourceStamp(root, {});
		stageTerminalLauncher(root);
		expect(sourceStamp(root, {})).toBe(before);
	});

	test("the source file in the checkout is executable (the mode git keeps)", () => {
		expect(statSync(TERMINAL_LAUNCHER_SOURCE).mode & 0o111).not.toBe(0);
	});

	test("runs the app's bin/bun on the app's CLI with the arguments, in the caller's folder", () => {
		const { root, launcher } = fakeApp(fresh("direct"));
		const caller = fresh("caller");
		const out = run(launcher, ["project", "list", "--json", "a b"], caller);
		expect(out.code).toBe(0);
		const lines = out.stdout.trim().split("\n");
		expect(lines[0]).toBe(`cwd=${caller}`);
		expect(lines.slice(1)).toEqual([
			"arg=--no-env-file",
			"arg=--config=/dev/null",
			`arg=${root}/apps/cli/main.ts`,
			"arg=project",
			"arg=list",
			"arg=--json",
			"arg=a b",
		]);
	});

	test("finds its program folder through an absolute link, a relative link, a link to a link and a path with spaces", () => {
		const home = fresh("links");
		const { root, launcher } = fakeApp(
			join(home, "My Apps"),
			"fishcut copy.app",
		);
		const bins = join(home, "bin dir");
		mkdirSync(bins, { recursive: true });
		const absolute = join(bins, "absolute");
		symlinkSync(launcher, absolute);
		const relative = join(bins, "relative");
		symlinkSync(
			`../My Apps/fishcut copy.app/Contents/Resources/${program.PROGRAM_DIR}/bin/fishcut`,
			relative,
		);
		const chained = join(bins, "chained");
		symlinkSync("absolute", chained);
		const caller = fresh("caller");
		for (const link of [absolute, relative, chained]) {
			const out = run(link, ["workspace", "status"], caller);
			expect(out.code).toBe(0);
			expect(out.stdout).toContain(`arg=${root}/apps/cli/main.ts`);
			expect(out.stdout).toContain("arg=workspace\narg=status");
		}
	});

	test("found through PATH like the installed command", () => {
		const { root, launcher } = fakeApp(fresh("path"));
		const bins = fresh("pathbin");
		symlinkSync(launcher, join(bins, "fishcut"));
		const out = Bun.spawnSync(["/bin/sh", "-c", "fishcut hello"], {
			cwd: fresh("caller"),
			env: { PATH: `${bins}:/usr/bin:/bin` },
			stdout: "pipe",
		});
		expect(out.stdout.toString()).toContain(`arg=${root}/apps/cli/main.ts`);
	});

	test("tells the CLI the name it was run by: fishcut when that name on PATH is this launcher, else the path (#2248)", () => {
		const { root, launcher } = fakeApp(fresh("name"));
		writeFileSync(
			join(root, "bin/bun"),
			'#!/bin/sh\nprintf "name=%s\\n" "$FISHCUT_CLI_NAME"\n',
		);
		const bins = fresh("namebin");
		symlinkSync(launcher, join(bins, "fishcut"));
		const name = (cmd: string[], path: string) =>
			Bun.spawnSync(cmd, {
				cwd: fresh("caller"),
				env: { PATH: path },
				stdout: "pipe",
			})
				.stdout.toString()
				.trim();
		expect(name(["/bin/sh", "-c", "fishcut"], `${bins}:/usr/bin:/bin`)).toBe(
			"name=fishcut",
		);
		// the full path while the menu's link is on PATH: `fishcut` runs the same launcher
		expect(name([launcher], `${bins}:/usr/bin:/bin`)).toBe("name=fishcut");
		// without it, or with another `fishcut` first on PATH, the path it was run by
		expect(name([launcher], "/usr/bin:/bin")).toBe(`name=${launcher}`);
		const other = fresh("otherbin");
		symlinkSync("/usr/bin/true", join(other, "fishcut"));
		expect(name([launcher], `${other}:${bins}:/usr/bin:/bin`)).toBe(
			`name=${launcher}`,
		);
	});

	test("puts the app's own uv last on PATH, once: a uv the person installed comes first (#2809)", () => {
		const { root, launcher } = fakeApp(fresh("uv path"));
		const uv = join(root, program.UV_BIN);
		const path = (cmd: string, given: string) => {
			const out = Bun.spawnSync([cmd], {
				env: { PATH: given, SHOW_PATH: "1" },
				stdout: "pipe",
				stderr: "pipe",
			});
			expect(out.exitCode, out.stderr.toString()).toBe(0);
			return out.stdout
				.toString()
				.split("\n")
				.find((line) => line.startsWith("path="))
				?.slice("path=".length);
		};
		const given = "/somewhere/bin:/usr/bin:/bin";
		expect(path(launcher, given)).toBe(`${given}:${uv}`);
		// a command the app's daemon starts already has it, wherever it is
		expect(path(launcher, `${given}:${uv}`)).toBe(`${given}:${uv}`);
		expect(path(launcher, `${uv}:${given}`)).toBe(`${uv}:${given}`);
		// through the installed link it is still the app's folder
		const link = join(fresh("uv link"), "fishcut");
		symlinkSync(launcher, link);
		expect(path(link, given)).toBe(`${given}:${uv}`);
	});

	test("says what is missing and exits 127 when the program folder is incomplete", () => {
		const { root, launcher } = fakeApp(fresh("broken"));
		rmSync(join(root, "bin/bun"));
		const out = run(launcher, [], fresh("caller"));
		expect(out.code).toBe(127);
		expect(out.stderr).toContain("program folder is incomplete");
	});

	test("does not load the caller folder's .env or bunfig.toml preload (real bun)", () => {
		const root = fresh("realbun");
		mkdirSync(join(root, "bin"), { recursive: true });
		mkdirSync(join(root, "apps/cli"), { recursive: true });
		writeFileSync(
			join(root, "apps/cli/main.ts"),
			'console.log("FOO=" + (process.env.FOO ?? "unset"));\n',
		);
		const bun = join(root, "bin/bun");
		symlinkSync(realpathSync(process.execPath), bun);
		const launcher = stageTerminalLauncher(root);
		const caller = fresh("caller");
		writeFileSync(join(caller, ".env"), "FOO=from-dotenv\n");
		writeFileSync(join(caller, "bunfig.toml"), 'preload = ["./evil.ts"]\n');
		writeFileSync(join(caller, "evil.ts"), 'console.log("PRELOAD RAN");\n');
		const out = run(launcher, [], caller);
		expect(out.code).toBe(0);
		expect(out.stdout.trim()).toBe("FOO=unset");
	});
});

describe("what makes a link ours", () => {
	test("a link to any fishcut.app's launcher, wherever the app is", () => {
		const suffix = `Contents/Resources/${program.PROGRAM_DIR}/${TERMINAL_LAUNCHER}`;
		expect(terminal.isOurLauncher(`/Applications/fishcut.app/${suffix}`)).toBe(
			true,
		);
		expect(
			terminal.isOurLauncher(`/home/someone/Downloads/fishcut 2.app/${suffix}`),
		).toBe(true);
		expect(terminal.isOurLauncher("/home/someone/src/checkout/fishcut")).toBe(
			false,
		);
		expect(terminal.isOurLauncher(`/x/.app/${suffix}`)).toBe(false);
		expect(terminal.isOurLauncher(`Applications/fishcut.app/${suffix}`)).toBe(
			false,
		);
	});

	test("the app must sit on the disk, not on a mounted image or a translocated copy", () => {
		const yes = () => true;
		expect(
			terminal.launcherProblem("/Applications/f.app/x", yes, (p) => p),
		).toBeUndefined();
		expect(
			terminal.launcherProblem("/Volumes/fishcut/fishcut.app/x", yes, (p) => p),
		).toContain("응용 프로그램 폴더");
		expect(
			terminal.launcherProblem(
				"/private/var/folders/z/AppTranslocation/ABC/d/fishcut.app/x",
				yes,
				(p) => p,
			),
		).toContain("응용 프로그램 폴더");
		expect(
			terminal.launcherProblem(
				"/Applications/f.app/x",
				yes,
				() => "/Volumes/d/f.app/x",
			),
		).toContain("응용 프로그램 폴더");
		expect(
			terminal.launcherProblem("/Applications/f.app/x", () => false),
		).toContain("다시 설치");
	});
});

describe("install and remove in a temp folder", () => {
	const never = async () => {
		throw new Error("the administrator prompt must not be asked");
	};

	test("installs a link, then says already; the second call changes nothing", async () => {
		const { launcher } = fakeApp(fresh("app"));
		const dir = join(fresh("home"), "usr local", "bin");
		const first = await terminal.installTerminalCommand({
			launcher,
			dir,
			askAdmin: never,
		});
		expect(first).toEqual({ kind: "installed", path: join(dir, "fishcut") });
		expect(readlinkSync(join(dir, "fishcut"))).toBe(launcher);
		const second = await terminal.installTerminalCommand({
			launcher,
			dir,
			askAdmin: never,
		});
		expect(second.kind).toBe("already");
		// the installed command runs the app
		const out = run(join(dir, "fishcut"), ["x"], fresh("caller"));
		expect(out.stdout).toContain("arg=x");
	});

	test("replaces our own link to a moved or deleted app, and keeps nothing else", async () => {
		const parent = fresh("moved");
		const old = fakeApp(join(parent, "old"));
		const dir = fresh("bin");
		await terminal.installTerminalCommand({
			launcher: old.launcher,
			dir,
			askAdmin: never,
		});
		rmSync(join(parent, "old"), { recursive: true });
		expect(terminal.inspectTarget(join(dir, "fishcut")).kind).toBe("ours");
		const next = fakeApp(join(parent, "new"));
		const out = await terminal.installTerminalCommand({
			launcher: next.launcher,
			dir,
			askAdmin: never,
		});
		expect(out.kind).toBe("replaced");
		expect(readlinkSync(join(dir, "fishcut"))).toBe(next.launcher);
	});

	test("refuses a fishcut that is not ours and says what is there; nothing changes", async () => {
		const { launcher } = fakeApp(fresh("app"));
		for (const make of [
			(p: string) => symlinkSync("/home/someone/src/checkout/fishcut", p),
			(p: string) => writeFileSync(p, "#!/bin/sh\necho mine\n"),
			(p: string) => mkdirSync(p),
			(p: string) => symlinkSync("../relative/fishcut", p),
		]) {
			const dir = fresh("bin");
			make(join(dir, "fishcut"));
			const before = lstatSync(join(dir, "fishcut")).ino;
			const out = await terminal.installTerminalCommand({
				launcher,
				dir,
				askAdmin: never,
			});
			expect(out.kind).toBe("refused");
			expect(out.detail).toContain(join(dir, "fishcut"));
			expect(lstatSync(join(dir, "fishcut")).ino).toBe(before);
			const removed = await terminal.removeTerminalCommand({
				dir,
				askAdmin: never,
			});
			expect(removed.kind).toBe("refused");
			expect(lstatSync(join(dir, "fishcut")).ino).toBe(before);
		}
		const dir = fresh("bin");
		symlinkSync("/home/someone/src/checkout/fishcut", join(dir, "fishcut"));
		const out = await terminal.installTerminalCommand({
			launcher,
			dir,
			askAdmin: never,
		});
		expect(out.detail).toContain(
			"/home/someone/src/checkout/fishcut를 가리키는 링크",
		);
	});

	test("refuses an app without the launcher and leaves the folder alone", async () => {
		const dir = fresh("bin");
		const missing = await terminal.installTerminalCommand({
			launcher: join(
				fresh("none"),
				"fishcut.app/Contents/Resources/fishcut/bin/fishcut",
			),
			dir,
			askAdmin: never,
		});
		expect(missing.kind).toBe("refused");
		expect(() => lstatSync(join(dir, "fishcut"))).toThrow();
	});

	test("removes only our link; an absent command is not an error", async () => {
		const { launcher } = fakeApp(fresh("app"));
		const dir = fresh("bin");
		expect(
			(await terminal.removeTerminalCommand({ dir, askAdmin: never })).kind,
		).toBe("absent");
		await terminal.installTerminalCommand({ launcher, dir, askAdmin: never });
		const out = await terminal.removeTerminalCommand({ dir, askAdmin: never });
		expect(out).toEqual({
			kind: "removed",
			path: join(dir, "fishcut"),
			paths: [join(dir, "fishcut")],
		});
		expect(() => lstatSync(join(dir, "fishcut"))).toThrow();
		// a link of ours whose app is gone is ours too
		symlinkSync(
			`${base}/gone/fishcut.app/Contents/Resources/fishcut/bin/fishcut`,
			join(dir, "fishcut"),
		);
		expect(
			(await terminal.removeTerminalCommand({ dir, askAdmin: never })).kind,
		).toBe("removed");
	});

	test.skipIf(process.platform !== "darwin")(
		"a folder the person cannot write asks first, then runs the administrator command; declining changes nothing",
		async () => {
			const { launcher } = fakeApp(fresh("app"));
			const dir = fresh("locked");
			chmodSync(dir, 0o555);
			try {
				if (process.getuid?.() === 0) return; // root can write anywhere; the case does not exist
				const asked: string[] = [];
				const specs: Spec[] = [];
				const declined = await terminal.installTerminalCommand({
					launcher,
					dir,
					askAdmin: async () => {
						asked.push("asked");
						return false;
					},
					run: () => {
						throw new Error("no command without consent");
					},
				});
				expect(declined.kind).toBe("canceled");
				expect(asked).toEqual(["asked"]);
				expect(() => lstatSync(join(dir, "fishcut"))).toThrow();

				// the administrator's work is simulated: the fake does what the script would, as the test's user
				const fake = (
					file: string,
					args: string[],
					_o: unknown,
					done: (e: unknown, o: string, s: string) => void,
				) => {
					specs.push({ file, args });
					chmodSync(dir, 0o755);
					const unprivileged = args.map((a) =>
						a.replace(" with administrator privileges", ""),
					);
					const out = Bun.spawnSync([file, ...unprivileged]);
					done(
						out.exitCode === 0
							? null
							: Object.assign(new Error("x"), { code: out.exitCode }),
						"",
						out.stderr.toString(),
					);
				};
				const installed = await terminal.installTerminalCommand({
					launcher,
					dir,
					askAdmin: async () => true,
					run: fake,
				});
				expect(installed.kind).toBe("installed");
				expect(specs).toHaveLength(1);
				expect(specs[0]?.file).toBe("/usr/bin/osascript");
				expect(specs[0]?.args.join("\n")).toContain(
					"with administrator privileges",
				);
				expect(readlinkSync(join(dir, "fishcut"))).toBe(launcher);

				chmodSync(dir, 0o555);
				const removed = await terminal.removeTerminalCommand({
					dir,
					askAdmin: async () => true,
					run: fake,
				});
				expect(removed.kind).toBe("removed");
				expect(specs).toHaveLength(2);
			} finally {
				chmodSync(dir, 0o755);
			}
		},
	);

	test("the person closing the password prompt is a cancel, not a failure; other errors say why", async () => {
		const { launcher } = fakeApp(fresh("app"));
		const dir = fresh("locked");
		chmodSync(dir, 0o555);
		try {
			if (process.getuid?.() === 0) return;
			const answer =
				(stderr: string) =>
				(
					_f: string,
					_a: string[],
					_o: unknown,
					done: (e: unknown, o: string, s: string) => void,
				) =>
					done(Object.assign(new Error("x"), { code: 1 }), "", stderr);
			const canceled = await terminal.installTerminalCommand({
				launcher,
				dir,
				askAdmin: async () => true,
				run: answer("execution error: User canceled. (-128)"),
			});
			expect(canceled.kind).toBe("canceled");
			const failed = await terminal.installTerminalCommand({
				launcher,
				dir,
				askAdmin: async () => true,
				run: answer("not an administrator"),
			});
			expect(failed).toMatchObject({
				kind: "failed",
				detail: "not an administrator",
			});
		} finally {
			chmodSync(dir, 0o755);
		}
		expect(terminal.userCanceled("User canceled.")).toBe(true);
		expect(terminal.userCanceled("(-128)")).toBe(true);
		expect(terminal.userCanceled("permission denied")).toBe(false);
	});
});

describe("the login shell's PATH (#2347)", () => {
	const mark = (path: string) => `__FISHCUT_PATH__${path}__FISHCUT_END__`;
	const shellScript = (name: string, body: string) => {
		const file = join(fresh("shell"), name);
		writeFileSync(file, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
		return file;
	};

	test("takes the folders between the last pair of marks and drops what is not an absolute path", () => {
		expect(terminal.parseLoginPath("")).toBeNull();
		expect(terminal.parseLoginPath("noise\n__FISHCUT_PATH__\n")).toBeNull();
		expect(
			terminal.parseLoginPath(
				`warning: x\n${mark("/old")}\nmore noise\n${mark("/a:rel/b::/c:/a")}\n`,
			),
		).toEqual(["/a", "/c"]);
	});

	test("runs the shell as a login, interactive shell with one program, and ignores the noise its startup files print", async () => {
		const argsFile = join(fresh("args"), "args");
		const shell = shellScript(
			"noisy",
			`printf '%s\\n' "$@" > '${argsFile}'\necho "gitstatus failed to initialize"\nprintf '%s\\n' '${mark("/x/bin:/y/bin")}'\necho "trailing noise"`,
		);
		expect(await terminal.readLoginPath({ shell })).toEqual([
			"/x/bin",
			"/y/bin",
		]);
		const args = readFileSync(argsFile, "utf8").split("\n");
		expect(args.slice(0, 3)).toEqual(["-l", "-i", "-c"]);
		expect(args[3]).toContain("/usr/bin/awk");
		expect(args[3]).toContain('ENVIRON["PATH"]');
	});

	test("answers null, in time, when the shell hangs, fails, or prints no marks", async () => {
		const started = Date.now();
		expect(
			await terminal.readLoginPath({
				shell: shellScript("hang", "sleep 30"),
				timeoutMs: 300,
			}),
		).toBeNull();
		expect(Date.now() - started).toBeLessThan(5000);
		expect(
			await terminal.readLoginPath({ shell: shellScript("fail", "exit 3") }),
		).toBeNull();
		expect(
			await terminal.readLoginPath({ shell: shellScript("quiet", "echo hi") }),
		).toBeNull();
	});

	test("answers when a startup file leaves a background process holding the output, and keeps what came before a timeout", async () => {
		const started = Date.now();
		const background = shellScript(
			"background",
			`printf '%s\\n' '${mark("/bg/bin")}'\nsleep 30 &\nexit 0`,
		);
		expect(await terminal.readLoginPath({ shell: background })).toEqual([
			"/bg/bin",
		]);
		expect(Date.now() - started).toBeLessThan(3000);
		const slow = shellScript(
			"slow",
			`printf '%s\\n' '${mark("/slow/bin")}'\nsleep 30`,
		);
		// the first run of a new file took up to 0.8 s on a Mac (#2607), so the time is well past that
		expect(
			await terminal.readLoginPath({ shell: slow, timeoutMs: 2_500 }),
		).toEqual(["/slow/bin"]);
	});

	test.skipIf(process.platform !== "darwin")(
		"the program it asks the shell to run prints $PATH (real /bin/sh)",
		async () => {
			const got = await terminal.readLoginPath({
				shell: "/bin/sh",
				env: { PATH: "/x1/bin:/x2/bin", HOME: fresh("shellhome") },
			});
			expect(got).toContain("/x1/bin");
			expect(got).toContain("/x2/bin");
		},
	);

	test("Homebrew prefixes: those with a Homebrew folder or brew, plus HOMEBREW_PREFIX", () => {
		const has = new Set(["/opt/homebrew/bin/brew", "/usr/local/Homebrew"]);
		expect(
			terminal.homebrewPrefixes({ HOMEBREW_PREFIX: "/x/brew" }, (p) =>
				has.has(p),
			),
		).toEqual(["/opt/homebrew", "/usr/local", "/x/brew"]);
		expect(terminal.homebrewPrefixes({}, () => false)).toEqual([]);
	});
});

describe("the folder of the link (#2347)", () => {
	const never = async () => {
		throw new Error("the administrator prompt must not be asked");
	};
	const uid = process.getuid?.() ?? 0;
	/** A person's home with ~/.local/bin; the login PATH is whatever the test says. */
	function setup() {
		const home = fresh("home");
		const local = join(home, ".local/bin");
		mkdirSync(local, { recursive: true });
		return { home, local, app: fakeApp(fresh("app")) };
	}
	const place = (
		home: string,
		pathDirs: string[] | null,
		extra: Partial<PlaceInput> = {},
	) => ({
		home,
		uid,
		brewPrefixes: [],
		loginPath: async () => pathDirs,
		fallbackDir: join(home, "root-owned/usr-local-bin"),
		askAdmin: never,
		...extra,
	});

	test("goes to ~/.local/bin when the login PATH has it: no password, other tools' folders untouched", async () => {
		const { home, local, app } = setup();
		const kimi = join(home, ".kimi-code/bin");
		mkdirSync(kimi, { recursive: true });
		const aFile = join(home, "not-a-folder");
		writeFileSync(aFile, "x");
		const out = await terminal.installTerminalCommand({
			launcher: app.launcher,
			...place(home, [
				aFile,
				join(home, "missing"),
				kimi,
				local,
				"/usr/bin",
				"/bin",
			]),
		});
		expect(out).toEqual({ kind: "installed", path: join(local, "fishcut") });
		expect(readlinkSync(join(local, "fishcut"))).toBe(app.launcher);
		expect(() => lstatSync(join(kimi, "fishcut"))).toThrow();
	});

	test("the first of ~/.local/bin and ~/bin on the PATH wins; one that is not on the PATH is not used", async () => {
		const { home, local, app } = setup();
		const bin = join(home, "bin");
		mkdirSync(bin);
		const first = await terminal.installTerminalCommand({
			launcher: app.launcher,
			...place(home, [bin, local]),
		});
		expect(first.path).toBe(join(bin, "fishcut"));
		const second = setup();
		mkdirSync(join(second.home, "bin"));
		const only = await terminal.installTerminalCommand({
			launcher: second.app.launcher,
			...place(second.home, [second.local, "/usr/bin"]),
		});
		expect(only.path).toBe(join(second.local, "fishcut"));
		const off = setup();
		const locked = join(off.home, "elsewhere");
		mkdirSync(locked);
		chmodSync(locked, 0o555);
		const asked: Asked[] = [];
		try {
			if (process.getuid?.() === 0) return;
			const out = await terminal.installTerminalCommand({
				launcher: off.app.launcher,
				...place(off.home, ["/usr/bin"], {
					fallbackDir: locked,
					askAdmin: async (a: Asked) => {
						asked.push(a);
						return false;
					},
				}),
			});
			expect(out.kind).toBe("canceled");
			expect(() => lstatSync(join(off.local, "fishcut"))).toThrow();
			expect(asked).toEqual([{ dir: locked, noUserFolder: true }]);
		} finally {
			chmodSync(locked, 0o755);
		}
	});

	test("skips a folder that is missing, not a folder, read-only, someone else's, or under Homebrew; then asks for the administrator folder", async () => {
		if (process.getuid?.() === 0) return;
		for (const [name, make, extra] of [
			["missing", (_d: string) => undefined, {}],
			[
				"file",
				(d: string) => {
					rmSync(d, { recursive: true });
					writeFileSync(d, "x");
				},
				{},
			],
			["read-only", (d: string) => chmodSync(d, 0o555), {}],
			["other owner", (_d: string) => undefined, { uid: uid + 1 }],
			["Homebrew", (_d: string) => undefined, { brewPrefixes: ["HOME"] }],
		] as const) {
			const { home, local, app } = setup();
			if (name === "missing") rmSync(local, { recursive: true });
			else make(local);
			const locked = join(home, "usr-local-bin");
			mkdirSync(locked);
			chmodSync(locked, 0o555);
			const asked: Asked[] = [];
			try {
				const out = await terminal.installTerminalCommand({
					launcher: app.launcher,
					...place(home, [local], {
						...extra,
						brewPrefixes: "brewPrefixes" in extra ? [home] : [],
						fallbackDir: locked,
						askAdmin: async (a: Asked) => {
							asked.push(a);
							return false;
						},
					}),
				});
				expect([name, out.kind]).toEqual([name, "canceled"]);
				expect(asked).toEqual([{ dir: locked, noUserFolder: true }]);
				expect(() => lstatSync(join(local, "fishcut"))).toThrow();
			} finally {
				try {
					chmodSync(local, 0o755);
				} catch {}
				chmodSync(locked, 0o755);
			}
		}
	});

	test("a login PATH that could not be read asks for the administrator folder instead of guessing", async () => {
		if (process.getuid?.() === 0) return;
		const { home, local, app } = setup();
		const locked = join(home, "usr-local-bin");
		mkdirSync(locked);
		chmodSync(locked, 0o555);
		const asked: Asked[] = [];
		try {
			const out = await terminal.installTerminalCommand({
				launcher: app.launcher,
				...place(home, null, {
					fallbackDir: locked,
					askAdmin: async (a: Asked) => {
						asked.push(a);
						return false;
					},
				}),
			});
			expect(out.kind).toBe("canceled");
			expect(asked).toEqual([{ dir: locked, noUserFolder: true }]);
			expect(() => lstatSync(join(local, "fishcut"))).toThrow();
		} finally {
			chmodSync(locked, 0o755);
		}
	});

	test("with no person folder, the administrator folder still gets the link (the prompt's work is simulated)", async () => {
		if (process.getuid?.() === 0) return;
		const { home, app } = setup();
		const dir = join(home, "usr-local-bin");
		mkdirSync(dir);
		chmodSync(dir, 0o555);
		try {
			const out = await terminal.installTerminalCommand({
				launcher: app.launcher,
				...place(home, ["/usr/bin"], {
					fallbackDir: dir,
					askAdmin: async () => true,
					run: (
						file: string,
						args: string[],
						_o: unknown,
						done: (e: unknown, o: string, s: string) => void,
					) => {
						chmodSync(dir, 0o755);
						const unprivileged = args.map((a) =>
							a.replace(" with administrator privileges", ""),
						);
						const ran = Bun.spawnSync([file, ...unprivileged]);
						done(null, "", ran.stderr.toString());
					},
				}),
			});
			expect(out).toEqual({ kind: "installed", path: join(dir, "fishcut") });
		} finally {
			chmodSync(dir, 0o755);
		}
	});

	test("a fishcut that is not ours and runs first on the PATH stops the install and is left alone", async () => {
		const { home, local, app } = setup();
		const brew = join(home, "brewlike/bin");
		mkdirSync(brew, { recursive: true });
		writeFileSync(join(brew, "fishcut"), "#!/bin/sh\necho brew\n", {
			mode: 0o755,
		});
		const before = lstatSync(join(brew, "fishcut")).ino;
		const out = await terminal.installTerminalCommand({
			launcher: app.launcher,
			...place(home, [brew, local]),
		});
		expect(out.kind).toBe("refused");
		expect(out.path).toBe(join(brew, "fishcut"));
		expect(out.detail).toContain(join(brew, "fishcut"));
		expect(lstatSync(join(brew, "fishcut")).ino).toBe(before);
		expect(() => lstatSync(join(local, "fishcut"))).toThrow();
		// one that comes after ours, or a broken link that nothing runs, does not matter
		const after = await terminal.installTerminalCommand({
			launcher: app.launcher,
			...place(home, [local, brew]),
		});
		expect(after.kind).toBe("installed");
		const broken = join(home, "broken");
		mkdirSync(broken);
		symlinkSync(join(home, "nowhere"), join(broken, "fishcut"));
		const third = setup();
		expect(
			(
				await terminal.installTerminalCommand({
					launcher: third.app.launcher,
					...place(third.home, [broken, third.local]),
				})
			).kind,
		).toBe("installed");
	});

	test("a folder or a file that cannot run, named fishcut, does not shadow ours", async () => {
		const { home, local, app } = setup();
		const odd = join(home, "odd/bin");
		mkdirSync(join(odd, "fishcut"), { recursive: true });
		const plain = join(home, "plain/bin");
		mkdirSync(plain, { recursive: true });
		writeFileSync(join(plain, "fishcut"), "not executable", { mode: 0o644 });
		const out = await terminal.installTerminalCommand({
			launcher: app.launcher,
			...place(home, [odd, plain, local]),
		});
		expect(out.kind).toBe("installed");
	});

	test("a link like ours in a Homebrew folder is brew's: it blocks the install and is never replaced or removed", async () => {
		const { home, local, app } = setup();
		const brew = join(home, "brewlike/bin");
		mkdirSync(brew, { recursive: true });
		const cask = fakeApp(fresh("cask"));
		symlinkSync(cask.launcher, join(brew, "fishcut"));
		const brewPrefixes = [join(home, "brewlike")];
		const out = await terminal.installTerminalCommand({
			launcher: app.launcher,
			...place(home, [brew, local], { brewPrefixes }),
		});
		expect(out.kind).toBe("refused");
		expect(readlinkSync(join(brew, "fishcut"))).toBe(cask.launcher);
		const removed = await terminal.removeTerminalCommand({
			...place(home, [brew], { brewPrefixes }),
			fallbackDir: join(home, "none"),
		});
		expect(removed.kind).toBe("absent");
		expect(readlinkSync(join(brew, "fishcut"))).toBe(cask.launcher);
	});

	test("our link earlier on the PATH is the place: this launcher is already done, another app's link is replaced there", async () => {
		const { home, local, app } = setup();
		const early = join(home, "early/bin");
		mkdirSync(early, { recursive: true });
		const old = fakeApp(fresh("old"));
		symlinkSync(old.launcher, join(early, "fishcut"));
		const replaced = await terminal.installTerminalCommand({
			launcher: app.launcher,
			...place(home, [early, local]),
		});
		expect(replaced).toEqual({
			kind: "replaced",
			path: join(early, "fishcut"),
		});
		expect(readlinkSync(join(early, "fishcut"))).toBe(app.launcher);
		expect(() => lstatSync(join(local, "fishcut"))).toThrow();
		const again = await terminal.installTerminalCommand({
			launcher: app.launcher,
			...place(home, [early, local]),
		});
		expect(again.kind).toBe("already");
	});

	test("an old link of ours in the administrator folder behind ~/.local/bin does not ask for a password; removal clears both", async () => {
		const { home, local, app } = setup();
		const old = join(home, "usr-local-bin");
		mkdirSync(old);
		symlinkSync(app.launcher, join(old, "fishcut"));
		chmodSync(old, 0o555);
		try {
			if (process.getuid?.() === 0) return;
			const dirs = [local, old];
			const out = await terminal.installTerminalCommand({
				launcher: app.launcher,
				...place(home, dirs, { fallbackDir: old }),
			});
			expect(out).toEqual({ kind: "installed", path: join(local, "fishcut") });
			expect(readlinkSync(join(old, "fishcut"))).toBe(app.launcher);
			// removing the link in the locked folder needs the administrator: a fake does what the script would
			const specs: Spec[] = [];
			const removed = await terminal.removeTerminalCommand({
				...place(home, dirs, {
					fallbackDir: old,
					askAdmin: async (a: Asked) => {
						expect(a).toEqual({ dir: old, noUserFolder: false });
						return true;
					},
					run: (
						file: string,
						args: string[],
						_o: unknown,
						done: (e: unknown, o: string, s: string) => void,
					) => {
						specs.push({ file, args });
						chmodSync(old, 0o755);
						const unprivileged = args.map((a) =>
							a.replace(" with administrator privileges", ""),
						);
						const ran = Bun.spawnSync([file, ...unprivileged]);
						done(null, "", ran.stderr.toString());
					},
				}),
			});
			expect(removed).toEqual({
				kind: "removed",
				path: join(local, "fishcut"),
				paths: [join(local, "fishcut"), join(old, "fishcut")],
			});
			expect(specs).toHaveLength(1);
			expect(() => lstatSync(join(old, "fishcut"))).toThrow();
		} finally {
			chmodSync(old, 0o755);
		}
	});

	test("the installed link is the PATH's fishcut, so the CLI is told the name fishcut", async () => {
		const { home, local, app } = setup();
		writeFileSync(
			join(app.root, "bin/bun"),
			'#!/bin/sh\nprintf "name=%s\\n" "$FISHCUT_CLI_NAME"\n',
		);
		await terminal.installTerminalCommand({
			launcher: app.launcher,
			...place(home, [local]),
		});
		const out = Bun.spawnSync(["/bin/sh", "-c", "fishcut"], {
			cwd: fresh("caller"),
			env: { PATH: `${local}:/usr/bin:/bin` },
			stdout: "pipe",
		});
		expect(out.stdout.toString().trim()).toBe("name=fishcut");
	});
});

describe("removal in every place the command can be (#2347)", () => {
	const never = async () => {
		throw new Error("the administrator prompt must not be asked");
	};
	const uid = process.getuid?.() ?? 0;
	const place = (
		home: string,
		pathDirs: string[] | null,
		fallbackDir: string,
	) => ({
		home,
		uid,
		brewPrefixes: [],
		loginPath: async () => pathDirs,
		fallbackDir,
		askAdmin: never,
	});

	test("removes our links from the PATH folders, ~/.local/bin off the PATH and the old folder; leaves what is not ours", async () => {
		const home = fresh("home");
		const app = fakeApp(fresh("app"));
		const onPath = join(home, "on-path/bin");
		const local = join(home, ".local/bin");
		const old = join(home, "usr-local-bin");
		const foreign = join(home, "foreign/bin");
		for (const d of [onPath, local, old, foreign])
			mkdirSync(d, { recursive: true });
		for (const d of [onPath, local, old])
			symlinkSync(app.launcher, join(d, "fishcut"));
		writeFileSync(join(foreign, "fishcut"), "mine");
		const aFile = join(home, "not-a-folder");
		writeFileSync(aFile, "x");
		const out = await terminal.removeTerminalCommand(
			place(home, [aFile, onPath, foreign, "/usr/bin"], old),
		);
		expect(out).toEqual({
			kind: "removed",
			path: join(onPath, "fishcut"),
			paths: [
				join(onPath, "fishcut"),
				join(local, "fishcut"),
				join(old, "fishcut"),
			],
		});
		expect(readFileSync(join(foreign, "fishcut"), "utf8")).toBe("mine");
		expect(
			(
				await terminal.removeTerminalCommand(
					place(home, [onPath, foreign], old),
				)
			).kind,
		).toBe("absent");
	});

	test("says refused when only something that is not ours is where the command would go, absent when nothing is", async () => {
		const home = fresh("home");
		const old = join(home, "usr-local-bin");
		mkdirSync(old);
		const none = await terminal.removeTerminalCommand(place(home, null, old));
		expect(none.kind).toBe("absent");
		expect(none.detail).toContain("/usr/local/bin");
		writeFileSync(join(old, "fishcut"), "mine");
		const out = await terminal.removeTerminalCommand(place(home, null, old));
		expect(out.kind).toBe("refused");
		expect(readFileSync(join(old, "fishcut"), "utf8")).toBe("mine");
	});

	test("a link that stays (the person declines the administrator prompt) is reported with what was removed", async () => {
		if (process.getuid?.() === 0) return;
		const home = fresh("home");
		const app = fakeApp(fresh("app"));
		const local = join(home, ".local/bin");
		const old = join(home, "usr-local-bin");
		mkdirSync(local, { recursive: true });
		mkdirSync(old);
		symlinkSync(app.launcher, join(local, "fishcut"));
		symlinkSync(app.launcher, join(old, "fishcut"));
		chmodSync(old, 0o555);
		try {
			const out = await terminal.removeTerminalCommand({
				...place(home, [local, old], old),
				askAdmin: async () => false,
			});
			expect(out.kind).toBe("failed");
			expect(out.detail).toContain(join(local, "fishcut"));
			expect(out.detail).toContain(join(old, "fishcut"));
			expect(() => lstatSync(join(local, "fishcut"))).toThrow();
			expect(lstatSync(join(old, "fishcut")).isSymbolicLink()).toBe(true);
			const declined = await terminal.removeTerminalCommand({
				...place(home, [old], old),
				askAdmin: async () => false,
			});
			expect(declined.kind).toBe("canceled");
		} finally {
			chmodSync(old, 0o755);
		}
	});
});

describe("the administrator command", () => {
	test("keeps paths out of the script text: they are the last three arguments", () => {
		const paths = {
			dir: "/usr/local/it's bin",
			launcher: `/A "x" $(rm -rf /)/fishcut.app/Contents/Resources/fishcut/bin/fishcut`,
			target: "/usr/local/it's bin/fishcut",
		};
		for (const op of ["install", "replace", "remove"]) {
			const spec = terminal.adminCommand(op, paths);
			expect(spec.file).toBe("/usr/bin/osascript");
			expect(spec.args.slice(-3)).toEqual([
				paths.dir,
				paths.launcher,
				paths.target,
			]);
			const script = spec.args.slice(0, -3).join("\n");
			expect(script).not.toContain("rm -rf");
			expect(script).not.toContain("it's");
			expect(script).toContain("with administrator privileges");
		}
		expect(
			terminal.adminCommand("install", paths, false).args.join("\n"),
		).not.toContain("administrator");
		expect(() => terminal.adminCommand("other", paths)).toThrow();
	});

	test.skipIf(process.platform !== "darwin")(
		"the same script, run without privileges on a temp folder, handles spaces and quotes in paths (real osascript)",
		async () => {
			const home = fresh("quotes");
			const dir = join(home, `it's a "bin" $HOME`);
			const launcher = join(
				home,
				"my app",
				"fishcut.app/Contents/Resources/fishcut/bin/fishcut",
			);
			mkdirSync(join(launcher, ".."), { recursive: true });
			writeFileSync(launcher, "#!/bin/sh\n", { mode: 0o755 });
			const target = join(dir, "fishcut");
			const paths = { dir, launcher, target };
			const go = async (op: string) =>
				terminal.runAdmin(terminal.adminCommand(op, paths, false));

			expect(await go("install")).toMatchObject({ code: 0 });
			expect(readlinkSync(target)).toBe(launcher);
			// install does not overwrite what exists
			expect((await go("install")).code).not.toBe(0);
			const other = join(
				home,
				"other app",
				"fishcut.app/Contents/Resources/fishcut/bin/fishcut",
			);
			mkdirSync(join(other, ".."), { recursive: true });
			writeFileSync(other, "x");
			expect(
				await terminal.runAdmin(
					terminal.adminCommand(
						"replace",
						{ dir, launcher: other, target },
						false,
					),
				),
			).toMatchObject({ code: 0 });
			expect(readlinkSync(target)).toBe(other);
			expect(await go("remove")).toMatchObject({ code: 0 });
			expect(() => lstatSync(target)).toThrow();
			// replace and remove touch a link only
			writeFileSync(target, "a file");
			expect((await go("replace")).code).not.toBe(0);
			expect((await go("remove")).code).not.toBe(0);
			expect(readFileSync(target, "utf8")).toBe("a file");
		},
	);
});

describe("the dialogs", () => {
	test("ask before the administrator prompt with 계속 first; a cancel gets no answer", () => {
		for (const op of ["install", "remove"]) {
			const d = terminal.elevationDialog(op, terminal.TARGET_DIR);
			expect(d.buttons[d.defaultId]).toBe("계속");
			expect(d.buttons[d.cancelId]).toBe("취소");
		}
		expect(terminal.outcomeDialog("install", { kind: "canceled" })).toBeNull();
	});

	test("say why the password is needed only when no folder on the login PATH could take the command (#2347)", () => {
		const plain = terminal.elevationDialog("install", "/usr/local/bin");
		expect(plain.detail).toContain("/usr/local/bin");
		expect(plain.detail).not.toContain("PATH");
		const none = terminal.elevationDialog("install", "/usr/local/bin", {
			noUserFolder: true,
		});
		expect(none.detail).toContain("로그인 셸의 PATH");
		expect(none.detail).toContain("~/.local/bin");
		expect(none.detail).toContain("/usr/local/bin");
	});

	test("a removal of several links and an absent command with its own sentence", () => {
		const removed = terminal.outcomeDialog("remove", {
			kind: "removed",
			path: "/a/fishcut",
			paths: ["/a/fishcut", "/b/fishcut"],
		});
		expect(removed?.detail).toContain("/a/fishcut");
		expect(removed?.detail).toContain("/b/fishcut");
		expect(
			terminal.outcomeDialog("remove", {
				kind: "absent",
				path: "/p",
				detail: "어디에도 없습니다",
			})?.detail,
		).toBe("어디에도 없습니다");
	});

	test("answer each outcome with the path and what to do next", () => {
		const done = terminal.outcomeDialog("install", {
			kind: "installed",
			path: "/usr/local/bin/fishcut",
		});
		expect(done?.type).toBe("info");
		expect(done?.detail).toContain("/usr/local/bin/fishcut");
		expect(done?.detail).toContain("AI 작업실");
		expect(
			terminal.outcomeDialog("install", { kind: "already", path: "/p" })
				?.message,
		).toContain("이미");
		expect(
			terminal.outcomeDialog("remove", { kind: "removed", path: "/p" })
				?.message,
		).toContain("제거했습니다");
		expect(
			terminal.outcomeDialog("remove", { kind: "absent", path: "/p" })?.message,
		).toContain("없습니다");
		const refused = terminal.outcomeDialog("install", {
			kind: "refused",
			detail: "여기에 다른 것이 있습니다",
		});
		expect(refused).toMatchObject({
			type: "error",
			detail: "여기에 다른 것이 있습니다",
		});
		expect(
			terminal.outcomeDialog("remove", { kind: "failed", detail: "x" })
				?.message,
		).toContain("제거하지 못했습니다");
	});
});
