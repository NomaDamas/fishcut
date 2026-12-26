// `draft.link` (glossary 초안 연결, 소리 기록, #1533): link the project to a CapCut draft and record the sounds the draft
// uses. The command takes plain data only: the caller hashes the files and looks a sound up in the library, because
// a command reads no file. One call per draft is both the first link and every later update, so the CLI's
// `capcut link` (a backfill) and the sound-adding edits send the same command.
//
// Merge rule: a link is found by its draft path. Its `linked_at` and the `recorded_at` of every record stay as they
// were; a record with a key already there is replaced by the new facts (a hash found later, a better origin); a
// record the call does not mention stays (the draft may have dropped the sound, the video was still made from it).
// When the result is the same as what the project holds, the document is returned as it was: no history entry.
import type {
	DraftLink,
	DraftSound,
	VideoDocument,
} from "../document/index.ts";
import { defined, type Json } from "../kernel/index.ts";
import { CommandHandler } from "./command.ts";
import { isObject, type Params } from "./params.ts";
import { badParam, type CommandContext } from "./types.ts";

/** The sounds of a call, each at least an object with a string `key` (the document check reads the rest). */
function incomingSounds(raw: Json | undefined): readonly DraftSound[] {
	if (!Array.isArray(raw)) return badParam("sounds", "sounds must be an array");
	raw.forEach((s, i) => {
		if (!isObject(s) || typeof s.key !== "string" || s.key === "")
			badParam(`sounds[${i}].key`, "every sound needs a non-empty key");
	});
	return raw as unknown as readonly DraftSound[];
}

/** The link after the call: the old one with the new facts laid over it, or a new one. Pure. */
export function mergeDraftLink(
	old: DraftLink | undefined,
	next: {
		readonly path: string;
		readonly name: string;
		readonly draft_id?: string;
		readonly linked_at: string;
		readonly sounds: readonly DraftSound[];
	},
): DraftLink {
	const before = old?.sounds ?? [];
	const byKey = new Map(next.sounds.map((s) => [s.key, s]));
	const sounds: DraftSound[] = before.map((b) => {
		const n = byKey.get(b.key);
		byKey.delete(b.key);
		return n ? { ...n, recorded_at: b.recorded_at } : b;
	});
	for (const n of next.sounds) if (byKey.has(n.key)) sounds.push(n);
	const draft_id = next.draft_id ?? old?.draft_id;
	return {
		path: next.path,
		name: next.name,
		...defined({ draft_id }),
		linked_at: old?.linked_at ?? next.linked_at,
		sounds,
	};
}

export class LinkDraftCommand extends CommandHandler {
	readonly type = "draft.link";
	readonly description =
		"Link the project to a CapCut draft and record the sounds the draft uses (add or update; nothing is removed)";
	readonly params = {
		path: "The draft folder, canonical absolute path (the link's key)",
		name: "The draft's name",
		draft_id: "The draft's own id (optional, information only)",
		linked_at: "ISO time of this call; kept only for a first link",
		sounds:
			"List of {key, name, path, sha256?, origin, reference_id?, source?, recorded_at}; a record with a known key is updated",
	};

	run(doc: VideoDocument, p: Params, _ctx: CommandContext): VideoDocument {
		const path = p.string("path");
		const name = p.string("name");
		const draft_id = p.optString("draft_id");
		const linked_at = p.string("linked_at");
		const sounds = incomingSounds(p.raw("sounds"));
		p.done();
		const links = doc.draft_links ?? [];
		const index = links.findIndex((l) => l.path === path);
		const old = index < 0 ? undefined : links[index];
		const merged = mergeDraftLink(old, {
			path,
			name,
			...defined({ draft_id }),
			linked_at,
			sounds,
		});
		if (old && JSON.stringify(old) === JSON.stringify(merged)) return doc;
		const draft_links =
			index < 0 ? [...links, merged] : links.with(index, merged);
		return { ...doc, draft_links };
	}
}
