// The shell of the chat's agent (#2572): a command runs inside a macOS sandbox (`/usr/bin/sandbox-exec`, Seatbelt) or,
// when a person allowed it or in YOLO, outside it. Both get a minimal environment, never the daemon's own. What the
// sandbox refuses and what it does not stop: apps/server/README.md 「권한 모드」. The design follows Codex's Seatbelt
// policy (closed by default, protected folders below a writable one); no code is taken from it.
import { dlopen, FFIType } from "bun:ffi";
import { spawn, spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { homedir, tmpdir, userInfo } from "node:os";
import { basename, delimiter, dirname, isAbsolute, join, sep } from "node:path";
import {
	type BashOperations,
	createLocalBashOperations,
} from "@earendil-works/pi-coding-agent";
import { AGENT_SHELL_ENV } from "@fishcut/core/agent";
import { DATA_DIR_ENV, SOCKET_ENV } from "@fishcut/core/data-folder";
import { FFMPEG_HOME, ffmpegEnv } from "@fishcut/core/ffmpeg";
import {
	GIT_FOLDER,
	GIT_HEAD,
	INSTRUCTION_FILES,
	INSTRUCTION_FOLDERS,
	OWNED_NAMES,
	OWNED_PREFIXES,
} from "@fishcut/core/project";
import type { PermissionScope } from "./agent-permission.ts";
import {
	entries,
	type GuardedPlace,
	guardedPlaces,
	realTarget,
	within,
} from "./agent-places.ts";
import { safeDiagnostic } from "./errors.ts";
import type { BackgroundShellLaunch } from "./pi-background-shell.ts";

export const SANDBOX_PROGRAM = "/usr/bin/sandbox-exec";
const SHELL = "/bin/bash";
const SHELL_ARGS = ["--norc", "--noprofile", "-c"];

// ---------- the policy ----------

/** Folders below the home folder that hold installed programs, their libraries and fonts. No settings, no accounts. */
const TOOL_FOLDERS = [
	".asdf/installs",
	".asdf/shims",
	".bun/bin",
	".bun/install/global",
	".cargo/bin",
	".deno/bin",
	".local/bin",
	".local/lib",
	".local/share/fnm/node-versions",
	".local/share/mise/installs",
	".local/share/mise/shims",
	".local/share/pnpm",
	".local/share/uv/python",
	".local/share/uv/tools",
	".nvm/versions",
	".pyenv/shims",
	".pyenv/versions",
	".rbenv/shims",
	".rbenv/versions",
	".rustup/toolchains",
	".volta/bin",
	".volta/tools",
	"go/bin",
	"Library/Fonts",
	"Library/pnpm",
	"Library/Python",
	"anaconda3",
	"mambaforge",
	"miniconda3",
	"miniforge3",
];

export interface SandboxPolicy {
	/** The project folder: read and written, but for the files the daemon owns or that instruct an agent. */
	readonly project?: string;
	/** The private temp folder: read and written. */
	readonly temp: string;
	/** Read only. */
	readonly readable: readonly string[];
	/** Neither read nor written. The deepest folder that names a path decides, so a readable one may be inside. */
	readonly closed: readonly string[];
	/** Places below the project that a protected name leads to; the names themselves are in the rules. */
	readonly guarded?: readonly GuardedPlace[];
	/** Two files that only this policy tells apart, to know its processes from every other one. */
	readonly marks: { readonly open: string; readonly shut: string };
	/** Unix sockets a command may connect to. There is no other way out. */
	readonly sockets?: readonly string[];
}

/** The `fishcut` command of a turn whose agent has no other way to Fishcut's tools (claude-tools.ts). */
export interface ShellDoor {
	/** The folder with the command, first in PATH. */
	readonly bin: string;
	/** Where the command asks. Of this turn alone, so nothing of another conversation is behind it. */
	readonly socket: string;
	/** What the command's answers name, to be read by the turn's commands too. */
	readonly answers: string;
}
/** The variable that tells the command its socket. */
export const DOOR_ENV = "FISHCUT_DOOR";

export function sandboxPolicy(
	scope: PermissionScope,
	{
		door,
		...run
	}: {
		readonly temp: string;
		readonly marks: SandboxPolicy["marks"];
		readonly door?: ShellDoor | undefined;
	},
	path = process.env.PATH ?? "",
): SandboxPolicy {
	const home = realTarget(homedir());
	const readable = new Set<string>();
	const add = (folder: string) => {
		const real = realTarget(folder);
		if (!within(real, home) && existsSync(real)) readable.add(real);
	};
	for (const folder of TOOL_FOLDERS) add(join(home, folder));
	for (const folder of path.split(delimiter))
		if (isAbsolute(folder)) add(folder);
	for (const data of scope.data) add(join(data, "addons"));
	for (const place of systemFiles()) add(place);
	for (const folder of [...scope.skills, ...scope.guides]) add(folder);
	add(FFMPEG_HOME);
	add(dirname(process.execPath));
	if (door) for (const folder of [door.bin, door.answers]) add(folder);
	return {
		...(scope.project ? { project: scope.project } : {}),
		...run,
		...(door ? { sockets: [door.socket] } : {}),
		readable: [...readable],
		closed: [
			home,
			dirname(home),
			"/Users",
			"/Volumes",
			"/private/tmp",
			...SYSTEM_STATE,
			...scope.data,
		],
	};
}

// Where the system and installed programs keep settings, logs and databases, and the few files in there that tools need:
// time zones, the chosen developer tools, certificates, font settings, frameworks and fonts.
const SYSTEM_STATE = [
	"/Library",
	"/private/var",
	"/opt/homebrew/etc",
	"/opt/homebrew/var",
	"/usr/local/etc",
	"/usr/local/var",
];
const systemFiles = (): string[] => [
	...[
		"Apple",
		"ColorSync",
		"Developer",
		"Fonts",
		"Frameworks",
		"Java",
		"Perl",
		// whether the person agreed to Xcode's license: Apple's python3, git and clang look
		"Preferences/com.apple.dt.Xcode.plist",
		"Python",
		"Ruby",
		"TeX",
	].map((name) => `/Library/${name}`),
	"/private/var/db/dyld",
	"/private/var/db/timezone",
	"/private/var/select",
	...["/opt/homebrew/etc", "/usr/local/etc"].flatMap((folder) => [
		join(folder, "ca-certificates"),
		join(folder, "fonts"),
		...entries(folder)
			.filter(({ name }) => name.startsWith("openssl"))
			.flatMap(({ name }) =>
				["cert.pem", "certs", "openssl.cnf"].map((file) =>
					join(folder, name, file),
				),
			),
	]),
];

// The other spellings the Mac's file system takes for a letter or a pair of them (Unicode full case folding).
const SPELLINGS: Readonly<Record<string, readonly string[]>> = {
	s: ["\u017f"],
	k: ["\u212a"],
	fi: ["\ufb01"],
	st: ["\ufb05", "\ufb06"],
};

/** A name as a pattern that also matches every spelling the file system takes for it. */
function namePattern(name: string): string {
	let pattern = "";
	for (let i = 0; i < name.length; i++) {
		const letter = (name[i] ?? "").toLowerCase();
		const pair = letter + (name[i + 1] ?? "").toLowerCase();
		const one = /[a-z]/.test(letter)
			? `(${[letter, letter.toUpperCase(), ...(SPELLINGS[letter] ?? [])].join("|")})`
			: escaped(letter);
		const two = pair.length === 2 ? SPELLINGS[pair] : undefined;
		if (!two) {
			pattern += one;
			continue;
		}
		const next = (name[++i] ?? "").toLowerCase();
		pattern += `(${two.join("|")}|${one}(${[next, next.toUpperCase(), ...(SPELLINGS[next] ?? [])].join("|")}))`;
	}
	return pattern;
}
const escaped = (text: string) => text.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");
/** A string of the policy language. */
const quoted = (text: string) => `"${text.replace(/[\\"]/g, "\\$&")}"`;

/** The policy as `sandbox-exec` takes it: closed unless a line opens it, and the last line that matches decides. */
export function sandboxProfile(policy: SandboxPolicy): {
	readonly profile: string;
	readonly params: Readonly<Record<string, string>>;
} {
	const params: Record<string, string> = {};
	const named = new Map<string, string>();
	const at = (kind: "subpath" | "literal", path: string) => {
		let key = named.get(path);
		if (!key) {
			key = `P${named.size}`;
			named.set(path, key);
			params[key] = path;
		}
		return `(${kind} (param "${key}"))`;
	};
	const writable = [policy.temp, ...(policy.project ? [policy.project] : [])];
	const open = [...writable, ...policy.readable];
	const depth = (path: string) =>
		path === sep ? 0 : path.split(sep).length - 1;
	// Outer folders first, so the deepest one decides; on the same folder, closed wins.
	const folders = [
		...open.map((path) => ({ path, closed: false })),
		...policy.closed.map((path) => ({ path, closed: true })),
	].sort(
		(a, b) =>
			depth(a.path) - depth(b.path) || Number(a.closed) - Number(b.closed),
	);
	const rules = folders.flatMap(({ path, closed }) => {
		const place = at("subpath", path);
		if (closed) return [`(deny file-read* file-write* ${place})`];
		return writable.includes(path)
			? [`(allow file-read* file-write* ${place})`]
			: [`(allow file-read* ${place})`, `(deny file-write* ${place})`];
	});
	const { project } = policy;
	// A name is protected at any depth of both folders the shell writes, so a folder that is moved out, or built in the
	// temp folder and moved in, keeps the rule. A place without such a name must stay where it is instead: neither it nor
	// a folder above it can be moved.
	const names = project
		? writable.flatMap((root) => {
				const named = (pattern: string) =>
					`(regex ${quoted(`^${escaped(root)}/(.*/)?${pattern}`)})`;
				const whole = [
					...OWNED_NAMES,
					...INSTRUCTION_FILES,
					...INSTRUCTION_FOLDERS,
					GIT_FOLDER,
				].map((name) => named(`${namePattern(name)}(/|$)`));
				const begun = OWNED_PREFIXES.map((name) => named(namePattern(name)));
				return [
					...[...whole, ...begun].map((rule) => `(deny file-write* ${rule})`),
					`(deny file-write* (require-all ${named(`${namePattern(GIT_HEAD)}$`)} (require-not (vnode-type DIRECTORY))))`,
				];
			})
		: [];
	const held = new Set(writable);
	const places: string[] = [];
	for (const { path } of policy.guarded ?? []) {
		if (!project || !within(project, path)) continue;
		places.push(`(deny file-write* ${at("subpath", path)})`);
		for (let up = dirname(path); up !== project; up = dirname(up)) held.add(up);
	}
	const protectedPlaces = [
		...names,
		...places,
		...[...held].map(
			(path) => `(deny file-write-unlink ${at("literal", path)})`,
		),
	];
	const devices = [
		"/dev/null",
		"/dev/zero",
		"/dev/random",
		"/dev/urandom",
		"/dev/stdin",
		"/dev/stdout",
		"/dev/stderr",
		"/dev/dtracehelper",
	]
		.map((path) => `(literal "${path}")`)
		.join(" ");
	return {
		params,
		profile: [
			"(version 1)",
			"(deny default)",
			"(allow process-exec)",
			"(allow process-fork)",
			"(allow process-info* (target same-sandbox))",
			"(allow signal (target same-sandbox))",
			// This also gives what every other program of the person was started with, its environment too (KERN_PROCARGS2).
			// No rule of the sandbox covers that: README 「권한 모드」.
			"(allow sysctl-read)",
			"(allow dynamic-code-generation)",
			"(allow file-map-executable)",
			// Python's multiprocessing and OpenMP
			"(allow ipc-posix-sem)",
			"(allow ipc-posix-shm*)",
			// user and group names; nothing else that answers over Mach is reachable
			'(allow mach-lookup (global-name "com.apple.system.opendirectoryd.libinfo"))',
			"(allow file-read*)",
			// a terminal the person has open is a device they can read and write
			'(deny file-read* (subpath "/dev"))',
			`(allow file-read* file-write* file-ioctl (literal "/dev") ${devices} (regex "^/dev/fd(/|$)"))`,
			'(deny file-write* (literal "/dev"))',
			...rules,
			...protectedPlaces,
			// A link in the project would lead the daemon's own jobs, which run outside the sandbox, to another place. In the
			// temp folder too: a folder made there can be moved into the project with a link inside.
			"(deny file-write-create (vnode-type SYMLINK))",
			// Names, sizes and dates of files whose path is known: path resolution and libraries need them.
			"(allow file-read-metadata)",
			...(policy.sockets ?? []).map(
				(path) => `(allow network-outbound ${at("literal", path)})`,
			),
			`(allow file-read* ${at("literal", policy.marks.open)})`,
			`(deny file-read-data ${at("literal", policy.marks.shut)})`,
		].join("\n"),
	};
}

/** One word of a shell command. */
export const word = (text: string) => `'${text.replaceAll("'", "'\\''")}'`;

/** The words that start `command` inside the policy. */
function sandboxed(
	program: string,
	policy: SandboxPolicy,
	command: string,
): string[] {
	const { profile, params } = sandboxProfile(policy);
	return [
		program,
		"-p",
		profile,
		...Object.entries(params).flatMap(([key, path]) => [
			"-D",
			`${key}=${path}`,
		]),
		SHELL,
		...SHELL_ARGS,
		command,
	];
}

// ---------- the environment ----------

const KEPT = /^(HOME|USER|LOGNAME|LANG|LC_[A-Z]+|TZ|PATH)$/;

/**
 * What a command gets, by name: nothing of the daemon's other variables, where keys and tokens are. `outside` adds what
 * reaches the person's own programs and this daemon.
 */
export function shellEnv(
	env: NodeJS.ProcessEnv,
	where:
		| { readonly temp: string }
		| { readonly dataDir: string; readonly socketPath?: string | undefined },
): NodeJS.ProcessEnv {
	const kept: NodeJS.ProcessEnv = {};
	for (const [key, value] of Object.entries(env))
		if (KEPT.test(key) && value !== undefined) kept[key] = value;
	const home = homedir();
	const path = [
		...(kept.PATH ?? "").split(delimiter),
		...TOOL_FOLDERS.filter((folder) => /\/(bin|shims)$/.test(folder)).map(
			(folder) => join(home, folder),
		),
		"/opt/homebrew/bin",
		"/usr/local/bin",
		"/usr/bin",
		"/bin",
		"/usr/sbin",
		"/sbin",
		...(basename(process.execPath) === "bun"
			? [dirname(process.execPath)]
			: []),
	].filter((folder) => isAbsolute(folder) && existsSync(folder));
	const base: NodeJS.ProcessEnv = {
		HOME: home,
		USER: userInfo().username,
		LANG: "en_US.UTF-8",
		...kept,
		SHELL,
		TERM: "dumb",
		PATH: [...new Set(path)].join(delimiter),
		[AGENT_SHELL_ENV]: "1",
		// Git takes a folder for a bare repository, and runs what its settings name, only when it is told to.
		GIT_CONFIG_COUNT: "1",
		GIT_CONFIG_KEY_0: "safe.bareRepository",
		GIT_CONFIG_VALUE_0: "explicit",
	};
	if ("temp" in where) {
		const cache = join(where.temp, ".cache");
		return ffmpegEnv({
			...base,
			TMPDIR: where.temp,
			TMP: where.temp,
			TEMP: where.temp,
			XDG_CACHE_HOME: cache,
			XDG_CONFIG_HOME: join(where.temp, ".config"),
			MPLCONFIGDIR: join(cache, "matplotlib"),
			PYTHONPYCACHEPREFIX: join(cache, "python"),
			npm_config_cache: join(cache, "npm"),
			npm_config_userconfig: "/dev/null",
			// Git stops when a settings file it may not read is there.
			GIT_CONFIG_GLOBAL: "/dev/null",
			GIT_CONFIG_SYSTEM: "/dev/null",
		});
	}
	return ffmpegEnv({
		...base,
		...(env.TMPDIR ? { TMPDIR: env.TMPDIR } : {}),
		...(env.SSH_AUTH_SOCK ? { SSH_AUTH_SOCK: env.SSH_AUTH_SOCK } : {}),
		[DATA_DIR_ENV]: where.dataDir,
		...(where.socketPath ? { [SOCKET_ENV]: where.socketPath } : {}),
		// A CLI of another build talks to this daemon and never restarts it.
		FISHCUT_KEEP_DAEMON: "1",
	});
}

// ---------- the processes ----------

interface ProcessRow {
	readonly pid: number;
	readonly ppid: number;
	readonly pgid: number;
	readonly uid: number;
	/** In UTC, with its zone. */
	readonly started: string;
}

function processes(): ProcessRow[] {
	const { stdout } = spawnSync(
		"/bin/ps",
		["-axo", "pid=,ppid=,pgid=,uid=,lstart="],
		// `lstart` names no zone, and this process may have another one (`TZ`) than the computer
		{ encoding: "utf8", env: { LC_ALL: "C", TZ: "UTC" } },
	);
	return (stdout ?? "").split("\n").flatMap((line) => {
		const [pid, ppid, pgid, uid, ...started] = line.trim().split(/\s+/);
		return Number(pid) > 1 && started.length
			? [
					{
						pid: Number(pid),
						ppid: Number(ppid),
						pgid: Number(pgid),
						uid: Number(uid),
						started: `${started.join(" ")} UTC`,
					},
				]
			: [];
	});
}

const text = (value: string) => Buffer.from(`${value}\0`);

/** `sandbox_check` of the system library, or undefined where it cannot be called. */
const sandboxCheck = (() => {
	let found: ((pid: number, path: string) => number) | null | undefined;
	return () => {
		if (found !== undefined) return found ?? undefined;
		try {
			// `int sandbox_check(pid_t, const char *operation, int filter, ...)`: on Apple silicon the path is on the
			// stack, after the eight registers.
			const { symbols } = dlopen("/usr/lib/libSystem.B.dylib", {
				sandbox_check: {
					args: [
						FFIType.i32,
						FFIType.ptr,
						FFIType.i32,
						FFIType.u64,
						FFIType.u64,
						FFIType.u64,
						FFIType.u64,
						FFIType.u64,
						FFIType.ptr,
					],
					returns: FFIType.i32,
				},
			});
			const PATH_NO_REPORT = 0x40000001;
			const operation = text("file-read-data");
			found =
				process.arch === "arm64"
					? (pid, path) =>
							symbols.sandbox_check(
								pid,
								operation,
								PATH_NO_REPORT,
								0n,
								0n,
								0n,
								0n,
								0n,
								text(path),
							)
					: null;
		} catch {
			found = null;
		}
		return found ?? undefined;
	};
})();

/**
 * Whether a process runs under this very policy: it may read one of two random files next to each other and not the
 * other. No other policy can tell the two apart, so no other process passes, and one that left its group or its parent
 * still does.
 */
const runsUnder = (pid: number, marks: SandboxPolicy["marks"]): boolean => {
	const check = sandboxCheck();
	return check?.(pid, marks.open) === 0 && check(pid, marks.shut) === 1;
};

const kill = (pid: number, signal: NodeJS.Signals) => {
	try {
		process.kill(pid, signal);
	} catch {
		/* it ended meanwhile */
	}
};

/** Ends every process under the policy, also one that starts another meanwhile. */
function endSandboxed(marks: SandboxPolicy["marks"], since: number): void {
	const uid = process.getuid?.();
	for (let round = 0; round < 50; round++) {
		const found = processes().filter(
			(row) =>
				row.uid === uid &&
				row.pid !== process.pid &&
				// `lstart` counts whole seconds
				Date.parse(row.started) >= Math.floor(since / 1000) * 1000 - 1000 &&
				runsUnder(row.pid, marks),
		);
		if (!found.length) return;
		for (const row of found) kill(row.pid, "SIGSTOP");
		for (const row of found) kill(row.pid, "SIGKILL");
	}
}

/** `root` and everything started below it that still has its parent, or its process group. */
function family(root: number): ProcessRow[] {
	const rows = processes();
	const found = new Map<number, ProcessRow>();
	const queue = [root];
	for (let pid = queue.pop(); pid !== undefined; pid = queue.pop())
		for (const row of rows)
			if (
				!found.has(row.pid) &&
				(row.pid === pid || row.ppid === pid || row.pgid === pid)
			) {
				found.set(row.pid, row);
				queue.push(row.pid);
			}
	return [...found.values()];
}

// ---------- the shell of one turn ----------

/** What a model reads after a command the sandbox stopped. */
const HINT =
	"\n[This command ran in the sandbox: no network, no Fishcut daemon, no files outside the project but installed tools and skills, no writes outside the project and $TMPDIR, and no new symbolic links. If it must leave the sandbox, call bash again with outside_sandbox: true and a short reason; the user is asked first.]\n";
const BG_HINT =
	"\n[This background command ran in the sandbox: no network, no Fishcut daemon, no files outside the project but installed tools and skills, no writes outside the project and $TMPDIR, and no new symbolic links. If it must leave the sandbox, call bash_background again with outside_sandbox: true and a short reason; the user is asked first.]\n";
const STOPPED =
	/operation not permitted|permission denied|sandbox_apply|could not resolve host|\bEPERM\b|nodename nor servname|name resolution/i;

/**
 * The shell of one turn. The first command prepares a private folder and tries the policy; `end` stops what is left
 * and removes the folder.
 */
export class AgentShell {
	readonly #base = createLocalBashOperations({ shellPath: SHELL });
	readonly #started = Date.now();
	#run: { folder: string; policy: SandboxPolicy } | undefined;
	#ready: Promise<boolean> | undefined;
	/** Shells started outside the sandbox and what they left running. */
	readonly #outside = new Map<number, ProcessRow[]>();

	constructor(
		private readonly options: {
			readonly scope: PermissionScope;
			readonly dataDir: string;
			readonly socketPath?: string | undefined;
			/** Another program than `/usr/bin/sandbox-exec` (tests). */
			readonly program?: string | undefined;
			readonly door?: ShellDoor | undefined;
		},
	) {}

	/** The environment of a command (`shellEnv`), with the turn's own `fishcut` before every other one. */
	#env(where: Parameters<typeof shellEnv>[1]): NodeJS.ProcessEnv {
		const env = shellEnv(process.env, where);
		const { door } = this.options;
		return door
			? {
					...env,
					PATH: [door.bin, env.PATH].join(delimiter),
					[DOOR_ENV]: door.socket,
				}
			: env;
	}

	/** Whether a command can run in the sandbox: it starts, it refuses, and its processes can be told apart. */
	ready(): Promise<boolean> {
		this.#ready ??= this.#prepare().catch(() => false);
		return this.#ready;
	}

	get #program(): string {
		return this.options.program ?? SANDBOX_PROGRAM;
	}

	async #prepare(): Promise<boolean> {
		if (process.platform !== "darwin" || !existsSync(this.#program))
			return false;
		const folder = realpathSync.native(
			mkdtempSync(join(tmpdir(), "fishcut-agent-")),
		);
		const file = () => join(folder, crypto.randomUUID());
		const marks = { open: file(), shut: file() };
		for (const mark of Object.values(marks)) writeFileSync(mark, "");
		const temp = join(folder, "tmp");
		mkdirSync(temp);
		const policy = sandboxPolicy(this.options.scope, {
			temp,
			marks,
			door: this.options.door,
		});
		this.#run = { folder, policy };
		const [open, shut] = [word(marks.open), word(marks.shut)];
		const [program = "", ...args] = sandboxed(
			this.#program,
			policy,
			`: < ${open} && ! : < ${shut} && ! : > ${open} && : > "$TMPDIR/.ready" && echo ready && exec /bin/sleep 20`,
		);
		const probe = spawn(program, args, {
			cwd: temp,
			env: shellEnv(process.env, { temp }),
			stdio: ["ignore", "pipe", "ignore"],
		});
		try {
			const ready = await new Promise<boolean>((resolve) => {
				const late = setTimeout(() => resolve(false), 10_000);
				const settle = (value: boolean) => {
					clearTimeout(late);
					resolve(value);
				};
				probe.once("error", () => settle(false));
				probe.once("exit", () => settle(false));
				probe.stdout.once("data", (data) =>
					settle(String(data).trim() === "ready"),
				);
			});
			return (
				ready &&
				probe.pid !== undefined &&
				runsUnder(probe.pid, marks) &&
				!runsUnder(process.pid, marks)
			);
		} finally {
			probe.kill("SIGKILL");
		}
	}

	/** Runs a command where the permit says. Pi's own backend reads the output and keeps the time limit. */
	operations(where: "sandbox" | "outside"): BashOperations {
		return where === "sandbox" ? this.#inside() : this.#freely();
	}

	/**
	 * How a command is started by somebody else than Pi's `bash` (`bash_background`, Claude Code), with the same sandbox,
	 * protected places and filtered env.
	 */
	async backgroundLaunch(
		where: "sandbox" | "outside",
		command: string,
		cwd?: string,
	): Promise<BackgroundShellLaunch> {
		if (where === "sandbox") {
			const run = (await this.ready()) ? this.#run : undefined;
			if (!run) throw new Error("The sandbox could not be started.");
			const { project } = run.policy;
			const policy = {
				...run.policy,
				...(project ? { guarded: guardedPlaces(project) } : {}),
			};
			const [program = "", ...args] = sandboxed(this.#program, policy, command);
			const effectiveCwd =
				project && cwd && within(project, realTarget(cwd))
					? realTarget(cwd)
					: (policy.project ?? policy.temp);
			return {
				program,
				args,
				cwd: effectiveCwd,
				env: this.#env({ temp: policy.temp }),
				onFailureOutput: (output) =>
					STOPPED.test(output) ? BG_HINT : undefined,
			};
		}
		const effectiveCwd =
			cwd ?? this.options.scope.project ?? this.options.scope.cwd;
		return {
			program: SHELL,
			args: [...SHELL_ARGS, command],
			cwd: effectiveCwd,
			env: this.#env({
				dataDir: this.options.dataDir,
				socketPath: this.options.socketPath,
			}),
		};
	}

	/**
	 * Records an approved process, or a process group, started outside the sandbox, so that a person who stops the turn
	 * ends its family too.
	 */
	trackOutsidePid(pid: number): void {
		if (pid > 0) this.#outside.set(pid, family(pid));
	}

	#inside(): BashOperations {
		return {
			exec: async (command, cwd, options) => {
				const run = (await this.ready()) ? this.#run : undefined;
				if (!run) throw new Error("The sandbox could not be started.");
				const { project } = run.policy;
				// Looked up for each command: a person or an approved command may have made a link meanwhile.
				const policy = {
					...run.policy,
					...(project ? { guarded: guardedPlaces(project) } : {}),
				};
				const runCwd =
					project && cwd && within(project, realTarget(cwd))
						? realTarget(cwd)
						: (policy.project ?? policy.temp);
				let tail = "";
				const result = await this.#base.exec(
					`exec ${sandboxed(this.#program, policy, command).map(word).join(" ")}`,
					runCwd,
					{
						...options,
						env: shellEnv(process.env, { temp: policy.temp }),
						onData: (data) => {
							tail = `${tail}${data}`.slice(-4000);
							options.onData(data);
						},
					},
				);
				if (result.exitCode !== 0 && STOPPED.test(tail))
					options.onData(Buffer.from(HINT));
				return result;
			},
		};
	}

	#freely(): BashOperations {
		return {
			exec: async (command, cwd, options) => {
				const folder = mkdtempSync(join(tmpdir(), "fishcut-agent-pid-"));
				const file = join(folder, "pid");
				const leader = () => {
					try {
						return Number(readFileSync(file, "utf8")) || undefined;
					} catch {
						return undefined;
					}
				};
				// Before Pi's own listener: it ends the shell's group, and what left the group loses its parent then.
				const stop = () => {
					const pid = leader();
					if (pid) for (const row of family(pid)) kill(row.pid, "SIGKILL");
				};
				options.signal?.addEventListener("abort", stop, { once: true });
				try {
					return await this.#base.exec(
						`echo $$ > ${word(file)}; exec ${[SHELL, ...SHELL_ARGS, command].map(word).join(" ")}`,
						cwd,
						{
							...options,
							env: shellEnv(process.env, {
								dataDir: this.options.dataDir,
								socketPath: this.options.socketPath,
							}),
						},
					);
				} finally {
					options.signal?.removeEventListener("abort", stop);
					const pid = leader();
					if (pid) this.#outside.set(pid, family(pid));
					rmSync(folder, { recursive: true, force: true });
				}
			},
		};
	}

	/**
	 * The turn is over. Nothing of the sandbox outlives it. What an approved command left running stays, unless a person
	 * stopped the turn.
	 */
	end(stopped: boolean): void {
		if (stopped) {
			const rows = new Map(processes().map((row) => [row.pid, row.started]));
			for (const left of this.#outside.values())
				for (const { pid, started } of left)
					if (rows.get(pid) === started) kill(pid, "SIGKILL");
		}
		if (!this.#run) return;
		const { folder, policy } = this.#run;
		this.#run = undefined;
		endSandboxed(policy.marks, this.#started);
		try {
			// Emptied by the sandbox's own rules: a protected file that a command moved here stays instead of being deleted.
			const [program = "", ...args] = sandboxed(
				this.#program,
				policy,
				'exec /usr/bin/find "$TMPDIR" -mindepth 1 -delete',
			);
			spawnSync(program, args, {
				cwd: policy.temp,
				env: shellEnv(process.env, { temp: policy.temp }),
				stdio: "ignore",
				timeout: 60_000,
			});
			if (readdirSync(policy.temp).length)
				console.error("agent temp folder kept: it holds protected files", {
					folder: policy.temp,
				});
			else rmSync(folder, { recursive: true, force: true });
		} catch (error) {
			// a file a command made undeletable stays in the system's temp folder; the turn ends all the same
			console.error("agent temp folder could not be removed", {
				error: safeDiagnostic(error),
			});
		}
	}
}
