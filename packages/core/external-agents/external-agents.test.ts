// 외부 에이전트 연결 (#2591): states, what connect and disconnect may touch, and the prompts. Every test has its own
// temporary home and program folders; nothing outside them is read or written.
import { afterAll, describe, expect, test } from "bun:test";
import {
	chmodSync,
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readlinkSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
	connectExternalAgent,
	disconnectExternalAgent,
	EXTERNAL_AGENT_IDS,
	ExternalAgentError,
	externalAgentState,
	externalAgentStates,
	sharingAgents,
	transientProgram,
} from "./index.ts";

const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-agents.")));
afterAll(() => rmSync(base, { recursive: true, force: true }));
let count = 0;

function write(path: string, text = "") {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, text);
}

function program(root: string, launcher = "fishcut") {
	write(
		join(root, ".agents/skills/fishcut/SKILL.md"),
		"---\nname: fishcut\n---\n",
	);
	write(join(root, "apps/cli/main.ts"));
	write(join(root, launcher));
	return root;
}

/** A fresh home and program folder; the program's path has a space in it. */
function setup() {
	const dir = join(base, String(++count));
	const home = join(dir, "home");
	mkdirSync(home, { recursive: true });
	const programRoot = program(join(dir, "program folder"));
	return {
		dir,
		home,
		programRoot,
		options: { home, programRoot },
		skill: join(programRoot, ".agents/skills/fishcut"),
		at: (path: string) => join(home, path),
	};
}

function link(target: string, path: string) {
	mkdirSync(dirname(path), { recursive: true });
	symlinkSync(target, path);
}

const code = (run: () => unknown): string => {
	try {
		run();
	} catch (error) {
		if (error instanceof ExternalAgentError) return error.code;
		throw error;
	}
	return "no error";
};

const CLAUDE_LINK = ".claude/skills/fishcut";
const SHARED_LINK = ".agents/skills/fishcut";

describe("states", () => {
	test("nothing there: every agent is missing and nothing is written", () => {
		const s = setup();
		const states = externalAgentStates(s.options);
		expect(states.map((x) => x.id)).toEqual([...EXTERNAL_AGENT_IDS]);
		expect(states.every((x) => x.state === "missing")).toBe(true);
		expect(states.find((x) => x.id === "claude-code")?.link).toBe(
			`~/${CLAUDE_LINK}`,
		);
		expect(states.find((x) => x.id === "other")?.link).toBe("");
		expect(readdirSync(s.home)).toEqual([]);
	});

	test("a link to this program, to another one, and to a dead place", () => {
		const s = setup();
		link(s.skill, s.at(CLAUDE_LINK));
		expect(externalAgentState("claude-code", s.options)).toMatchObject({
			state: "connected",
			link: `~/${CLAUDE_LINK}`,
		});
		expect(externalAgentState("claude-code", s.options)).not.toHaveProperty(
			"other_program",
		);
		const other = program(join(s.dir, "checkout"));
		rmSync(s.at(CLAUDE_LINK));
		link(join(other, SHARED_LINK), s.at(CLAUDE_LINK));
		expect(externalAgentState("claude-code", s.options)).toMatchObject({
			state: "connected",
			other_program: other,
		});
		rmSync(other, { recursive: true });
		expect(externalAgentState("claude-code", s.options).state).toBe("broken");
	});

	test("a file, a folder and a link to something else are conflicts", () => {
		for (const make of [
			(path: string) => write(path, "mine"),
			(path: string) => write(join(path, "SKILL.md"), "name: fishcut"),
			(path: string) => {
				const elsewhere = join(dirname(path), "elsewhere");
				mkdirSync(elsewhere, { recursive: true });
				symlinkSync(elsewhere, path);
			},
		]) {
			const s = setup();
			mkdirSync(dirname(s.at(CLAUDE_LINK)), { recursive: true });
			make(s.at(CLAUDE_LINK));
			expect(externalAgentState("claude-code", s.options).state).toBe(
				"conflict",
			);
			expect(code(() => connectExternalAgent("claude-code", s.options))).toBe(
				"skill_conflict",
			);
			expect(disconnectExternalAgent("claude-code", s.options).removed).toEqual(
				[],
			);
			expect(
				lstatSync(s.at(CLAUDE_LINK), { throwIfNoEntry: false }),
			).toBeDefined();
		}
	});

	test("a link in any folder an agent reads counts, also through a skill folder that is a link", () => {
		const s = setup();
		link(s.skill, s.at(".codex/skills/fishcut"));
		expect(externalAgentState("codex", s.options)).toMatchObject({
			state: "connected",
			link: "~/.codex/skills/fishcut",
		});
		expect(externalAgentState("cursor", s.options).state).toBe("connected");
		expect(externalAgentState("gemini-cli", s.options).state).toBe("missing");

		const t = setup();
		const real = join(t.dir, "dotfiles/skills");
		link(t.skill, join(real, "fishcut"));
		mkdirSync(t.at(".claude"));
		symlinkSync(real, t.at(".claude/skills"));
		expect(externalAgentState("claude-code", t.options).state).toBe(
			"connected",
		);
		// connected already: success without a write; removing through the linked folder is refused
		expect(connectExternalAgent("claude-code", t.options).created).toBe(false);
		expect(code(() => disconnectExternalAgent("claude-code", t.options))).toBe(
			"unsafe_path",
		);
		expect(existsSync(join(real, "fishcut"))).toBe(true);
	});
});

