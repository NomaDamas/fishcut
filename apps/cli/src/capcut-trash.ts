// `capcut trash <draft> [--confirm]` (#2084, glossary 초안 삭제): a finished CapCut draft folder moved to the macOS Trash.
// The same daemon call as the card menu of a 완료 영상 (`GET|POST /api/projects/:id/capcut-trash`): this file only names
// the draft project of the draft, opens it in the daemon and sends the call; every rule (a complete publish record,
// CapCut closed, the draft not open, not in CapCut's cloud, a folder of CapCut's drafts root) is the daemon's.
// Without `--confirm` it asks the daemon whether the draft would be moved and says why not; nothing is changed.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { DRAFT_LINK_FILE } from "@fishcut/core/capcut/draft-sync";
import { userPath } from "./capcut-edit/engine.ts";
import { DraftHistory, type HistoryOptions } from "./capcut-edit/history.ts";
import { capcutFailure, DaemonClient } from "./client.ts";

export interface TrashIo {
	out(text: string): void;
	cwd: string;
}

interface Check {
	can: boolean;
	draft?: string;
	code?: string;
	message?: string;
}

export async function runTrash(
	args: readonly string[],
	o: HistoryOptions & { confirm: boolean; json: boolean },
	io: TrashIo & { notice?: (line: string) => void },
): Promise<number> {
	const [target, ...extra] = args;
	if (!target || extra.length > 0)
		throw capcutFailure(
			"usage",
			"capcut trash takes one draft folder and --confirm (without it, it only says whether the draft would be moved)",
		);
	const draft = userPath(target, io.cwd);
	const endpoint = DraftHistory.endpoint(o);
	const dir = DraftHistory.dirOf(endpoint.dataDir, draft);
	// a draft project is where a publish record of this draft's video lives: without one nothing went out through Fishcut
	if (!existsSync(join(dir, DRAFT_LINK_FILE)))
		throw capcutFailure(
			"not_found",
			`${draft} has no Fishcut draft project in ${endpoint.dataDir}, so no video of it went out through Fishcut; nothing was moved`,
		);
	const client = new DaemonClient(endpoint);
	await client.ensure({
		start: true,
		...(io.notice ? { notice: io.notice } : {}),
	});
	const opened = await client.requestOk("POST", "/api/projects/open", {
		path: dir,
	});
	const id = (opened.project as { id: string }).id;
	const base = `/api/projects/${encodeURIComponent(id)}/capcut-trash`;
	if (!o.confirm) {
		const answer = await client.requestOk("GET", base);
		const check = answer.trash as Check;
		if (o.json) io.out(JSON.stringify({ ok: check.can, ...check }));
		else if (check.can)
			io.out(
				`${check.draft} would be moved to the Trash. Quit CapCut first, then run it again with --confirm`,
			);
		else
			io.out(`${draft} would not be moved: ${check.message} (${check.code})`);
		return check.can ? 0 : 1;
	}
	const answer = await client.requestOk("POST", base, { confirm: true });
	const trashed = answer.trashed as { draft: string; trashed_at: string };
	if (o.json) io.out(JSON.stringify({ ok: true, ...trashed }));
	else
		io.out(
			`moved ${trashed.draft} to the Trash (${trashed.trashed_at}); put it back from the Trash to open it in CapCut again`,
		);
	return 0;
}
