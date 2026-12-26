// `fishcut external-agents` (#2591, apps/cli/README.md): connects Claude Code, Codex and the other agents to this program
// folder's Fishcut skill (packages/core/external-agents). Local: no daemon is started or asked, so an agent can run it
// right after fishcut.app is installed.
import { homedir } from "node:os";
import {
	connectExternalAgent,
	disconnectExternalAgent,
	ExternalAgentError,
	type ExternalAgentState,
	externalAgentState,
	externalAgentStates,
	sharingAgents,
} from "@fishcut/core/external-agents";
import { PROGRAM_ROOT } from "@fishcut/core/program-root";
import { failure } from "./client.ts";

interface ExternalAgentsIo {
	out(text: string): void;
}

const USAGE_LINE =
	"external-agents [list|connect <id> [--replace]|disconnect <id>|prompt <id>]";

const row = (s: ExternalAgentState) =>
	`${s.id.padEnd(12)} ${s.state.padEnd(9)} ${s.link}${s.via ? ` (through ${s.via})` : ""}${s.other_program ? ` (another program folder: ${s.other_program})` : ""}`.trimEnd();

export function runExternalAgents(
	args: readonly string[],
	values: { readonly json?: boolean; readonly replace?: boolean },
	io: ExternalAgentsIo,
): number {
	const [sub = "list", id] = args;
	const options = {
		home: process.env.HOME || homedir(),
		programRoot: PROGRAM_ROOT,
	};
	const emit = (body: Record<string, unknown>, human: string) => {
		io.out(values.json ? JSON.stringify({ ok: true, ...body }) : human);
		return 0;
	};
	const usage = () =>
		failure("usage", USAGE_LINE, { next: ["external-agents"] });
	try {
		if (sub === "list") {
			if (args.length > 1) throw usage();
			const agents = externalAgentStates(options);
			return emit({ agents }, agents.map(row).join("\n"));
		}
		if (!id || args.length !== 2) throw usage();
		if (sub === "prompt") {
			const { prompt } = externalAgentState(id, options);
			return emit({ id, prompt }, prompt);
		}
		if (sub === "connect") {
			const { agent, created } = connectExternalAgent(
				id,
				options,
				values.replace,
			);
			const shared = sharingAgents(id);
			return emit(
				{ agent, created },
				`${created ? "connected" : "already connected"} ${agent.name}: ${agent.link}${created && shared.length ? `\nthe same folder is read by ${shared.join(", ")}` : ""}`,
			);
		}
		if (sub === "disconnect") {
			const done = disconnectExternalAgent(id, options);
			const { agent, removed, shared_with } = done;
			const lines = removed.map((link) => `removed ${link}`);
			if (!removed.length) lines.push("no Fishcut link to remove");
			if (shared_with.length)
				lines.push(`also read there by ${shared_with.join(", ")}`);
			if (agent.state !== "missing")
				lines.push(`${agent.name} is now ${agent.state}: ${agent.link}`);
			return emit({ ...done }, lines.join("\n"));
		}
		throw usage();
	} catch (error) {
		if (!(error instanceof ExternalAgentError)) throw error;
		throw failure(error.code, error.message, {
			next: ["external-agents", ...(error.next ?? [])],
		});
	}
}
