import { expect, spyOn, test } from "bun:test";
import { join } from "node:path";
import type { PiThinkingLevel } from "@fishcut/core/agent";
import { cleanup, cli, tempDir } from "../../cli/test/helpers.ts";
import { Daemon } from "../src/daemon.ts";
import { PiAgentHost } from "../src/pi-agent.ts";

test("CLI and daemon HTTP wire agent thinking, prompt --thinking, and mid-turn steer end-to-end", async () => {
	const root = tempDir("fc-pi-cli-autonomy.");
	const dataDir = join(root, "data");
	const projectDir = join(root, "proj");
	let savedThinking: PiThinkingLevel | null = null;
	const promptCalls: {
		text: string;
		thinking_level?: PiThinkingLevel | null;
	}[] = [];
	const steerCalls: { text: string; mode?: string }[] = [];

	const catalogSpy = spyOn(PiAgentHost.prototype, "catalog").mockImplementation(
		async () => ({
			default_model: "fake/model",
			models: [{ id: "fake/model", label: "Fake" }],
			model: "fake/model",
			default_thinking_level: savedThinking,
			thinking_level: savedThinking ?? "medium",
			available_thinking_levels: ["off", "low", "medium", "high", "max"],
		}),
	);
	const thinkingSpy = spyOn(
		PiAgentHost.prototype,
		"setDefaultThinkingLevel",
	).mockImplementation(async (value) => {
		savedThinking = value as PiThinkingLevel | null;
		return {
			default_model: "fake/model",
			models: [{ id: "fake/model", label: "Fake" }],
			model: "fake/model",
			default_thinking_level: savedThinking,
			thinking_level: savedThinking ?? "medium",
			available_thinking_levels: ["off", "low", "medium", "high", "max"],
		};
	});
	const promptSpy = spyOn(PiAgentHost.prototype, "prompt").mockImplementation(
		async (_id, input) => {
			promptCalls.push({
				text: input.text,
				thinking_level: input.thinking_level,
			});
			return {
				messages: [{ role: "user", text: input.text }],
				running: true,
				models: [{ id: "fake/model", label: "Fake" }],
				model: "fake/model",
				thinking_level: input.thinking_level ?? savedThinking ?? "medium",
				error: null,
			};
		},
	);
	const steerSpy = spyOn(PiAgentHost.prototype, "steer").mockImplementation(
		async (_id, input) => {
			steerCalls.push({ text: input.text, mode: input.mode });
			return {
				messages: [{ role: "user", text: input.text }],
				running: true,
				models: [{ id: "fake/model", label: "Fake" }],
				model: "fake/model",
				error: null,
			};
		},
	);

	let daemon: Daemon | undefined;
	try {
		daemon = Daemon.launch({ dataDir, projectsRoot: join(root, "projects") });
		const run = (...args: string[]) =>
			cli(dataDir, ["--no-start", "--json", ...args]);

		const created = await run("create", projectDir, "--name", "Autonomy");
		expect(created.code, created.stderr || created.stdout).toBe(0);

		const setHigh = await run("agent", "thinking", "high");
		expect(setHigh.code, setHigh.stderr || setHigh.stdout).toBe(0);
		expect(setHigh.json).toMatchObject({
			ok: true,
			default_thinking_level: "high",
			thinking_level: "high",
		});

		const readThinking = await run("agent", "thinking");
		expect(readThinking.code, readThinking.stderr || readThinking.stdout).toBe(
			0,
		);
		expect(readThinking.json).toMatchObject({
			ok: true,
			default_thinking_level: "high",
		});

		const sent = await run(
			"--project",
			projectDir,
			"agent",
			"prompt",
			"Render scene",
			"--thinking",
			"max",
		);
		expect(sent.code, sent.stderr || sent.stdout).toBe(0);
		expect(promptCalls).toEqual([
			{ text: "Render scene", thinking_level: "max" },
		]);

		const steered = await run(
			"--project",
			projectDir,
			"agent",
			"steer",
			"Add film grain",
			"--follow-up",
		);
		expect(steered.code, steered.stderr || steered.stdout).toBe(0);
		expect(steerCalls).toEqual([{ text: "Add film grain", mode: "follow_up" }]);

		const reset = await run("agent", "thinking", "--reset");
		expect(reset.code, reset.stderr || reset.stdout).toBe(0);
		expect(reset.json).toMatchObject({
			ok: true,
			default_thinking_level: null,
		});
	} finally {
		await daemon?.stop();
		catalogSpy.mockRestore();
		thinkingSpy.mockRestore();
		promptSpy.mockRestore();
		steerSpy.mockRestore();
		cleanup(root);
	}
});