describe("connect", () => {
	test("links the skill, says who shares the folder, and a second run writes nothing", () => {
		const s = setup();
		const first = connectExternalAgent("codex", s.options);
		expect(first.created).toBe(true);
		expect(first.agent.state).toBe("connected");
		expect(readlinkSync(s.at(SHARED_LINK))).toBe(s.skill);
		expect(sharingAgents("codex")).toContain("Cursor");
		expect(externalAgentState("gemini-cli", s.options).state).toBe("connected");
		expect(connectExternalAgent("codex", s.options).created).toBe(false);
		expect(connectExternalAgent("gemini-cli", s.options).created).toBe(false);
	});

	test("never writes through a linked or non-folder parent", () => {
		const s = setup();
		mkdirSync(join(s.dir, "outside"));
		symlinkSync(join(s.dir, "outside"), s.at(".claude"));
		expect(code(() => connectExternalAgent("claude-code", s.options))).toBe(
			"unsafe_path",
		);
		expect(readdirSync(join(s.dir, "outside"))).toEqual([]);
		write(s.at(".agents"), "a file");
		expect(code(() => connectExternalAgent("codex", s.options))).toBe(
			"unsafe_path",
		);
	});

	test("another program's link is left alone until disconnect removes it", () => {
		const s = setup();
		const other = program(join(s.dir, "checkout"));
		link(join(other, SHARED_LINK), s.at(CLAUDE_LINK));
		// cursor reads Claude Code's folder, so it names the command of its owner
		for (const id of ["claude-code", "cursor"]) {
			try {
				connectExternalAgent(id, s.options);
				throw new Error("connected");
			} catch (error) {
				expect(error).toMatchObject({
					code: "skill_other_program",
					next:
						id === "cursor"
							? ["disconnect", "claude-code"]
							: ["connect", "claude-code", "--replace"],
				});
				expect((error as Error).message).toContain(other);
			}
		}
		// not even with replace through another agent's folder
		expect(code(() => connectExternalAgent("cursor", s.options, true))).toBe(
			"skill_other_program",
		);
		expect(externalAgentState("cursor", s.options)).toMatchObject({
			via: "claude-code",
			other_program: other,
		});
		expect(externalAgentState("claude-code", s.options)).not.toHaveProperty(
			"via",
		);
		expect(readlinkSync(s.at(CLAUDE_LINK))).toBe(join(other, SHARED_LINK));
		disconnectExternalAgent("claude-code", s.options);
		expect(connectExternalAgent("claude-code", s.options).created).toBe(true);
	});

	test("replace takes the place of another Fishcut's link, and keeps it when this program cannot be linked", () => {
		const s = setup();
		const other = program(join(s.dir, "checkout"));
		link(join(other, SHARED_LINK), s.at(CLAUDE_LINK));
		const programRoot = program(join(s.dir, "AppTranslocation/d"));
		const moved = { home: s.home, programRoot };
		expect(code(() => connectExternalAgent("claude-code", moved, true))).toBe(
			"app_not_installed",
		);
		expect(readlinkSync(s.at(CLAUDE_LINK))).toBe(join(other, SHARED_LINK));
		const done = connectExternalAgent("claude-code", s.options, true);
		expect(done.created).toBe(true);
		expect(done.agent).not.toHaveProperty("other_program");
		expect(readlinkSync(s.at(CLAUDE_LINK))).toBe(s.skill);

		// the link is in the agent's older folder and something else is in the way of the new one: both stay
		link(join(other, SHARED_LINK), s.at(".codex/skills/fishcut"));
		write(s.at(`${SHARED_LINK}/SKILL.md`), "mine");
		expect(code(() => connectExternalAgent("codex", s.options, true))).toBe(
			"skill_conflict",
		);
		expect(readlinkSync(s.at(".codex/skills/fishcut"))).toBe(
			join(other, SHARED_LINK),
		);
		rmSync(s.at(SHARED_LINK), { recursive: true });
		connectExternalAgent("codex", s.options, true);
		expect(readlinkSync(s.at(SHARED_LINK))).toBe(s.skill);
		expect(
			lstatSync(s.at(".codex/skills"), { throwIfNoEntry: false }),
		).toBeDefined();
		expect(readdirSync(s.at(".codex/skills"))).toEqual([]);
	});

	test("a replacement that cannot be written leaves the links in use", () => {
		const s = setup();
		const other = join(program(join(s.dir, "checkout")), SHARED_LINK);
		const older = s.at(".codex/skills/fishcut");
		link(other, older);
		mkdirSync(s.at(".agents"));
		// the new link's folder cannot be made, then the older link cannot go
		for (const locked of [s.at(".agents"), dirname(older)]) {
			chmodSync(locked, 0o555);
			expect(() => connectExternalAgent("codex", s.options, true)).toThrow(
				"EACCES",
			);
			chmodSync(locked, 0o755);
			expect(readlinkSync(older)).toBe(other);
			expect(existsSync(s.at(SHARED_LINK))).toBe(false);
		}
		// both of the agent's folders hold another Fishcut: one link is left, and it is this one
		link(other, s.at(SHARED_LINK));
		connectExternalAgent("codex", s.options, true);
		expect(readdirSync(s.at(".agents/skills"))).toEqual(["fishcut"]);
		expect(readlinkSync(s.at(SHARED_LINK))).toBe(s.skill);
		expect(readdirSync(dirname(older))).toEqual([]);
	});

	test("replaces a dangling link into a former fishcut.app only; any other one is reported", () => {
		const s = setup();
		link(
			join(s.dir, "gone/fishcut.app/Contents/Resources/fishcut", SHARED_LINK),
			s.at(CLAUDE_LINK),
		);
		expect(connectExternalAgent("claude-code", s.options).created).toBe(true);
		expect(readlinkSync(s.at(CLAUDE_LINK))).toBe(s.skill);
		for (const target of [
			join(s.dir, "gone checkout", SHARED_LINK),
			join(s.dir, "nothing"),
		]) {
			rmSync(s.at(CLAUDE_LINK));
			link(target, s.at(CLAUDE_LINK));
			expect(code(() => connectExternalAgent("claude-code", s.options))).toBe(
				"skill_broken_link",
			);
			expect(readlinkSync(s.at(CLAUDE_LINK))).toBe(target);
		}
		// replace takes a dangling link only when it pointed at a Fishcut skill
		expect(
			code(() => connectExternalAgent("claude-code", s.options, true)),
		).toBe("skill_broken_link");
		rmSync(s.at(CLAUDE_LINK));
		link(join(s.dir, "gone checkout", SHARED_LINK), s.at(CLAUDE_LINK));
		connectExternalAgent("claude-code", s.options, true);
		expect(readlinkSync(s.at(CLAUDE_LINK))).toBe(s.skill);
	});

	test("refuses an app on a mounted disk image or a translocated path", () => {
		const inApp = "/fishcut.app/Contents/Resources/fishcut";
		const translocated = `/private/var/folders/x/AppTranslocation/1/d${inApp}`;
		expect(transientProgram(translocated, () => false)).toBe(true);
		expect(transientProgram(`/Volumes/fishcut 1.0${inApp}`, () => true)).toBe(
			true,
		);
		// installed on an external disk, or a checkout on one
		expect(transientProgram(`/Volumes/Disk${inApp}`, () => false)).toBe(false);
		expect(transientProgram("/Volumes/Disk/checkout", () => true)).toBe(false);
		expect(transientProgram(`/Applications${inApp}`, () => true)).toBe(false);

		const s = setup();
		const programRoot = program(
			join(s.dir, "AppTranslocation", inApp),
			"bin/fishcut",
		);
		expect(
			code(() =>
				connectExternalAgent("claude-code", { home: s.home, programRoot }),
			),
		).toBe("app_not_installed");
		expect(readdirSync(s.home)).toEqual([]);
	});

	test("refuses the generic entry, an unknown id and a program without the skill", () => {
		const s = setup();
		expect(code(() => connectExternalAgent("other", s.options))).toBe(
			"no_skill_folder",
		);
		expect(code(() => connectExternalAgent("vim", s.options))).toBe(
			"unknown_agent",
		);
		rmSync(join(s.skill, "SKILL.md"));
		expect(code(() => connectExternalAgent("codex", s.options))).toBe(
			"skill_missing",
		);
	});
});

