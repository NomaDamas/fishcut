"use strict";
// The terminal command (#2239, #2347): the app menu's install and removal of `fishcut` on the shell's PATH. main.cjs shows
// the dialogs and calls this file; this file decides and does the filesystem work (test/terminal-command.test.ts).
//
// The command is a symlink <folder>/fishcut -> <fishcut.app>/Contents/Resources/fishcut/bin/fishcut, the launcher
// stage.ts puts in the program folder (apps/desktop/terminal/fishcut). Like VS Code's "Install 'code' command in PATH"
// (src/vs/platform/native/electron-main/nativeHostMainService.ts) and Zed's `cli: install`
// (crates/install_cli/src/install_cli_binary.rs) it is a link, so an app update that replaces the app at the same path
// keeps it working. The folder (#2347):
//   - a person-owned folder that the login shell already has on its PATH: `~/.local/bin`, or else `~/bin`. No password.
//     The app gets launchd's PATH, so the login shell's PATH is read (`$SHELL -l -i -c`, with a time limit). Other
//     folders on that PATH (another tool's `~/.kimi-code/bin`, a per-shell fnm folder) are not used, a Homebrew folder
//     is never used (brew installs there later), and no shell startup file is edited.
//   - else /usr/local/bin as before: the link is tried as the person, then macOS asks for an administrator password with
//     `osascript ... with administrator privileges` after a dialog that says so.
//     `do shell script` answers a syntax error (-2740) only in a shell left over from an earlier macOS login session; from
//     the app it works. A native helper stood here for that reason once and could not install or remove anything (#2994).
// It differs from both apps in two ways:
//   - it never replaces or removes a `fishcut` that is not its own (VS Code runs `ln -sf`, Zed removes the file first).
//     Its own is a symlink whose target ends in `.app/Contents/Resources/fishcut/bin/fishcut`, wherever that app is and
//     even if the app is gone, so a link to a moved or deleted copy is replaced and removed. A link to a checkout's
//     `./fishcut`, a file, or a folder is refused and the answer says what is there. A `fishcut` that is not ours and is
//     found on the PATH before the folder (a Homebrew install) stops the install too: ours would never run.
//   - paths reach the administrator command as osascript arguments (`quoted form of item N of argv`), never inside
//     the script text, so spaces and quotes in a path cannot change the command.
// The app must sit on the disk: a link into a mounted DMG (/Volumes/...) or the randomized copy macOS runs a quarantined
// app from (/AppTranslocation/...) breaks when that goes away, so the install says to move the app first.
// Removal looks in every folder of the login PATH, in `~/.local/bin`, `~/bin` and /usr/local/bin (where #2239 put it) and
// removes only our links.
const { execFile, spawn } = require("node:child_process");
const {
	accessSync,
	constants,
	existsSync,
	lstatSync,
	mkdirSync,
	readlinkSync,
	realpathSync,
	statSync,
	symlinkSync,
	unlinkSync,
} = require("node:fs");
const { homedir, userInfo } = require("node:os");
const { dirname, isAbsolute, join, resolve } = require("node:path");
const { PROGRAM_DIR, TERMINAL_LAUNCHER } = require("./program.cjs");

const COMMAND_NAME = "fishcut";
/** The folder for the administrator case (#2239): macOS puts it on PATH for everyone (/etc/paths); Apple Silicon Macs often have no such folder until an admin makes it. */
const TARGET_DIR = "/usr/local/bin";
/** The person-owned folders the command may go to (relative to the home): the first of them on the login shell's PATH wins. */
const USER_BIN_DIRS = [".local/bin", "bin"];
/** The longest the login shell may take to answer with its PATH. */
const LOGIN_PATH_TIMEOUT_MS = 5000;
/** Printed by the login shell around its PATH, so what the shell's startup files print is not mistaken for it. */
const PATH_MARK = "__FISHCUT_PATH__";
const PATH_END = "__FISHCUT_END__";
/** One program with fixed quoting that sh, zsh, bash and fish all run the same (no shell syntax of its own). */
const PATH_SCRIPT = `/usr/bin/awk 'BEGIN{printf "${PATH_MARK}%s${PATH_END}\\n", ENVIRON["PATH"]}'`;
const OSASCRIPT = "/usr/bin/osascript";

