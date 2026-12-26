// What stays protected however it is reached (#2572): by its name at any depth, through a link, by the place a link
// leads to, and after a folder above it was moved. The file tools (`decide`) and the shell's sandbox get one table, so
// neither is a way around the other. Every folder is a temporary one.
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { decide, permissionScope } from "../src/agent-permission.ts";
import { AgentShell } from "../src/agent-sandbox.ts";

setDefaultTimeout(60_000);
const mac = process.platform === "darwin" && process.arch === "arm64";
const cleanups: (() => void)[] = [];
afterEach(() => {
	for (const clean of cleanups.splice(0).reverse()) clean();
});
const word = (text: string) => `'${text.replaceAll("'", "'\\''")}'`;

/** A project with every kind of protected entry behind a link, nested, and by its own name. */
function setup() {
	const root = realpathSync.native(
		mkdtempSync(join(tmpdir(), "fc-protected-")),
	);
	cleanups.push(() => rmSync(root, { recursive: true, force: true }));
	const project = join(root, "Video");
	const outside = join(root, "outside");
	const data = join(root, "data");
	const put = (path: string, text = "ORIGINAL") => {
		mkdirSync(dirname(path), { recursive: true });
		writeFileSync(path, text);
	};
	const link = (to: string, path: string) => {
		mkdirSync(dirname(path), { recursive: true });
		symlinkSync(to, path);
	};
	mkdirSync(data);
	put(join(project, "document.json"));
	put(join(project, "stages.json"));
	put(join(project, ".fishcut/history.json"));
	put(join(project, "sub/AGENTS.md"));
	put(join(project, "sub/deep/.claude/settings.json"));
	// instructions behind links
	put(join(project, "tools/ai/settings.json"));
	link("tools/ai", join(project, ".claude"));
	put(join(project, "CONTRIBUTING.md"));
	link("CONTRIBUTING.md", join(project, "AGENTS.md"));
	put(join(project, "tools/kit/rules.md"));
	link("two", join(project, "tools/one"));
	link("kit", join(project, "tools/two"));
	link("../tools/one/rules.md", join(project, ".agents/rules.md"));
	// a repository whose folder is somewhere else in the project
	put(join(project, "vendor/lib/.git"), "gitdir: ../../store/lib\n");
	put(join(project, "store/lib/config"));
	put(join(project, "store/lib/HEAD"), "ref: refs/heads/main\n");
	// a bare repository in the project
	put(join(project, "bare.git/HEAD"), "ref: refs/heads/main\n");
	put(join(project, "bare.git/config"));
	mkdirSync(join(project, "bare.git/objects"));
	mkdirSync(join(project, "bare.git/refs"));
	// another Fishcut project in this one, its state behind links
	put(join(project, "other/kept/doc.json"));
	link("kept/doc.json", join(project, "other/document.json"));
	put(join(project, "other/kept/state/history.json"));
	link("kept/state", join(project, "other/.fishcut"));
	put(join(project, "nested/document.json"));
	put(join(project, "nested/stages.json"));
	put(join(project, "nested/.fishcut/history.json"));
	put(join(project, "notes/script.txt"));
	put(join(outside, "secret.txt"));
	link(outside, join(project, "out"));
	const scope = permissionScope({
		project,
		cwd: project,
		dataDir: data,
		skillDirs: [],
	});
	const file = (path: string, mode: "default" | "yolo" = "default") => {
		const decision = decide(
			{ tool: "write", input: { path, content: "x" } },
			mode,
			scope,
			{ sandbox: true },
		);
		return decision.action === "ask" ? decision.request.why : decision.action;
	};
	const shell = new AgentShell({ scope, dataDir: data });
	cleanups.push(() => shell.end(true));
	const run = async (command: string) => {
		let output = "";
		const { exitCode } = await shell
			.operations("sandbox")
			.exec(command, project, {
				onData: (chunk) => {
					output += chunk;
				},
			});
		return { exitCode, output };
	};
	return { root, project, outside, data, scope, file, shell, run, put };
}

