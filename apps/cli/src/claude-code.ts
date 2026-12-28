// `agent providers login claude-code [--wait]` (#2826): lets the AI 작업실 use the Claude Code installed on this computer.
// It has a sign-in of its own, so there is no address to open here: a person is told what it needs first, if anything.
import { CLAUDE_CODE, type ClaudeCodeStatus } from "@fishcut/core/agent";
import { cliCommand, type DaemonClient, failure } from "./client.ts";
import { terminalLines } from "./terminal.ts";

/** What it needs before it can answer, and where a person does that. */
export const claudeNeeds = ({
	state,
	version,
	needs,
}: ClaudeCodeStatus): string | undefined =>
	({
		missing: "install Claude Code first: https://code.claude.com/docs/en/setup",
		old: `Claude Code ${needs} or newer is needed${version ? `, and ${version} is installed` : ""}. Run: claude update`,
		signed_out: "sign in to Claude Code first. Run: claude auth login",
		ready: undefined,
	})[state];

/** What using it means for the person who just connected it. */
function connected({ account, becomes_default }: ClaudeCodeStatus): string {
	const { kind, name } = account ?? { kind: "subscription", name: "Claude" };
	return [
		`connected ${CLAUDE_CODE}: this computer's Claude Code answers when Claude is the model (${name})`,
		`it sends ${kind === "cloud" ? name : "Anthropic"} what a conversation uses: your words, the files it reads and what its commands print`,
		kind === "subscription"
			? "each answer uses up some of what this Claude account may still use"
			: "each answer is charged to that account",
		"Claude can be wrong: check facts yourself",
		becomes_default
			? `the default model is ${becomes_default.model} now${becomes_default.instead_of === "pi_sign_in" ? ", in place of Pi's own Claude sign-in, which Fishcut does not use" : ""}`
			: `${cliCommand(["agent", "default-model", `${CLAUDE_CODE}/<model>`]).next_command} makes one of its models the default`,
	]
		.map(terminalLines)
		.join("\n");
}

export async function connectClaudeCode(
	client: DaemonClient,
	options: { wait: boolean; notice(text: string): void },
): Promise<{ value: { [key: string]: unknown }; human: string }> {
	let told: string | undefined;
	for (;;) {
		const { claude_code } = await client.requestOk(
			"GET",
			"/api/agent/claude-code",
		);
		const status = claude_code as ClaudeCodeStatus;
		const needs = claudeNeeds(status);
		if (!needs)
			return {
				value: await client.requestOk("POST", "/api/agent/providers", {
					id: CLAUDE_CODE,
				}),
				human: connected(status),
			};
		if (!options.wait)
			throw failure(`claude_code_${status.state}`, needs, {
				next: ["agent", "providers", "login", CLAUDE_CODE, "--wait"],
			});
		if (needs !== told) options.notice(terminalLines(needs));
		told = needs;
		await Bun.sleep(2000);
	}
}