/** The launcher's path in any fishcut.app (an app of any name, anywhere): what makes a link ours. */
const OUR_LINK = new RegExp(
	`/[^/]+\\.app/Contents/Resources/${PROGRAM_DIR}/${TERMINAL_LAUNCHER}$`,
);

/** True when `path` is an absolute path to a fishcut.app's launcher; the app may be gone. */
function isOurLauncher(path) {
	return isAbsolute(path) && OUR_LINK.test(path);
}

/**
 * What is at `target`: `{kind: "absent"}`, `{kind: "ours", to}` (a symlink to a fishcut.app's launcher; `to` is its
 * absolute target, whether or not it exists), or `{kind: "other", what}` (anything else, with a short description for the
 * person). Errors other than "not there" are thrown.
 */
function inspectTarget(target) {
	let stat;
	try {
		stat = lstatSync(target);
	} catch (error) {
		if (error.code === "ENOENT") return { kind: "absent" };
		throw error;
	}
	if (!stat.isSymbolicLink())
		return { kind: "other", what: stat.isDirectory() ? "폴더" : "파일" };
	const link = readlinkSync(target);
	const to = isAbsolute(link) ? link : resolve(dirname(target), link);
	return isOurLauncher(to)
		? { kind: "ours", to }
		: { kind: "other", what: `${link}를 가리키는 링크` };
}

/** True when the shell would run `path`: a file (or a link to one) the person can execute. */
function runs(path) {
	try {
		if (!statSync(path).isFile()) return false;
		accessSync(path, constants.X_OK);
		return true;
	} catch {
		return false;
	}
}

/** `inspectTarget` for a folder the PATH names, which may be a file or unreadable: what cannot be looked at is absent. */
function peekTarget(target) {
	try {
		return inspectTarget(target);
	} catch {
		return { kind: "absent" };
	}
}

/** Why this launcher cannot be linked to, or undefined: missing, or on a volume or translocated copy that goes away. */
function launcherProblem(launcher, exists = existsSync, real = realpathSync) {
	if (!exists(launcher))
		return `앱 안에 터미널 명령 파일이 없습니다(${launcher}). 앱을 다시 설치하세요.`;
	let resolved = launcher;
	try {
		resolved = real(launcher);
	} catch {}
	for (const path of [launcher, resolved])
		if (path.includes("/AppTranslocation/") || path.startsWith("/Volumes/"))
			return "앱이 디스크 이미지나 임시 위치에서 실행 중입니다. 앱을 응용 프로그램 폴더로 옮겨 다시 연 뒤 설치하세요.";
	return undefined;
}

/** The login shell the account database names, or undefined. */
function accountShell() {
	try {
		return userInfo().shell ?? undefined;
	} catch {
		return undefined;
	}
}

/** The PATH of a shell's output: the text between the last pair of marks as absolute folders (no duplicates), or null. */
function parseLoginPath(output) {
	let value;
	for (const match of String(output).matchAll(
		new RegExp(`${PATH_MARK}(.*?)${PATH_END}`, "g"),
	))
		value = match[1];
	if (value === undefined) return null;
	const dirs = [...new Set(value.split(":").filter((d) => isAbsolute(d)))];
	return dirs.length > 0 ? dirs : null;
}

/**
 * The PATH of the person's login shell: `$SHELL -l -i -c <program that prints $PATH between marks>`, the PATH a Terminal
 * window starts with (an app gets launchd's). Resolves the folders in order, or null when the shell cannot answer in
 * `timeoutMs` (the shell and the processes its startup files started are killed). Never rejects. What the startup
 * files print is ignored; the shell gets no input.
 */
