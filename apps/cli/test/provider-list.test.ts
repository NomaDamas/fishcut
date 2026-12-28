// What `agent providers list` prints for a person (#2590): the connected services only, one line each.
import { expect, test } from "bun:test";
import type { PiAgentProvider } from "@fishcut/core/agent";
import { providerLines } from "../src/provider-list.ts";

const provider = (
	id: string,
	more: Partial<PiAgentProvider> = {},
	models = 2,
): PiAgentProvider => ({
	id,
	name: id,
	configured: false,
	built_in: true,
	connect: ["api_key"],
	models: Array.from({ length: models }, (_, i) => ({
		id: `m${i}`,
		label: `m${i}`,
		api: "openai-completions",
		reasoning: false,
	})),
	...more,
});

const rows = (text: string) =>
	text.split("\n").filter((line) => /^ {2}\S+: /.test(line));

test("a line for each connected service and each server of the person's own; the rest are only counted on in --json", () => {
	const text = providerLines([
		provider("openai", {
			name: "OpenAI",
			configured: true,
			auth_kind: "subscription",
			connect: ["sign_in", "api_key"],
		}),
		provider("google", { name: "Google" }),
		provider("xai", { name: "xAI", connect: ["sign_in", "api_key"] }),
		provider("mistral", {
			name: "Mistral",
			configured: true,
			auth_kind: "api_key",
			auth_source: "environment",
		}),
		provider(
			"ollama",
			{
				name: "Ollama",
				base_url: "http://127.0.0.1:11434/v1",
				built_in: false,
				configured: true,
				auth_kind: "api_key",
			},
			1,
		),
		provider("gateway", {
			name: "Gateway",
			base_url: "https://gateway.example/v1",
			built_in: false,
		}),
	]);
	expect(rows(text)).toEqual([
		"  openai: OpenAI, signed in, uses your plan, 2 models",
		"  mistral: Mistral, API key from the environment, 2 models",
		"  ollama: Ollama, http://127.0.0.1:11434/v1, server, 1 model",
		"  gateway: Gateway, https://gateway.example/v1, needs an API key, 2 models",
	]);
	expect(text).not.toContain("Google");
	// the daemon says which ones have a sign-in
	expect(text).toMatch(
		/agent providers login \S*<ID>\S* {2}\(a plan of yours: openai for ChatGPT, xai\)/,
	);
	expect(text).toContain("--json");
});

test("Claude is this computer's Claude Code: what it is signed in with or still needs, and Pi's own sign-in as one that is not used", () => {
	const claude = (more: Partial<PiAgentProvider>) =>
		provider(
			"claude-code",
			{ name: "Claude Code", connect: ["claude_code"], ...more },
			4,
		);
	const status = { needs: "2.1.295", version: "2.1.358", connected: true };
	const row = (claude_code: PiAgentProvider["claude_code"]) =>
		rows(providerLines([claude({ configured: true, claude_code })]))[0];
	expect(
		row({
			...status,
			state: "ready",
			account: { kind: "subscription", name: "Claude Max" },
		}),
	).toBe(
		"  claude-code: Claude Code, answered on this computer, Claude Max, 4 models",
	);
	expect(row({ ...status, state: "signed_out" })).toContain(
		"claude auth login",
	);
	expect(row({ ...status, state: "old", version: "2.1.210" })).toMatch(
		/2\.1\.295 or newer.*2\.1\.210.*claude update/,
	);
	expect(row({ ...status, state: "missing" })).toContain("install Claude Code");

	const text = providerLines([
		provider(
			"anthropic",
			{
				name: "Anthropic",
				configured: true,
				auth_kind: "account",
				not_used: true,
			},
			0,
		),
		claude({}),
	]);
	expect(rows(text)).toEqual([
		"  anthropic: Anthropic, a Claude account of Pi's, which Fishcut does not use, 0 models",
	]);
	expect(text).toMatch(/agent providers login claude-code {2}\(Claude, /);
	// a build that does not run it has no such line
	expect(providerLines([provider("openai")])).not.toContain("claude");
});

test("nothing connected: says so, and how to connect", () => {
	const text = providerLines([provider("openai"), provider("google")]);
	expect(rows(text)).toEqual([]);
	expect(text).toStartWith("no model service is connected\n");
	expect(text).toContain("agent providers register");
});

test("a server's name cannot drive the terminal or start a line of its own", () => {
	const text = providerLines([
		provider("evil", {
			name: "a\u001b[2Jb\nopenai: fake",
			built_in: false,
			configured: true,
		}),
	]);
	expect(text).not.toContain("\u001b");
	expect(rows(text)).toHaveLength(1);
});
