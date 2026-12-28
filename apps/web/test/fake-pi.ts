// Pi without a model for the browser tests: every video has the conversations the test wrote, and a turn ends when the test
// says so. The daemon runs in the test's own process (remote-setup.ts), so its Pi host is faked by its prototype.
import { spyOn } from "bun:test";
import type {
	PiAgentState,
	PiConversationSummary,
	PiProductionApproval,
} from "@fishcut/core/agent";
import { PiAgentHost } from "../../server/src/pi-agent.ts";
import { PiProductionApprovals } from "../../server/src/pi-production-approval.ts";

export function fakePi() {
	type Talk = Pick<
		PiAgentState,
		"messages" | "running" | "template_proposal"
	> & { id: string; updated_at: string };
	const model = { id: "fake/review", label: "Fake review" };
	const thinking = {
		available_thinking_levels: ["low", "high"],
		thinking_level: "low",
	} satisfies Partial<PiAgentState>;
	const talks = new Map<string, Talk[]>();
	const approvals = new Map<string, PiProductionApproval>();
	const prompts: {
		project: string;
		conversation: string;
		text: string;
		thinking?: string;
	}[] = [];
	const resolved: { project: string; id: string; approved: boolean }[] = [];
	const restores: (() => void)[] = [];
	// the daemon sorts by these times (`GET /api/agent/conversations`): made up at each read, they could change the order of two rows
	let used = Date.now();
	const talkOf = (project: string, id = "default"): Talk => {
		const known = talks.get(project)?.find((talk) => talk.id === id);
		if (known) return known;
		const updated_at = new Date(used++).toISOString();
		const talk = { id, messages: [], running: false, updated_at };
		talks.set(project, [...(talks.get(project) ?? []), talk]);
		return talk;
	};
	const answer = ({ id, updated_at: _, ...said }: Talk): PiAgentState => ({
		...said,
		conversation_id: id,
		models: [model],
		model: model.id,
		effective_default_model: model.id,
		...thinking,
		error: null,
	});
	const fake = <T extends object>(owner: T, name: keyof T, value: unknown) => {
		const spy = spyOn(owner, name as never) as unknown as {
			mockImplementation(f: unknown): void;
			mockRestore(): void;
		};
		spy.mockImplementation(value);
		restores.push(() => spy.mockRestore());
	};
	const host = PiAgentHost.prototype;
	fake(host, "catalog", async () => ({
		models: [model],
		model: model.id,
		effective_default_model: model.id,
		default_model: null,
		...thinking,
	}));
	fake(host, "state", async (project: string, id?: string) =>
		answer(talkOf(project, id)),
	);
	// the last used one first, as the journals answer
	fake(host, "conversations", async (project: string) =>
		(talks.get(project) ?? [])
			.toReversed()
			.map((talk): PiConversationSummary => {
				const said = talk.messages.at(-1);
				return {
					id: talk.id,
					project_id: project,
					title: talk.messages[0]?.text ?? "",
					updated_at: talk.updated_at,
					...(said && { last_message: { role: said.role, text: said.text } }),
				};
			}),
	);
	fake(host, "activity", () =>
		[...talks].flatMap(([id, all]) =>
			all
				.filter((talk) => talk.running)
				.map((talk) => ({ id, conversation: talk.id })),
		),
	);
	fake(host, "newConversation", async (project: string) =>
		answer(talkOf(project, crypto.randomUUID())),
	);
	fake(host, "cancel", async (project: string, id?: string) =>
		answer(Object.assign(talkOf(project, id), { running: false })),
	);
	fake(host, "ownsTurn", () => true);
	fake(host, "isRunning", (project: string) =>
		talks.get(project)?.some((talk) => talk.running),
	);
	fake(
		host,
		"prompt",
		async (
			project: string,
			input: { text: string; thinking_level?: string },
			_: unknown,
			id?: string,
		) => {
			const talk = talkOf(project, id);
			prompts.push({
				project,
				conversation: talk.id,
				text: input.text,
				...(input.thinking_level && { thinking: input.thinking_level }),
			});
			talk.messages = [...talk.messages, { role: "user", text: input.text }];
			talk.running = true;
			return answer(talk);
		},
	);
	fake(PiProductionApprovals.prototype, "pending", (project: string) =>
		approvals.get(project),
	);
	fake(
		PiProductionApprovals.prototype,
		"resolve",
		(project: string, id: string, approved: boolean) => {
			resolved.push({ project, id, approved });
			return approvals.delete(project);
		},
	);
	return {
		talkOf,
		approvals,
		prompts,
		resolved,
		/** Pi's answer to the turn that runs. */
		finish(project: string, text: string, id?: string) {
			const talk = talkOf(project, id);
			talk.messages = [...talk.messages, { role: "assistant", text }];
			talk.running = false;
		},
		restore: () => {
			for (const restore of restores.reverse()) restore();
		},
	};
}
