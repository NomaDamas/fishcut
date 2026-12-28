// What `agent providers list`, `register` and `remove` print for a person (#2590): a line for each connected model
// service, then how to connect another. `--json` has every service Pi knows, each with its models.
import type { PiAgentProvider } from "@fishcut/core/agent";
import { claudeNeeds } from "./claude-code.ts";
import { cliCommand } from "./client.ts";
import { terminalLines } from "./terminal.ts";

function connectedWith(p: PiAgentProvider): string {
	if (p.claude_code)
		return (
			claudeNeeds(p.claude_code) ??
			`answered on this computer, ${p.claude_code.account?.name}`
		);
	if (p.not_used) return "a Claude account of Pi's, which Fishcut does not use";
	if (!p.configured) return "needs an API key";
	if (p.auth_kind === "subscription") return "signed in, uses your plan";
	if (p.auth_kind === "account") return "signed in";
	if (!p.built_in) return "server";
	return p.auth_source === "environment"
		? "API key from the environment"
		: "API key";
}

export function providerLines(providers: readonly PiAgentProvider[]): string {
	const connected = providers.filter((p) => p.configured || !p.built_in);
	const command = (...args: string[]) =>
		cliCommand(["agent", "providers", ...args]).next_command;
	const plans = providers
		.filter((p) => p.connect.includes("sign_in"))
		.map((p) => (p.id === "openai" ? "openai for ChatGPT" : p.id));
	const claude = providers.find((p) => p.connect.includes("claude_code"));
	return [
		connected.length
			? "connected model services:"
			: "no model service is connected",
		...connected.map((p) => {
			const models = p.models.length;
			const line = [
				`${p.id}: ${p.name}`,
				...(p.built_in || !p.base_url ? [] : [p.base_url]),
				connectedWith(p),
				`${models} model${models === 1 ? "" : "s"}`,
			].join(", ");
			return `  ${terminalLines(line).replaceAll("\n", " ")}`;
		}),
		"connect another:",
		`  ${command("login", "<ID>")}  (a plan of yours: ${plans.join(", ")})`,
		...(claude && !claude.configured
			? [
					`  ${command("login", claude.id)}  (Claude, answered by the Claude Code of this computer)`,
				]
			: []),
		`  ${command("register", "<ID>", "--params", "-")}  (an API key or a server, as JSON on stdin)`,
		"every service Pi knows, with its models: add --json",
	].join("\n");
}
