// `fishcut addons` (packages/core/addons/README.md): a local command that never starts or asks a daemon. It lists what the
// data folder of --data-dir has installed, with the install commands spelled by the name the CLI was run by (#2248), and
// refuses to install what it cannot. The real HyperFrames install needs the network and is the PR's manual check;
// packages/core/providers/visual/hyperframes-install.test.ts covers the installer, and
// packages/core/addons/audio-pack.test.ts the audio pack's (`addons install audio-pack` = `library install`).
import { afterAll, expect, test } from "bun:test";
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { REPO, tempDir } from "./helpers.ts";

const roots: string[] = [];
afterAll(() => {
	for (const r of roots) rmSync(r, { recursive: true, force: true });
});

function addons(
	args: string[],
	name?: string,
): { code: number; out: string; err: string } {
	const root = tempDir("fc-addons.");
	roots.push(root);
	const data = join(root, "data");
	const env: NodeJS.ProcessEnv = { ...process.env };
	delete env.FISHCUT_ADDONS_DIR;
	delete env.FISHCUT_SOCKET;
	delete env.FISHCUT_CLI_NAME;
	if (name) env.FISHCUT_CLI_NAME = name;
	const run = Bun.spawnSync(
		[
			"bun",
			join(REPO, "apps/cli/main.ts"),
			"--data-dir",
			data,
			"addons",
			...args,
		],
		{ env, stdout: "pipe", stderr: "pipe" },
	);
	// no daemon was started for it
	expect(existsSync(join(data, "daemon.json"))).toBe(false);
	return {
		code: run.exitCode,
		out: run.stdout.toString(),
		err: run.stderr.toString(),
	};
}

test("addons lists each addon of this program folder for the --data-dir data folder", () => {
	const { code, out } = addons(["--json"]);
	expect(code).toBe(0);
	const body = JSON.parse(out);
	expect(body.ok).toBe(true);
	expect(body.addons_dir).toEndWith("/data/addons");
	expect(body.addons.map((a: { id: string }) => a.id)).toEqual([
		"hyperframes",
		"audio-pack",
	]);
	const [hf, pack] = body.addons;
	expect(hf.install).toBe("bun apps/cli/main.ts addons install hyperframes");
	expect(pack.install).toBe("bun apps/cli/main.ts library install");
	if (hf.installed) {
		// a new data folder has no addon: only this checkout's development install (an e2e test's bun install) answers
		expect(hf.dir).toBe(
			join(REPO, "packages/core/providers/visual/hyperframes"),
		);
		expect(hf.reason).toBeUndefined();
	} else {
		expect(hf.dir).toStartWith(`${body.addons_dir}/hyperframes/`);
		expect(hf.reason).toContain(hf.dir);
	}
});

test("run as fishcut (the app's terminal command), the reasons and install commands say fishcut", () => {
	const body = JSON.parse(addons(["--json"], "fishcut").out);
	for (const a of body.addons) {
		expect(a.install).toStartWith("fishcut ");
		if (a.reason && a.dir) expect(a.reason).toContain(`\`${a.install}\``);
	}
});

test("addons install takes hyperframes and audio-pack (library install); nothing else", () => {
	const unknown = addons(["install", "blender", "--json"]);
	expect(unknown.code).not.toBe(0);
	expect(JSON.parse(unknown.out).error.code).toBe("usage");
	// a file that is not the pinned archive: refused before anything is written, without the network
	const elsewhere = tempDir("fc-addons-archive.");
	roots.push(elsewhere);
	const pack = addons([
		"install",
		"audio-pack",
		"--archive",
		join(elsewhere, "none.tar.gz"),
		"--json",
	]);
	expect(pack.code).not.toBe(0);
	expect(JSON.parse(pack.out).error.code).toBe("addon_install_failed");
});