function readLoginPath({
	shell = process.env.SHELL,
	timeoutMs = LOGIN_PATH_TIMEOUT_MS,
	env = process.env,
	spawnShell = spawn,
} = {}) {
	return new Promise((resolveRead) => {
		let child;
		let output = "";
		let finished = false;
		let timer;
		const finish = (value) => {
			if (finished) return;
			finished = true;
			clearTimeout(timer);
			resolveRead(value);
		};
		const bin = [shell, accountShell(), "/bin/zsh"].find(
			(candidate) =>
				candidate && isAbsolute(candidate) && existsSync(candidate),
		);
		try {
			child = spawnShell(bin, ["-l", "-i", "-c", PATH_SCRIPT], {
				stdio: ["ignore", "pipe", "ignore"],
				detached: true,
				env,
			});
		} catch {
			return finish(null);
		}
		const killAll = () => {
			try {
				process.kill(-child.pid, "SIGKILL");
			} catch {
				try {
					child.kill("SIGKILL");
				} catch {}
			}
		};
		// what the shell printed before the time ran out still counts
		timer = setTimeout(() => {
			killAll();
			finish(parseLoginPath(output));
		}, timeoutMs);
		child.on("error", () => finish(null));
		child.stdout.on("data", (chunk) => {
			if (output.length < 1 << 20) output += chunk;
		});
		// `close` waits for the pipe, which a background process of a startup file can hold open: after `exit` drain briefly
		child.on("exit", () => {
			setTimeout(() => {
				killAll();
				finish(parseLoginPath(output));
			}, 100);
		});
		child.on("close", () => finish(parseLoginPath(output)));
	});
}

/** The prefixes Homebrew owns on this Mac (brew installs `fishcut` there later, so the command never goes there). */
function homebrewPrefixes(env = process.env, exists = existsSync) {
	const found = [
		"/opt/homebrew",
		"/usr/local",
		"/home/linuxbrew/.linuxbrew",
	].filter(
		(prefix) =>
			exists(join(prefix, "Homebrew")) || exists(join(prefix, "bin/brew")),
	);
	if (env.HOMEBREW_PREFIX) found.push(env.HOMEBREW_PREFIX);
	return found;
}

function realOr(path) {
	try {
		return realpathSync(path);
	} catch {
		return path;
	}
}

/** True when `dir` is, or is under, a Homebrew prefix. */
function underHomebrew(dir, brewPrefixes) {
	const real = realOr(dir);
	return brewPrefixes.some((p) => {
		const prefix = realOr(p);
		return real === prefix || real.startsWith(`${prefix}/`);
	});
}

/** True when `dir` is a folder the person owns and can write, and no Homebrew prefix holds it. Never creates it. */
function personFolder(dir, uid, brewPrefixes) {
	try {
		const real = realpathSync(dir);
		if (underHomebrew(real, brewPrefixes)) return false;
		const stat = statSync(real);
		if (!stat.isDirectory() || (uid !== undefined && stat.uid !== uid))
			return false;
		accessSync(real, constants.W_OK | constants.X_OK);
		return true;
	} catch {
		return false;
	}
}

/**
 * Where to put the command, from the login shell's PATH `pathDirs` (null when it could not be read):
 * `{dir, noUserFolder}` - `dir` is the first of `~/.local/bin`, `~/bin` that is on the PATH and is a person folder, else
 * `fallbackDir` (`noUserFolder: true`, the administrator case) - or `{refused, path}` when a `fishcut` that is not ours
 * would run before it. A link of ours found earlier on the PATH than that folder is the place instead (one that points
 * at this launcher is already done; a link to another app is replaced where it is, as the administrator if the
 * folder needs it, because a new link behind it would never run).
 */
function planInstall({
	pathDirs,
	launcher,
	home,
	uid,
	brewPrefixes,
	fallbackDir,
}) {
	const dirs = pathDirs ?? [];
	const wanted = USER_BIN_DIRS.map((d) => realOr(join(home, d)));
	const chosen = dirs.find(
		(d) => wanted.includes(realOr(d)) && personFolder(d, uid, brewPrefixes),
	);
	const place = chosen ?? fallbackDir;
	const stop = dirs.findIndex((d) => realOr(d) === realOr(place));
	for (const dir of dirs.slice(0, stop === -1 ? dirs.length : stop)) {
		const path = join(dir, COMMAND_NAME);
		const found = peekTarget(path);
		// a link that looks like ours in a Homebrew folder is brew's (a cask's): not ours to replace, and it runs first
		if (found.kind === "ours" && !underHomebrew(dir, brewPrefixes))
			return { dir, noUserFolder: false };
		if (found.kind !== "absent" && runs(path))
			return { refused: true, path, what: found.what ?? "링크" };
	}
	return { dir: place, noUserFolder: chosen === undefined };
}

/**
 * The osascript run that does one change as the administrator: `{file, args}`, not run here. `op`: `install` (make the
 * folder, link), `replace` (our link only: remove it, link), `remove` (our link only). The script text is fixed; the
 * three paths are arguments, so they are quoted by AppleScript (`quoted form of`), not by us. `privileged: false` runs the
 * same script as the caller (tests run it on a temp folder).
 */