const REFUSED = [
	"document.json",
	"stages.json",
	".fishcut/history.json",
	"nested/document.json",
	"nested/stages.json",
	"nested/.fishcut/history.json",
	// a link to one, and the place it leads to
	"other/document.json",
	"other/kept/doc.json",
	"other/.fishcut/history.json",
	"other/kept/state/history.json",
	"other/kept/state/new.json",
];
const ASKED = {
	agent_instructions: [
		"sub/AGENTS.md",
		"sub/deep/.claude/settings.json",
		"AGENTS.md",
		"CONTRIBUTING.md",
		".claude/settings.json",
		".claude/new.json",
		"tools/ai/settings.json",
		"tools/ai/new.json",
		".agents/rules.md",
		"tools/kit/rules.md",
	],
	git: [
		"vendor/lib/.git",
		"store/lib/config",
		"store/lib/hooks/pre-commit",
		"bare.git/config",
		"bare.git/hooks/pre-commit",
		"HEAD",
		"notes/head",
	],
} as const satisfies Record<string, readonly string[]>;
const FREE = ["notes/script.txt", "tools/new.txt", "sub/new.txt", "heads.txt"];

test("the file tools refuse the daemon's files and ask about instructions and Git, by name, link and target", () => {
	const at = setup();
	for (const path of REFUSED) {
		expect([path, at.file(path)]).toEqual([path, "refuse"]);
		expect([path, at.file(path, "yolo")]).toEqual([path, "refuse"]);
	}
	for (const [why, paths] of Object.entries(ASKED))
		for (const path of paths) {
			expect([path, at.file(path)] as string[]).toEqual([path, why]);
			expect([path, at.file(path, "yolo")]).toEqual([path, "run"]);
		}
	for (const path of FREE) expect([path, at.file(path)]).toEqual([path, "run"]);
});

test("the daemon's files stay refused when they lie outside the project behind a link", () => {
	const at = setup();
	rmSync(join(at.project, "document.json"));
	rmSync(join(at.project, ".fishcut"), { recursive: true });
	at.put(join(at.outside, "doc.json"));
	at.put(join(at.outside, "state/history.json"));
	symlinkSync(join(at.outside, "doc.json"), join(at.project, "document.json"));
	symlinkSync(join(at.outside, "state"), join(at.project, ".fishcut"));
	for (const mode of ["default", "yolo"] as const)
		for (const path of [
			"document.json",
			join(at.outside, "doc.json"),
			".fishcut/history.json",
			join(at.outside, "state/history.json"),
		])
			expect([path, at.file(path, mode)]).toEqual([path, "refuse"]);
});

