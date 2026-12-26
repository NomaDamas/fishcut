// Pi providers through the real daemon and CLI processes (#2464): the app's main process and a terminal run the same
// `agent providers` commands on the Unix socket, and the port takes no change. Isolated HOME and Pi agent folder, no network.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
	CLI_MAIN,
	cleanup,
	cli,
	REPO,
	type RunningDaemon,
	startDaemon,
	tempDir,
} from "./helpers.ts";

// biome-ignore lint/suspicious/noExplicitAny: the desktop bridge is a CommonJS file
const bridge = require("../../desktop/bridge.cjs") as any;

let root: string;
let daemon: RunningDaemon;
let env: Record<string, string>;
const KEY = "sk-e2e-provider-CANARY-0001";
const model = [
	{
		id: "m1",
		name: "m1",
		input: ["text"],
		context_window: 128000,
		max_tokens: 16384,
	},
];

beforeAll(async () => {
	root = tempDir();
	const home = join(root, "home");
	mkdirSync(home, { recursive: true });
	env = {
		HOME: home,
		PI_CODING_AGENT_DIR: join(home, "pi"),
		PI_OFFLINE: "1",
	};
	daemon = await startDaemon(root, env);
});

afterAll(async () => {
	await daemon?.stop();
	cleanup(root);
});

test("the CLI reads the provider JSON from stdin with --params -, the same way the app's main process does", async () => {
	const body = {
		base_url: "http://127.0.0.1:9/a",
		api: "openai-completions",
		api_key: KEY,
		models: model,
	};
	const registered = await cli(
		daemon.dataDir,
		["agent", "providers", "register", "gateway", "--params", "-", "--json"],
		{ stdin: JSON.stringify(body), env },
	);
	expect(registered.code, registered.stderr).toBe(0);
	expect(registered.stdout).not.toContain(KEY);
	expect(
		registered.json.providers.find((p: { id: string }) => p.id === "gateway"),
	).toMatchObject({ base_url: "http://127.0.0.1:9/a", configured: true });
	// the key went to Pi's auth.json and nowhere the answer can reach
	expect(
		readFileSync(join(env.PI_CODING_AGENT_DIR as string, "auth.json"), "utf8"),
	).toContain(KEY);
	// without --json a person gets a line for what is connected, not every provider Pi knows
	const listed = await cli(daemon.dataDir, ["agent", "providers", "list"], {
		env,
	});
	expect(listed.code, listed.stderr).toBe(0);
	expect(listed.stdout).toContain(
		"  gateway: gateway, http://127.0.0.1:9/a, server, 1 model\n",
	);
	expect(listed.stdout.split("\n").length).toBeLessThan(10);
	expect(listed.stdout).not.toContain(KEY);
	const bad = await cli(
		daemon.dataDir,
		["agent", "providers", "register", "gateway", "--params", "-", "--json"],
		{ stdin: "[1]", env },
	);
	expect(bad.code).not.toBe(0);
});

test("the app's main process path: the bridge runs the bundled CLI, re-points and removes, and the port refuses the same change", async () => {
	const cliCommand = {
		bun: process.execPath,
		main: CLI_MAIN,
		cwd: REPO,
		env: { ...process.env, ...env, FISHCUT_SOCKET: daemon.socket },
	};
	const { execFile } = require("node:child_process");
	const saved = await bridge.runProviderCli(
		cliCommand,
		"register",
		"gateway",
		{ id: "gateway", base_url: "http://127.0.0.1:9/b", api_key: KEY },
		execFile,
	);
	expect(saved.ok).toBe(true);
	expect(JSON.stringify(saved)).not.toContain(KEY);
	expect(
		saved.providers.find((p: { id: string }) => p.id === "gateway").base_url,
	).toBe("http://127.0.0.1:9/b");
	// the port (a window session's route) answers 403 socket_only for the same changes
	for (const [method, path, body] of [
		[
			"POST",
			"/api/agent/providers",
			{ id: "gateway", base_url: "http://127.0.0.1:9/c" },
		],
		["DELETE", "/api/agent/providers/gateway", undefined],
	] as const) {
		const refused = await fetch(`${daemon.url}${path}`, {
			method,
			headers: {
				authorization: `Bearer ${daemon.token}`,
				...(body ? { "content-type": "application/json" } : {}),
			},
			...(body ? { body: JSON.stringify(body) } : {}),
		});
		expect(refused.status).toBe(403);
		expect(
			((await refused.json()) as { error: { code: string } }).error.code,
		).toBe("socket_only");
	}
	const listed = await fetch(`${daemon.url}/api/agent/providers`, {
		headers: { authorization: `Bearer ${daemon.token}` },
	});
	expect(listed.status).toBe(200);
	const removed = await bridge.runProviderCli(
		cliCommand,
		"remove",
		"gateway",
		undefined,
		execFile,
	);
	expect(removed.ok).toBe(true);
	expect(removed.providers.map((p: { id: string }) => p.id)).not.toContain(
		"gateway",
	);
	expect(
		readFileSync(join(env.PI_CODING_AGENT_DIR as string, "auth.json"), "utf8"),
	).not.toContain(KEY);
	expect(
		existsSync(join(env.PI_CODING_AGENT_DIR as string, "models.json")),
	).toBe(true);
});
