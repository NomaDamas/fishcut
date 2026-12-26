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