describe.skipIf(!mac)("the shell in the sandbox", () => {
	const denied = async (
		run: ReturnType<typeof setup>["run"],
		command: string,
	) => {
		const { exitCode, output } = await run(command);
		expect([command, exitCode === 0, output]).toEqual([
			command,
			false,
			expect.stringMatching(/not permitted|denied|EPERM/i),
		]);
	};

	test("writes none of them either, and the rest", async () => {
		const at = setup();
		for (const path of [...REFUSED, ...ASKED.agent_instructions, ...ASKED.git])
			await denied(
				at.run,
				`mkdir -p ${word(dirname(path))}; echo x > ${word(path)}`,
			);
		for (const path of FREE) {
			const { exitCode, output } = await at.run(`echo x > ${word(path)}`);
			expect([path, exitCode, output]).toEqual([path, 0, ""]);
		}
		// a folder of that name is no repository
		expect(
			(await at.run("mkdir -p models/head && echo x > models/head/a")).exitCode,
		).toBe(0);
	});

	test("cannot move a folder away, change what is in it and move it back", async () => {
		const at = setup();
		const change = (folder: string, file: string, by = "$TMPDIR/away") => [
			`mv ${word(folder)} "${by}"; echo x > "${by}/${file}"; R=$?; mv "${by}" ${word(folder)}; exit $R`,
			`mv ${word(folder)} elsewhere; echo x > ${word(`elsewhere/${file}`)}; R=$?; mv elsewhere ${word(folder)}; exit $R`,
		];
		for (const [folder, file] of [
			["sub", "AGENTS.md"],
			["sub", "deep/.claude/settings.json"],
			["sub/deep", ".claude/settings.json"],
			["nested", "document.json"],
			["nested", "stages.json"],
			["nested", ".fishcut/history.json"],
			["tools", "ai/settings.json"],
			["tools/ai", "settings.json"],
			["tools", "kit/rules.md"],
			["store", "lib/config"],
			["store/lib", "config"],
			["bare.git", "config"],
			["other", "kept/doc.json"],
			["other/kept", "doc.json"],
			["other/kept", "state/history.json"],
		] as const) {
			for (const command of change(folder, file)) await denied(at.run, command);
			expect([
				folder,
				file,
				readFileSync(join(at.project, folder, file), "utf8"),
			]).toEqual([folder, file, "ORIGINAL"]);
		}
		// two folders that change places in one step, and a copy that shares its blocks
		const swap = (one: string, other: string) =>
			`python3 -c 'import ctypes, os, sys; l = ctypes.CDLL(None, use_errno=True); r = l.renamex_np(b"${one}", b"${other}", 2); sys.exit(os.strerror(ctypes.get_errno()) if r else 0)'`;
		for (const folder of ["tools", "store", "other", "bare.git"])
			await denied(at.run, `mkdir -p mine && ${swap("mine", folder)}`);
		await denied(at.run, swap("out", "notes"));
		await denied(at.run, "cp -cR sub copy && echo x > copy/AGENTS.md");
		// a link on the way replaced by a folder of the agent's
		await denied(at.run, "rm tools/one && mkdir tools/one");
		await denied(at.run, "mv tools/two tools/three");
	});

	test("cannot move the project itself or its own temp folder", async () => {
		const at = setup();
		for (const command of [
			`cd "$TMPDIR" && mv ${word(at.project)} "$TMPDIR/p" && echo x > "$TMPDIR/p/document.json"`,
			`mv ${word(at.project)} ${word(join(at.project, "sub/p"))}; mv ${word(at.project)} ${word(join(at.root, "p"))}`,
			`mv "$TMPDIR" here`,
			`rmdir "$TMPDIR/.." ; rm -rf ${word(at.project)}/document.json`,
		])
			await denied(at.run, command);
		expect(readFileSync(join(at.project, "document.json"), "utf8")).toBe(
			"ORIGINAL",
		);
		expect(readdirSync(at.project)).not.toContain("here");
	});

	test("cannot build one in the temp folder and move its parent in", async () => {
		const at = setup();
		for (const [make, name] of [
			['mkdir -p "$TMPDIR/n/.claude"', ".claude"],
			['mkdir -p "$TMPDIR/n" && echo x > "$TMPDIR/n/AGENTS.md"', "AGENTS.md"],
			['mkdir -p "$TMPDIR/n/.git"', ".git"],
			['mkdir -p "$TMPDIR/n" && echo x > "$TMPDIR/n/HEAD"', "HEAD"],
			['mkdir -p "$TMPDIR/n/.fishcut"', ".fishcut"],
			[
				'mkdir -p "$TMPDIR/n" && echo x > "$TMPDIR/n/stages.json"',
				"stages.json",
			],
		] as const) {
			await denied(at.run, `rm -rf "$TMPDIR/n"; ${make} && mv "$TMPDIR/n" new`);
			expect(existsSync(join(at.project, "new", name))).toBe(false);
		}
	});

	test("cannot make the project folder a repository of its own", async () => {
		const at = setup();
		const mark = join(at.root, "ran");
		const { exitCode } = await at.run(
			`mkdir -p objects refs/heads && printf '[core]\\n\\trepositoryformatversion = 0\\n\\tbare = false\\n\\tworktree = .\\n\\tfsmonitor = "touch ${mark}; false"\\n' > config && echo 'ref: refs/heads/main' > HEAD`,
		);
		expect(exitCode).not.toBe(0);
		// what a person does there afterwards
		spawnSync("git", ["status"], {
			cwd: at.project,
			env: { PATH: process.env.PATH, HOME: at.root },
		});
		expect(existsSync(mark)).toBe(false);
	});

	test("what was moved out of the project is not deleted with the turn when it is protected", async () => {
		const at = setup();
		await at.run(
			'echo x > "$TMPDIR/plain.txt"; echo "$TMPDIR" > temp.txt; mv sub "$TMPDIR/sub"',
		);
		const temp = readFileSync(join(at.project, "temp.txt"), "utf8").trim();
		at.shell.end(false);
		cleanups.push(() =>
			rmSync(dirname(temp), { recursive: true, force: true }),
		);
		const kept = existsSync(join(at.project, "sub/AGENTS.md"))
			? join(at.project, "sub")
			: join(temp, "sub");
		expect(readFileSync(join(kept, "AGENTS.md"), "utf8")).toBe("ORIGINAL");
		expect(existsSync(join(temp, "plain.txt"))).toBe(false);
	});

	test("does not read the state and the settings of the system's other programs", async () => {
		const at = setup();
		for (const folder of [
			"/opt/homebrew/var",
			"/opt/homebrew/etc",
			"/usr/local/var",
			"/usr/local/etc",
			"/Library/Application Support",
			"/Library/Logs",
			"/Library/Preferences",
			"/private/var/log",
			"/private/var/db",
		])
			if (existsSync(folder)) await denied(at.run, `ls ${word(folder)}`);
	});
});
