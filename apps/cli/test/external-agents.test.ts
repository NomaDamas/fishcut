// `external-agents` (#2591): the CLI in its own process with a temporary home, data folder and socket. It links this
// checkout's skill into that home and starts no daemon.
import { afterAll, expect, test } from "bun:test";
import {
	existsSync,
	mkdtempSync,
	readlinkSync,
	realpathSync,
	rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PROGRAM_ROOT } from "@fishcut/core/program-root";

const home = realpathSync(mkdtempSync(join(tmpdir(), "fc-agents-cli.")));
afterAll(() => rmSync(home, { recursive: true, force: true }));

function cli(...args: string[]) {
	const run = Bun.spawnSync(
		[process.execPath, "apps/cli/main.ts", "external-agents", ...args],
		{
			cwd: PROGRAM_ROOT,
			env: {
				HOME: home,
				FISHCUT_DATA_DIR: join(home, "data"),
				FISHCUT_SOCKET: join(home, "d.sock"),
				PATH: process.env.PATH,
			},
		},
	);
	return {
		code: run.exitCode,
		out: run.stdout.toString(),
		err: run.stderr.toString(),
	};
}
const json = (...args: string[]) => {
	const run = cli(...args, "--json");
	return { code: run.code, body: JSON.parse(run.out) };
};
const link = join(home, ".claude/skills/fishcut");

test("list, connect, prompt and disconnect without a daemon", () => {
	const listed = cli();
	expect(listed.code).toBe(0);
	expect(listed.out).toContain(
		"claude-code  missing   ~/.claude/skills/fishcut",
	);

	const connected = json("connect", "claude-code");
	expect(connected.code).toBe(0);
	expect(connected.body).toMatchObject({
		ok: true,
		created: true,
		agent: { id: "claude-code", state: "connected" },
	});
	expect(readlinkSync(link)).toBe(join(PROGRAM_ROOT, ".agents/skills/fishcut"));
	expect(cli("connect", "claude-code").out).toContain("already connected");
	expect(
		json("list").body.agents.find((a: { id: string }) => a.id === "claude-code")
			.state,
	).toBe("connected");

	const prompt = cli("prompt", "codex");
	expect(prompt.out).toContain("external-agents connect codex");

	// Cursor and OpenCode read Claude Code's folder, so they lose the link too
	const removed = json("disconnect", "claude-code");
	expect(removed.body).toMatchObject({
		removed: ["~/.claude/skills/fishcut"],
		shared_with: ["Cursor", "OpenCode"],
	});
	expect(existsSync(link)).toBe(false);
	expect(cli("connect", "claude-code").out).toContain("Cursor, OpenCode");
	expect(cli("disconnect", "claude-code").out).toContain(
		"also read there by Cursor, OpenCode",
	);
	expect(cli("disconnect", "claude-code").out).toContain(
		"no Fishcut link to remove",
	);
	expect(existsSync(join(home, "data"))).toBe(false);
	expect(existsSync(join(home, "d.sock"))).toBe(false);
});

test("a refusal and a wrong command line are JSON errors with exit 1", () => {
	for (const [args, code] of [
		[["connect", "vim"], "unknown_agent"],
		[["connect", "other"], "no_skill_folder"],
		[["connect"], "usage"],
		[["frob", "codex"], "usage"],
		[["disconnect", "codex", "--replace"], "usage"],
	] as const) {
		const run = json(...args);
		expect(run.code).toBe(1);
		expect(run.body).toMatchObject({ ok: false, error: { code } });
		expect(run.body.error.next_command).toContain("external-agents");
	}
});
