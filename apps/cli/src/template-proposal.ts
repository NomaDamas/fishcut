// A 구성 제안 (glossary, #2542) in the terminal: `agent status` and the terminal chat list the same steps and texts the
// screen does, and both answer it with the daemon's `POST /api/projects/:id/agent/template`.
import type { PiTemplateProposal } from "@fishcut/core/protocol";
import { replaceControlChars as printable } from "@fishcut/core/providers";
import { proposalRows } from "@fishcut/core/templates";

const seconds = (us: number) => (us / 1e6).toFixed(1);

/** One line per step (its part of the reference, what it is, what a video does there), then every other text it installs. */
export const proposalLines = (proposal: PiTemplateProposal): string[] => [
	...proposal.steps.map(
		({ start_us, end_us, label, rule }) =>
			`  ${seconds(start_us)}-${seconds(end_us)}s  ${printable(label)}: ${printable(rule)}`,
	),
	...proposalRows(proposal).flatMap(({ name, texts }) =>
		texts.map((text) => `  ${name}: ${printable(text)}`),
	),
];