describe("disconnect", () => {
	test("removes the agent's own links, leaves another agent's, and never a folder", () => {
		const s = setup();
		link(s.skill, s.at(CLAUDE_LINK));
		link(s.skill, s.at(SHARED_LINK));
		link(join(s.dir, "gone", SHARED_LINK), s.at(".cursor/skills/fishcut"));
		// the state says beforehand what goes, and who else reads it
		const before = externalAgentState("cursor", s.options);
		expect(before.removable).toEqual([
			`~/${SHARED_LINK}`,
			"~/.cursor/skills/fishcut",
		]);
		expect(before.shared_with).toEqual([
			"Codex",
			"Gemini CLI",
			"Antigravity",
			"Grok Build",
			"GitHub Copilot",
			"OpenCode",
		]);
		expect(externalAgentState("claude-code", s.options)).toMatchObject({
			removable: [`~/${CLAUDE_LINK}`],
			shared_with: ["Cursor", "OpenCode"],
		});
		const done = disconnectExternalAgent("cursor", s.options);
		expect(done.removed).toEqual(before.removable);
		expect(done.shared_with).toEqual(before.shared_with);
		// Claude Code's folder, which Cursor also reads, is not Cursor's to remove
		expect(done.agent).toMatchObject({
			state: "connected",
			link: `~/${CLAUDE_LINK}`,
		});
		expect(existsSync(s.skill)).toBe(true);
	});

	test("Codex's older folder that is a link to the shared one holds the same link once", () => {
		const s = setup();
		link(s.at(".agents/skills"), s.at(".codex/skills"));
		connectExternalAgent("codex", s.options);
		const done = disconnectExternalAgent("codex", s.options);
		expect(done.removed).toEqual([`~/${SHARED_LINK}`]);
		expect(done.agent.state).toBe("missing");
	});

	test("leaves a dangling link that never pointed at a Fishcut skill", () => {
		const s = setup();
		link(join(s.dir, "nothing"), s.at(CLAUDE_LINK));
		expect(externalAgentState("claude-code", s.options)).toMatchObject({
			state: "broken",
			removable: [],
			shared_with: [],
		});
		expect(disconnectExternalAgent("claude-code", s.options).removed).toEqual(
			[],
		);
		expect(readlinkSync(s.at(CLAUDE_LINK))).toBe(join(s.dir, "nothing"));
	});
});

describe("prompts", () => {
	test("name the quoted CLI of this program folder, the command and the check, and start no video", () => {
		const s = setup();
		const { prompt } = externalAgentState("claude-code", s.options);
		const cli = `'${join(s.programRoot, "fishcut")}'`;
		expect(prompt).toContain(`${cli} external-agents connect claude-code`);
		expect(prompt).toContain(`~/${CLAUDE_LINK}/SKILL.md`);
		expect(prompt).toContain(`${cli} health`);
		expect(prompt).toContain("덮어쓰거나 지우지 말고");
		expect(prompt).toContain("영상 제작은 아직 시작하지 마세요");
		const other = externalAgentState("other", s.options).prompt;
		expect(other).toContain(`'${join(s.skill, "SKILL.md")}'`);
		expect(other).toContain(cli);
		expect(other).not.toContain("external-agents");
	});

	test("in fishcut.app the CLI is bin/fishcut", () => {
		const s = setup();
		const programRoot = program(join(s.dir, "app's folder"), "bin/fishcut");
		expect(
			externalAgentState("codex", { home: s.home, programRoot }).prompt,
		).toContain(
			`'${join(s.dir, "app'\\''s folder", "bin/fishcut")}' external-agents connect codex`,
		);
	});
});