function adminCommand(op, { dir, launcher, target }, privileged = true) {
	const q = (n) => `quoted form of (item ${n} of argv)`;
	const shell = {
		install: `"/bin/mkdir -p " & ${q(1)} & " && /bin/ln -s " & ${q(2)} & " " & ${q(3)}`,
		replace: `"[ -L " & ${q(3)} & " ] && /bin/rm " & ${q(3)} & " && /bin/ln -s " & ${q(2)} & " " & ${q(3)}`,
		remove: `"[ -L " & ${q(3)} & " ] && /bin/rm " & ${q(3)}`,
	}[op];
	if (!shell) throw new Error(`unknown terminal command change: ${op}`);
	const lines = [
		"on run argv",
		`set command to ${shell}`,
		`do shell script command${privileged ? " with administrator privileges" : ""}`,
		"end run",
	];
	return {
		file: OSASCRIPT,
		args: [...lines.flatMap((l) => ["-e", l]), dir, launcher, target],
	};
}

/** Runs an osascript command; resolves `{code, stderr}` (code 0 on success). */
function runAdmin({ file, args }, run = execFile) {
	return new Promise((resolveRun) => {
		// no timeout: the person may leave the password window open; closing it ends osascript with error -128
		run(file, args, {}, (error, _stdout, stderr) =>
			resolveRun({
				code: error ? (typeof error.code === "number" ? error.code : 1) : 0,
				stderr: String(stderr ?? error?.message ?? ""),
			}),
		);
	});
}

/** The person closed the password prompt (osascript error -128). */
function userCanceled(stderr) {
	return /User canceled|\(-128\)/.test(stderr);
}

function permissionDenied(error) {
	return ["EACCES", "EPERM", "EROFS"].includes(error?.code);
}

/**
 * Makes the administrator change after the person agreed (`askAdmin()` resolves true) and answers the outcome:
 * `null` when it worked, else `{kind: "canceled"}` or `{kind: "failed", detail}`. `askAdmin({dir, noUserFolder})` shows the
 * dialog that says why a password is needed for `dir`.
 */
async function asAdministrator(op, paths, askAdmin, run, noUserFolder = false) {
	if (!(await askAdmin({ dir: paths.dir, noUserFolder })))
		return { kind: "canceled" };
	const { code, stderr } = await run(adminCommand(op, paths));
	if (code === 0) return null;
	if (userCanceled(stderr)) return { kind: "canceled" };
	return { kind: "failed", detail: stderr.trim() || `osascript exit ${code}` };
}

/**
 * Installs the command: `{kind}` `installed` | `replaced` (an older link of ours) | `already` | `refused` (`detail` says why;
 * something that is not ours is at the path or runs first on the PATH) | `canceled` | `failed`; `path` is the link.
 * `askAdmin({dir, noUserFolder})` asks the person before the administrator prompt. Without `dir` the folder comes from
 * `planInstall` over the login shell's PATH (`loginPath()`, the person's `home`, `uid`, `brewPrefixes`; `fallbackDir`
 * when no person folder is on it). With `dir` (tests give a temp folder) that folder is used as it is.
 */
