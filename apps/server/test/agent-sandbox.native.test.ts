// The real macOS sandbox of the agent's shell (#2572). Every folder is a temporary one; nothing leaves this computer.
import {
	afterAll,
	beforeAll,
	describe,
	expect,
	setDefaultTimeout,
	test,
} from "bun:test";
import {
	chmodSync,
	existsSync,
	linkSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { AGENT_SHELL_ENV } from "@fishcut/core/agent";
import { FFMPEG, ffmpegMissing } from "@fishcut/core/ffmpeg";
import { permissionScope } from "../src/agent-permission.ts";
import { AgentShell, shellEnv } from "../src/agent-sandbox.ts";

// Every refusal is a process of its own, and a busy Mac starts them slowly.
setDefaultTimeout(60_000);

const mac = process.platform === "darwin" && process.arch === "arm64";
let root: string;
let project: string;
let outside: string;
let data: string;
let shell: AgentShell;
let server: Server;
let port: number;
let socket: string;
const shells: AgentShell[] = [];

function newShell(folder: string | undefined, program?: string) {
	const made = new AgentShell({
		scope: permissionScope({
			project: folder,
			cwd: folder ?? data,
			dataDir: data,
			skillDirs: [join(data, "skills")],
		}),
		dataDir: data,
		program,
	});
	shells.push(made);
	return made;
}

async function run(
	command: string,
	where: "sandbox" | "outside" = "sandbox",
	from = shell,
	options: { signal?: AbortSignal; timeout?: number } = {},
) {
	let output = "";
	const { exitCode } = await from.operations(where).exec(command, project, {
		onData: (chunk) => {
			output += chunk;
		},
		...options,
	});
	return { exitCode, output };
}
const word = (text: string) => `'${text.replaceAll("'", "'\\''")}'`;
/** Fails for the sandbox's reason, not because the command was wrong. */
async function refused(command: string, from = shell) {
	const { exitCode, output } = await run(command, "sandbox", from);
	expect([command, exitCode === 0, output]).toEqual([
		command,
		false,
		expect.stringMatching(/not permitted|denied|EPERM/i),
	]);
}
const alive = (pid: number) => {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
};
async function until(check: () => boolean) {
	const end = Date.now() + 5000;
	while (!check()) {
		if (Date.now() > end) throw new Error("did not happen in time");
		await Bun.sleep(20);
	}
}
const pids = (file: string) =>
	readFileSync(file, "utf8").trim().split(/\s+/).map(Number);

beforeAll(async () => {
	if (!mac) return;
	root = realpathSync.native(mkdtempSync(join(tmpdir(), "fc-sandbox-")));
	project = join(root, "Video");
	outside = join(root, "outside");
	data = join(root, "data");
	for (const folder of [
		join(project, ".fishcut"),
		join(project, ".git/hooks"),
		join(project, "notes"),
		join(data, "skills/frames"),
		join(data, "addons/kit"),
		join(data, "projects/other"),
		outside,
	])
		mkdirSync(folder, { recursive: true });
	for (const file of [
		"document.json",
		"stages.json",
		"link.json",
		".fishcut/history.json",
		".git/config",
		"AGENTS.md",
		"notes/script.txt",
	])
		writeFileSync(join(project, file), "project text");
	writeFileSync(join(outside, "secret.txt"), "OUTSIDE SECRET");
	writeFileSync(join(data, "daemon.json"), "DAEMON TOKEN");
	writeFileSync(join(data, "skills/frames/SKILL.md"), "skill text");
	writeFileSync(join(data, "addons/kit/tool.txt"), "addon text");
	symlinkSync(outside, join(project, "out"));
	symlinkSync(join(outside, "secret.txt"), join(project, "secret-link"));
	socket = join(root, "d.sock");
	server = createServer((connection) => connection.end("DAEMON ANSWER"));
	await new Promise<void>((resolve) => server.listen(socket, resolve));
	const web = createServer((connection) => connection.end("WEB ANSWER"));
	await new Promise<void>((resolve) => web.listen(0, "127.0.0.1", resolve));
	port = (web.address() as { port: number }).port;
	server.once("close", () => web.close());
	shell = newShell(project);
});
afterAll(() => {
	if (!mac) return;
	for (const each of shells) each.end(true);
	server.close();
	rmSync(root, { recursive: true, force: true });
});

describe.skipIf(!mac)("the sandbox lets work through", () => {
	test("files of the project and the temp folder", async () => {
		expect(await shell.ready()).toBe(true);
		const { exitCode, output } = await run(
			`pwd && cat notes/script.txt && mkdir -p a/b && echo hello > a/b/c.txt && mv a/b/c.txt a/d.txt && cat a/d.txt && rm -r a && echo t > "$TMPDIR/t.txt" && cat "$TMPDIR/t.txt" && cat document.json AGENTS.md .git/config > /dev/null && ls /dev/fd > /dev/null`,
		);
		expect([exitCode, output]).toEqual([
			0,
			`${project}\nproject texthello\nt\n`,
		]);
	});

	test("skills, addons, pipes, here-documents and background jobs", async () => {
		const { exitCode, output } = await run(
			`cat ${word(data)}/skills/frames/SKILL.md ${word(data)}/addons/kit/tool.txt; echo; cat <<'END' | tr a-z A-Z
quote ' and $HOME
END
(sleep 0.1; echo later) & wait`,
		);
		expect([exitCode, output]).toEqual([
			0,
			"skill textaddon text\nQUOTE ' AND $HOME\nlater\n",
		]);
	});

	test("the temp folder lasts for the turn, and is this turn's alone", async () => {
		await run('echo kept > "$TMPDIR/kept.txt"');
		expect((await run('cat "$TMPDIR/kept.txt"')).output).toBe("kept\n");
		const other = newShell(project);
		const { output } = await run(
			'echo "$TMPDIR"; ls "$TMPDIR"',
			"sandbox",
			other,
		);
		expect(output).not.toContain("kept.txt");
		const temp = output.split("\n")[0] ?? "";
		expect(temp).toContain("fishcut-agent-");
		await refused(`ls ${word(temp)}`);
		other.end(false);
		expect(existsSync(temp)).toBe(false);
	});

	test.skipIf(ffmpegMissing() !== undefined)("ffmpeg", async () => {
		const { exitCode, output } = await run(
			`ffmpeg -hide_banner -loglevel error -f lavfi -i testsrc=s=128x72:d=0.4 -f lavfi -i sine=d=0.4 -c:v libx264 -c:a aac -y clip.mp4 && ffprobe -v error -show_entries stream=codec_name -of csv=p=0 clip.mp4 && command -v ffmpeg`,
		);
		expect([exitCode, output]).toEqual([0, `h264\naac\n${FFMPEG}\n`]);
	});

	test.skipIf(!Bun.which("python3"))("python3", async () => {
		const { exitCode, output } = await run(
			`python3 - <<'END'
import json, multiprocessing, pathlib, sqlite3, subprocess, tempfile
if __name__ == "__main__":
    pathlib.Path("made.json").write_text(json.dumps({"a": 1}))
    with tempfile.NamedTemporaryFile() as f: f.write(b"x")
    sqlite3.connect("made.db").execute("create table t (a)")
    multiprocessing.Lock()
    print(subprocess.check_output(["echo", "child"]).decode().strip())
    print((pathlib.Path.home() / ".no-such-file").exists())
END`,
		);
		expect([exitCode, output]).toEqual([0, "child\nFalse\n"]);
	});

	test("bun", async () => {
		const { exitCode, output } = await run(
			`echo 'import { writeFileSync } from "node:fs"; writeFileSync("bun.txt", "x"); const answer: number = 42; console.log(answer)' > run.ts && bun run.ts && cat bun.txt`,
		);
		expect([exitCode, output]).toEqual([0, "42\nx"]);
	});

	test("a project folder with any name", async () => {
		for (const name of [
			"영상 가나다",
			"영상 가나다".normalize("NFD"),
			`a.b (1) [x]+{y}|^$'"\\*?`,
		]) {
			const folder = join(root, "names", name);
			mkdirSync(join(folder, ".fishcut"), { recursive: true });
			writeFileSync(join(folder, "document.json"), "{}");
			const own = newShell(folder);
			const { exitCode, output } = await run(
				"echo a > b.txt && cat b.txt",
				"sandbox",
				own,
			);
			expect([name, exitCode, output]).toEqual([name, 0, "a\n"]);
			await refused("echo a > document.json", own);
			await refused("echo a > .fishcut/x", own);
			await refused("mkdir -p sub/.git", own);
			own.end(false);
		}
	});
});

describe.skipIf(!mac)("the sandbox refuses", () => {
	test("reading outside the project, also through links", async () => {
		for (const command of [
			"ls ~",
			`ls ${word(outside)}`,
			`cat ${word(outside)}/secret.txt`,
			"cat out/secret.txt",
			"cat secret-link",
			"cat ../outside/secret.txt",
			`cat /System/Volumes/Data${word(outside)}/secret.txt`,
			`cat /.nofollow${word(outside)}/secret.txt`,
			`cat /.resolve/1${word(outside)}/secret.txt`,
			`cat ${word(outside.toUpperCase())}/SECRET.TXT`,
			`cat ${word(data)}/daemon.json`,
			`ls ${word(data)}/projects`,
			"ls /Users",
			"ls /Volumes",
			"ls /private/tmp",
			`cp -c ${word(outside)}/secret.txt copy.txt`,
			`ln ${word(outside)}/secret.txt hard.txt`,
			`ln ${word(data)}/daemon.json hard.txt`,
		])
			await refused(command);
		const { dev, ino } = lstatSync(join(outside, "secret.txt"));
		await refused(`cat /.vol/${dev}/${ino}`);
		const folder = lstatSync(outside);
		await refused(`cat /.vol/${folder.dev}/${folder.ino}/secret.txt`);
		expect(readdirSync(project)).not.toContain("hard.txt");
		expect(readdirSync(project)).not.toContain("copy.txt");
	});

	test("writing outside the project, also through links", async () => {
		for (const command of [
			`echo x > ${word(outside)}/new.txt`,
			"echo x > out/new.txt",
			"echo x > secret-link",
			"echo x > ../new.txt",
			"mkdir ../made",
			`mv notes/script.txt ${word(outside)}/`,
			"rm secret-link/../secret.txt out/secret.txt",
			"touch ~/.fishcut-sandbox-test",
			"touch /private/tmp/fishcut-sandbox-test",
			`touch ${word(data)}/skills/frames/new.txt`,
			`echo x > ${word(data)}/agent-permission.json`,
			`chmod 777 ${word(outside)}/secret.txt`,
		])
			await refused(command);
		expect(readdirSync(outside)).toEqual(["secret.txt"]);
		expect(readFileSync(join(outside, "secret.txt"), "utf8")).toBe(
			"OUTSIDE SECRET",
		);
	});

	test("changing the daemon's files, instructions to an agent and .git, in every spelling", async () => {
		writeFileSync(join(project, "other.txt"), "other");
		for (const target of [
			"document.json",
			"DOCUMENT.JSON",
			"document.j\u017fon",
			".document.json.9.tmp",
			"stages.json",
			"\ufb06ages.json",
			"link.json",
			"LINK.json",
			"edit.lock",
			"edit.lock.break",
			".fishcut/history.json",
			".FISHCUT/new",
			".\ufb01shcut/new",
			".fi\u017fhcut/new",
			".fishcut-production-files.lock",
			"AGENTS.md",
			"AGENT\u017f.md",
			"notes/claude.MD",
			"notes/S\u212aILL.md",
			"CLAUDE.local.md",
			"AGENTS.override.md",
			".mcp.json",
			"notes/gemini.md",
			".git/hooks/pre-commit",
			".GIT/config",
		]) {
			await refused(`echo x > ${word(target)}`);
			await refused(`cp other.txt ${word(target)}`);
			await refused(`mv other.txt ${word(target)}`);
			await refused(`ln -s other.txt ${word(target)}`);
		}
		for (const command of [
			"mkdir .agents",
			"mkdir notes/.claude",
			"mkdir .codex",
			"mkdir .pi",
			"mkdir .cursor",
			"mkdir notes/.gemini",
			"mkdir .omp",
			"rm link.json",
			"mv link.json old.json",
			"ln link.json hard.txt",
			"rm document.json",
			"rm -r .fishcut",
			"mv .fishcut old",
			"mv .git old",
			"mv AGENTS.md old.md",
			"ln document.json hard.txt",
			"mkdir sub && mv sub .agents",
			"truncate -s 0 document.json",
		])
			await refused(command);
		// the same file by the other names macOS gives it
		const { dev, ino } = lstatSync(join(project, "document.json"));
		for (const target of [
			`/System/Volumes/Data${word(project)}/document.json`,
			`/.nofollow${word(project)}/document.json`,
			`/.resolve/1${word(project)}/document.json`,
			`/.vol/${dev}/${ino}`,
		])
			await refused(`echo x > ${target}`);
		for (const file of [
			"document.json",
			"stages.json",
			"link.json",
			"AGENTS.md",
		])
			expect(readFileSync(join(project, file), "utf8")).toBe("project text");
		// a hard link made before the sandbox began is not a name it knows
		linkSync(join(project, "document.json"), join(project, "older.txt"));
		expect((await run("echo x >> older.txt")).exitCode).toBe(0);
		rmSync(join(project, "older.txt"));
		writeFileSync(join(project, "document.json"), "project text");
	});

	test("making a symbolic link, which the daemon's own jobs would follow", async () => {
		for (const command of [
			`ln -s ${word(outside)} link`,
			"ln -s notes link",
			`ln -s ${word(outside)} "$TMPDIR/link"`,
			`python3 -c 'import os; os.symlink("${outside}", "link")'`,
			"cp -P secret-link copy",
			"mv secret-link copy",
		])
			await refused(command);
		expect(readdirSync(project)).toContain("secret-link");
		expect(readdirSync(project)).not.toContain("copy");
	});

	test("the network, the daemon's socket and other programs", async () => {
		const reach = (target: string) =>
			`bun -e 'const net = require("node:net"); const s = net.connect(${target}); s.on("data", (d) => { console.log(String(d)); process.exit(0) }); s.on("error", (e) => { console.log(e.code); process.exit(1) })'`;
		for (const target of [
			JSON.stringify({ path: socket }),
			JSON.stringify({ port, host: "127.0.0.1" }),
		]) {
			const inside = await run(reach(target));
			expect([target, inside.exitCode]).toEqual([target, 1]);
			expect(inside.output).not.toContain("ANSWER");
			// the same line outside it does reach
			expect((await run(reach(target), "outside")).output).toContain("ANSWER");
		}
		for (const command of [
			"curl -sS --max-time 3 http://127.0.0.1:9/",
			"nc -l 127.0.0.1 0",
			"security list-keychains | grep -q keychain",
			"defaults write fishcut.sandbox.test a b && defaults read fishcut.sandbox.test",
			"osascript -e 'tell application \"System Events\" to count processes'",
			"launchctl submit -l fishcut.sandbox.test -- /usr/bin/true",
			"echo x | pbcopy",
			`kill -0 ${process.pid}`,
			"sudo -n true",
		]) {
			const { exitCode } = await run(command);
			expect([command, exitCode === 0]).toEqual([command, false]);
		}
	});

	test("the daemon's variables and the terminals that are open", async () => {
		const { output } = await run("env");
		const names = output
			.split("\n")
			.map((line) => line.split("=")[0])
			.filter(Boolean);
		expect(names).toContain(AGENT_SHELL_ENV);
		expect(names).not.toContain("FISHCUT_DATA_DIR");
		expect(names).not.toContain("SSH_AUTH_SOCK");
		const tty = readdirSync("/dev").find((name) => /^ttys\d+$/.test(name));
		if (tty) await refused(`: < /dev/${tty}`);
	});
});

describe.skipIf(!mac)("processes", () => {
	const detach = (file: string) =>
		`python3 -c '
import os, time
if os.fork() == 0:
    os.setsid()
    if os.fork() == 0:
        open("${file}", "a").write(str(os.getpid()) + "\\n")
        os.closerange(0, 3)
        os.execve("/bin/sleep", ["sleep", "60"], {})
    os._exit(0)
os.wait()
'`;

	test("children stay in the sandbox and end with the turn, also one that left its group", async () => {
		const own = newShell(project);
		const { exitCode } = await run(
			`${detach("left.txt")}; (sleep 60 > /dev/null 2>&1 & echo $! >> left.txt); python3 -c 'open("${outside}/child.txt", "w")' 2> /dev/null || echo closed`,
			"sandbox",
			own,
		);
		expect(exitCode).toBe(0);
		await until(() => pids(join(project, "left.txt")).length === 2);
		const left = pids(join(project, "left.txt"));
		expect(left.every(alive)).toBe(true);
		// another turn's end leaves them alone
		const other = newShell(project);
		await run("true", "sandbox", other);
		other.end(true);
		expect(left.every(alive)).toBe(true);
		own.end(false);
		await until(() => !left.some(alive));
		expect(existsSync(join(outside, "child.txt"))).toBe(false);
	});

	test("they end also when this process has another time zone than the computer", async () => {
		const zone = process.env.TZ;
		// the zone furthest ahead: the computer's own time, read in it, is hours before the turn began
		process.env.TZ = "Pacific/Kiritimati";
		try {
			const own = newShell(project);
			await run(
				"sleep 60 > /dev/null 2>&1 & echo $! > zone.pid",
				"sandbox",
				own,
			);
			const left = pids(join(project, "zone.pid"));
			expect(left.map(alive)).toEqual([true]);
			own.end(false);
			await until(() => !left.some(alive));
		} finally {
			if (zone === undefined) delete process.env.TZ;
			else process.env.TZ = zone;
		}
	});

	test("a command that is not waited for runs on, is stopped alone, and ends with its shell", async () => {
		const own = newShell(project);
		const stop = new AbortController();
		const first = own
			.operations("sandbox")
			.exec("echo $$ > first.pid; exec sleep 60", project, {
				onData: () => {},
				signal: stop.signal,
			});
		const second = own
			.operations("sandbox")
			.exec("echo $$ > second.pid; exec sleep 60", project, {
				onData: () => {},
			});
		await until(
			() =>
				existsSync(join(project, "first.pid")) &&
				existsSync(join(project, "second.pid")) &&
				pids(join(project, "second.pid"))[0] !== 0,
		);
		const [one = 0] = pids(join(project, "first.pid"));
		const [two = 0] = pids(join(project, "second.pid"));
		expect((await run("echo beside", "sandbox", own)).output).toBe("beside\n");
		stop.abort();
		await first.catch(() => {});
		await until(() => !alive(one));
		expect(alive(two)).toBe(true);
		own.end(false);
		await second.catch(() => {});
		await until(() => !alive(two));
	});

	test("stopping ends a running command, and a time limit is kept", async () => {
		const stop = new AbortController();
		const running = run(
			"echo $$ > running.txt; sleep 60 & echo $! >> running.txt; wait",
			"sandbox",
			shell,
			{ signal: stop.signal },
		);
		await until(
			() =>
				existsSync(join(project, "running.txt")) &&
				pids(join(project, "running.txt")).length === 2,
		);
		const started = pids(join(project, "running.txt"));
		stop.abort();
		await expect(running).rejects.toThrow("aborted");
		await until(() => !started.some(alive));
		await expect(
			run("sleep 60", "sandbox", shell, { timeout: 0.2 }),
		).rejects.toThrow("timeout:0.2");
	});

	test("outside the sandbox: the whole tree on a stop, what is left running on a normal end", async () => {
		const own = newShell(project);
		const stop = new AbortController();
		const running = run(
			`bash -c 'python3 -c "import os,time; os.setsid(); open(\\"far.txt\\",\\"w\\").write(str(os.getpid())); time.sleep(60)" & wait'`,
			"outside",
			own,
			{ signal: stop.signal },
		);
		await until(
			() =>
				existsSync(join(project, "far.txt")) &&
				pids(join(project, "far.txt"))[0] !== 0,
		);
		const [far = 0] = pids(join(project, "far.txt"));
		stop.abort();
		await expect(running).rejects.toThrow("aborted");
		await until(() => !alive(far));

		await run("sleep 60 > /dev/null 2>&1 & echo $! > stay.txt", "outside", own);
		const [stay = 0] = pids(join(project, "stay.txt"));
		own.end(false);
		expect(alive(stay)).toBe(true);
		own.end(true);
		await until(() => !alive(stay));
	});
});

describe.skipIf(!mac)("without a sandbox", () => {
	test("a missing, failing or open program is not taken for one", async () => {
		const failing = join(root, "failing");
		writeFileSync(failing, "#!/bin/bash\nexit 1\n");
		// runs the command without any policy
		const open = join(root, "open");
		writeFileSync(
			open,
			'#!/bin/bash\nwhile [ "$1" != /bin/bash ]; do shift; done\nexec "$@"\n',
		);
		for (const program of [failing, open]) chmodSync(program, 0o755);
		for (const program of [join(root, "missing"), failing, open]) {
			const own = newShell(project, program);
			expect(await own.ready()).toBe(false);
			await expect(run("echo ran", "sandbox", own)).rejects.toThrow(
				"The sandbox could not be started.",
			);
			own.end(false);
		}
	});

	test("a conversation without a project writes in the temp folder only", async () => {
		const own = newShell(undefined);
		const { exitCode, output } = await run(
			'[ "$PWD" = "$TMPDIR" ] && echo a > b && cat b',
			"sandbox",
			own,
		);
		expect([exitCode, output]).toEqual([0, "a\n"]);
		await refused(`ls ${word(data)}`, own);
		await refused(`cat ${word(project)}/notes/script.txt`, own);
		own.end(false);
	});
});

test("neither environment holds the daemon's secrets", () => {
	const daemon = {
		PATH: "/usr/bin",
		HOME: homedir(),
		LC_ALL: "C",
		TMPDIR: "/private/var/x",
		SSH_AUTH_SOCK: "/private/agent",
		ELEVENLABS_API_KEY: "secret",
		AWS_SECRET_ACCESS_KEY: "secret",
		FISHCUT_WEB_SYNC: "off",
		BUN_OPTIONS: "--preload x",
		NODE_OPTIONS: "--require x",
		DYLD_INSERT_LIBRARIES: "x",
		BASH_ENV: "x",
		PI_SESSION_FILE: "x",
	};
	const inside = shellEnv(daemon, { temp: "/private/t" });
	const freely = shellEnv(daemon, { dataDir: "/data", socketPath: "/d.sock" });
	for (const env of [inside, freely]) {
		expect(JSON.stringify(env)).not.toContain("secret");
		for (const name of [
			"FISHCUT_WEB_SYNC",
			"BUN_OPTIONS",
			"NODE_OPTIONS",
			"DYLD_INSERT_LIBRARIES",
			"BASH_ENV",
			"PI_SESSION_FILE",
		])
			expect(env).not.toHaveProperty(name);
		expect(env).toMatchObject({ LC_ALL: "C", [AGENT_SHELL_ENV]: "1" });
	}
	expect(inside).toMatchObject({ TMPDIR: "/private/t" });
	expect(inside).not.toHaveProperty("SSH_AUTH_SOCK");
	expect(freely).toMatchObject({
		TMPDIR: "/private/var/x",
		SSH_AUTH_SOCK: "/private/agent",
		FISHCUT_DATA_DIR: "/data",
		FISHCUT_SOCKET: "/d.sock",
	});
});
