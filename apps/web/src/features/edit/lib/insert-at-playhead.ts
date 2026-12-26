import type { VideoDocument } from "@fishcut/core/document";
import type { DocumentEditor } from "../model/editor.ts";
import { insertAssets } from "./commands.ts";

/** Where an insert goes: the open document, its editor, the playhead and the selection. */
export interface InsertInto {
	doc: VideoDocument;
	editor: DocumentEditor;
	playback: { readonly state: { readonly time_us: number } };
	selection: { select(id: string): void };
}

/** Puts bin assets at the playhead as one history step named `label` and selects the result; false when none could go in. */
export async function insertAtPlayhead(
	{ doc, editor, playback, selection }: InsertInto,
	assetIds: readonly string[],
	label: string,
	options?: Parameters<typeof insertAssets>[3],
): Promise<boolean> {
	const { commands, showId } = insertAssets(
		doc,
		assetIds,
		playback.state.time_us,
		options,
	);
	if (commands.length === 0) return false;
	const applied = await editor.apply(commands, label);
	if (applied && showId) selection.select(showId);
	return true;
}
