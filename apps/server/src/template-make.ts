// 「템플릿 만들기」 (#2542): the person's answer to a 구성 제안. The template is built again from what the conversation keeps
// and installed by the same step as `skills install`. The request names a proposal and nothing else: what is written comes
// from the daemon's own journal and analysis, so the loopback port may ask for it although `skills install`, which takes a
// folder of the caller's choice, answers on the socket only. No chat tool reaches this.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ReferenceTemplateError } from "@fishcut/core/templates/reference-template";
import { writeNewFolder } from "@fishcut/core/templates/template-folder";
import { ApiError, apiError, safeDiagnostic } from "./errors.ts";
import type { Project } from "./project.ts";
import type { RouteContext } from "./route-context.ts";
import { skillNameTaken } from "./skill-install.ts";
import { installSkillFolder } from "./skill-routes.ts";
import {
	lastProposal,
	MADE_ENTRY,
	type StoredProposal,
	templateOf,
	templateReading,
} from "./template-proposal.ts";

// Read by the model with the person's next message. The text is fixed, like the other notices of the journal: nothing the
// model or the video said is put into it.
const MADE_NOTICE =
	"Fishcut notice, automatic and not typed by the user: the user made the template from your last template_propose, and it is installed under the name you gave it. An installed template is not replaced: when the user wants a change, propose it under another name.";

const changed = (why: string) =>
	apiError(
		409,
		"template_analysis_changed",
		`the analysis is not the one this proposal was checked against (${why}); ask for a new proposal in the conversation`,
	);

/** The files of the proposal's template, or a refusal when the analysis under it is another one now. */
function filesOf(project: Project, proposal: StoredProposal) {
	try {
		const reading = templateReading(project, proposal.reference_id);
		if (reading.read_from !== proposal.read_from)
			throw changed("it was read again since");
		return templateOf(proposal, reading).files;
	} catch (error) {
		if (error instanceof ApiError && error.status === 409) throw error;
		// the reference or its analysis is gone or cannot be read, or this version refuses the template
		if (error instanceof ApiError || error instanceof ReferenceTemplateError)
			throw changed(safeDiagnostic(error));
		throw error;
	}
}

/**
 * Makes and installs the template of proposal `id`, the last one of the conversation, and returns its name. Everything
 * from the check to the journal's record runs without an await while no turn runs, so a second press finds it made and
 * no turn writes in between.
 */
export function makeProposedTemplate(
	ctx: Pick<RouteContext, "agent" | "analysis" | "jobs" | "projects">,
	project: Project,
	conversation: string,
	id: string,
): Promise<string> {
	return ctx.agent().betweenTurns(project.id, conversation, (journal) => {
		const last = lastProposal(journal.getBranch());
		if (last?.proposal.id !== id)
			throw apiError(
				409,
				"template_proposal_replaced",
				"this is not the last proposal of the conversation; read the conversation again",
			);
		if (last.made)
			throw apiError(
				409,
				"template_already_made",
				"the template of this proposal was already made",
			);
		const { proposal } = last;
		if (skillNameTaken(ctx.jobs.dataDir, proposal.name))
			throw apiError(
				409,
				"template_name_taken",
				`a skill named ${proposal.name} is already installed and is not replaced; ask for a proposal under another name`,
			);
		const files = filesOf(project, proposal);
		const folder = mkdtempSync(join(tmpdir(), "fishcut-template-"));
		try {
			writeNewFolder(join(folder, proposal.name), files);
			installSkillFolder(ctx, join(folder, proposal.name));
		} finally {
			rmSync(folder, { recursive: true, force: true });
		}
		try {
			journal.appendCustomMessageEntry(MADE_ENTRY, MADE_NOTICE, false, { id });
		} catch (error) {
			// the template is installed: the answer says so, and another press finds the name taken
			console.error("the conversation could not record the made template", {
				error: safeDiagnostic(error),
			});
		}
		return proposal.name;
	});
}