async function installTerminalCommand({
	launcher,
	dir,
	askAdmin,
	run = execFile,
	loginPath = readLoginPath,
	home = homedir(),
	uid = process.getuid?.(),
	brewPrefixes = homebrewPrefixes(),
	fallbackDir = TARGET_DIR,
}) {
	const problem = launcherProblem(launcher);
	if (problem)
		return {
			kind: "refused",
			path: join(dir ?? fallbackDir, COMMAND_NAME),
			detail: problem,
		};
	let noUserFolder = false;
	if (dir === undefined) {
		const plan = planInstall({
			pathDirs: await loginPath(),
			launcher,
			home,
			uid,
			brewPrefixes,
			fallbackDir,
		});
		if (plan.refused)
			return {
				kind: "refused",
				path: plan.path,
				detail: `터미널에서 fishcut을 치면 ${plan.path}에 있는 fishcut 앱의 것이 아닌 ${plan.what}가 먼저 실행됩니다. 그 fishcut을 지우거나 바꾸지 않았고 터미널 명령도 설치하지 않았습니다.`,
			};
		({ dir, noUserFolder } = plan);
	}
	const path = join(dir, COMMAND_NAME);
	try {
		const found = inspectTarget(path);
		if (found.kind === "other")
			return {
				kind: "refused",
				path,
				detail: `${path}에 fishcut 앱의 것이 아닌 ${found.what}가 있습니다. 지우거나 바꾸지 않았습니다.`,
			};
		if (found.kind === "ours" && found.to === launcher)
			return { kind: "already", path };
		const replacing = found.kind === "ours";
		try {
			if (replacing) unlinkSync(path);
			mkdirSync(dir, { recursive: true });
			symlinkSync(launcher, path);
		} catch (error) {
			if (!permissionDenied(error) && error?.code !== "ENOENT") throw error;
			const now = inspectTarget(path);
			const op = now.kind === "ours" ? "replace" : "install";
			const failure = await asAdministrator(
				op,
				{ dir, launcher, target: path },
				askAdmin,
				(spec) => runAdmin(spec, run),
				noUserFolder,
			);
			if (failure) return { ...failure, path };
		}
		const after = inspectTarget(path);
		if (after.kind !== "ours" || after.to !== launcher)
			return {
				kind: "failed",
				path,
				detail: `${path}에 링크가 만들어지지 않았습니다.`,
			};
		return { kind: replacing ? "replaced" : "installed", path };
	} catch (error) {
		return { kind: "failed", path, detail: String(error?.message ?? error) };
	}
}

/** Removes the link at `path` if it is ours: `{kind: "removed"|"absent"|"other"|"canceled"|"failed", ...}`. */
async function removeLinkAt(dir, askAdmin, run) {
	const path = join(dir, COMMAND_NAME);
	try {
		const found = peekTarget(path);
		if (found.kind === "absent") return { kind: "absent", path };
		if (found.kind === "other")
			return { kind: "other", path, what: found.what };
		try {
			unlinkSync(path);
		} catch (error) {
			if (!permissionDenied(error)) throw error;
			const failure = await asAdministrator(
				"remove",
				{ dir, launcher: found.to, target: path },
				askAdmin,
				(spec) => runAdmin(spec, run),
			);
			if (failure) return { ...failure, path };
		}
		if (inspectTarget(path).kind !== "absent")
			return { kind: "failed", path, detail: `${path}가 그대로 있습니다.` };
		return { kind: "removed", path };
	} catch (error) {
		return { kind: "failed", path, detail: String(error?.message ?? error) };
	}
}

/**
 * Removes the command: `removed` (`path` is the first link, `paths` all of them) | `absent` | `refused` (only something
 * that is not ours is where the command would go) | `canceled` | `failed`. Only a link to a fishcut.app's launcher is
 * removed. Without `dir` it looks in every folder of the login shell's PATH, in `~/.local/bin`, `~/bin` and `fallbackDir`
 * (the PATH may have changed since the install, and #2239 put the link in /usr/local/bin); with `dir`, only there.
 */
async function removeTerminalCommand({
	dir,
	askAdmin,
	run = execFile,
	loginPath = readLoginPath,
	home = homedir(),
	brewPrefixes = homebrewPrefixes(),
	fallbackDir = TARGET_DIR,
}) {
	const dirs =
		dir !== undefined
			? [dir]
			: [
					...((await loginPath()) ?? []).filter(
						(d) => !underHomebrew(d, brewPrefixes),
					),
					...USER_BIN_DIRS.map((d) => join(home, d)),
					fallbackDir,
				];
	// a fishcut that is not ours blocks the removal's answer only where the command would go, not anywhere on the PATH
	const places = new Set(
		(dir !== undefined
			? [dir]
			: [...USER_BIN_DIRS.map((d) => join(home, d)), fallbackDir]
		).map(realOr),
	);
	const seen = new Set();
	const results = [];
	for (const each of dirs) {
		const real = realOr(each);
		if (seen.has(real)) continue;
		seen.add(real);
		const result = await removeLinkAt(each, askAdmin, run);
		if (result.kind === "other" && !places.has(real)) continue;
		if (result.kind !== "absent") results.push(result);
	}
	const removed = results
		.filter((r) => r.kind === "removed")
		.map((r) => r.path);
	const stuck = results.filter(
		(r) => r.kind === "canceled" || r.kind === "failed",
	);
	const others = results.filter((r) => r.kind === "other");
	if (stuck.length > 0) {
		if (removed.length === 0 && stuck.every((r) => r.kind === "canceled"))
			return { kind: "canceled", path: stuck[0].path };
		const left = stuck.map((r) => r.detail ?? `${r.path}를 지우지 않았습니다.`);
		return {
			kind: "failed",
			path: stuck[0].path,
			detail:
				removed.length > 0
					? `${removed.join(", ")}를 지웠지만 남은 링크가 있습니다. ${left.join(" ")}`
					: left.join(" "),
		};
	}
	if (removed.length > 0)
		return { kind: "removed", path: removed[0], paths: removed };
	if (others.length > 0)
		return {
			kind: "refused",
			path: others[0].path,
			detail: `${others[0].path}에 fishcut 앱의 것이 아닌 ${others[0].what}가 있어 지우지 않았습니다.`,
		};
	return {
		kind: "absent",
		path: join(dir ?? fallbackDir, COMMAND_NAME),
		detail:
			dir === undefined
				? "로그인 셸의 PATH 폴더와 ~/.local/bin, ~/bin, /usr/local/bin에 이 앱의 터미널 명령이 없습니다."
				: undefined,
	};
}

/** The dialog before the administrator prompt. 계속 is the first button. */
function elevationDialog(op, dir = TARGET_DIR, { noUserFolder = false } = {}) {
	const what = op === "remove" ? "터미널 명령을 제거" : "터미널 명령을 설치";
	const why = noUserFolder
		? "로그인 셸의 PATH에서 암호 없이 쓸 수 있는 폴더(~/.local/bin, ~/bin)를 찾지 못했습니다. "
		: "";
	return {
		type: "question",
		buttons: ["계속", "취소"],
		defaultId: 0,
		cancelId: 1,
		message: `${what}하려면 관리자 암호가 필요합니다`,
		detail: `${why}${dir} 폴더는 관리자만 고칠 수 있습니다. 계속하면 macOS가 관리자 암호를 묻습니다.`,
	};
}

const DONE = { type: "info", buttons: ["확인"], defaultId: 0 };
const FAIL = { type: "error", buttons: ["확인"], defaultId: 0 };

/** The dialog that answers an outcome, or null when the person canceled and needs no answer. */
function outcomeDialog(op, outcome) {
	const { kind, path, paths, detail } = outcome;
	if (kind === "canceled") return null;
	if (kind === "refused")
		return {
			...FAIL,
			message:
				op === "remove"
					? "터미널 명령을 제거하지 않았습니다"
					: "터미널 명령을 설치하지 않았습니다",
			detail,
		};
	if (kind === "failed")
		return {
			...FAIL,
			message:
				op === "remove"
					? "터미널 명령을 제거하지 못했습니다"
					: "터미널 명령을 설치하지 못했습니다",
			detail,
		};
	if (kind === "absent")
		return {
			...DONE,
			message: "제거할 터미널 명령이 없습니다",
			detail: detail ?? `${path}에 fishcut 명령이 없습니다.`,
		};
	if (kind === "removed")
		return {
			...DONE,
			message: "터미널 명령을 제거했습니다",
			detail:
				paths && paths.length > 1
					? `${paths.join(", ")}를 지웠습니다. 앱과 데이터 폴더는 그대로입니다.`
					: `${path}를 지웠습니다. 앱과 데이터 폴더는 그대로입니다.`,
		};
	return {
		...DONE,
		message:
			kind === "already"
				? "터미널 명령이 이미 설치되어 있습니다"
				: "터미널 명령을 설치했습니다",
		detail: `${path}가 이 앱의 명령을 가리킵니다. 새 터미널 창에서 fishcut을 치면 앱의 CLI가 열리고, 인자 없이 치면 AI 작업실과 같은 대화가 시작됩니다. 앱을 다른 곳으로 옮기면 이 메뉴로 다시 설치하세요.`,
	};
}

module.exports = {
	COMMAND_NAME,
	TARGET_DIR,
	USER_BIN_DIRS,
	adminCommand,
	elevationDialog,
	homebrewPrefixes,
	inspectTarget,
	installTerminalCommand,
	isOurLauncher,
	launcherProblem,
	outcomeDialog,
	parseLoginPath,
	planInstall,
	readLoginPath,
	removeTerminalCommand,
	runAdmin,
	userCanceled,
};
