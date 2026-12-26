// One picture or video put into a project for a prompt: the file becomes an asset. The dock names it in the draft at once
// (`attachMedia`); a phone keeps its files beside the draft and puts them in when the words are sent (prompt-files.ts).
import { withRequestFiles } from "@fishcut/core/agent";
import { addAssets } from "@/features/edit";
import { daemon } from "@/shared/api";
import { errorMessage } from "@/shared/lib";
import type { UpdateInput } from "./workspace-input.ts";

export interface MediaFile {
	projectId: string;
	file: File;
	/** A paired phone's port: its upload registers the asset by itself. */
	phonePort: boolean;
	signal?: AbortSignal;
}

/** Puts the file into the project; the ID of its asset. */
export async function importFile({
	projectId,
	file,
	phonePort,
	signal,
}: MediaFile): Promise<string> {
	const media = await daemon.importMedia(projectId, file, undefined, signal);
	if (media.kind !== "image" && media.kind !== "video")
		throw new Error("사진이나 영상 파일을 선택하세요.");
	let id = media.asset_id;
	if (!phonePort) {
		const added = addAssets([media]);
		await daemon.apply(projectId, added.commands, "AI 작업실 첨부 가져오기");
		id = added.assetIds[0];
	}
	if (!id) throw new Error("가져온 파일의 에셋 ID를 확인할 수 없습니다.");
	return id;
}

export interface Attachment extends Omit<MediaFile, "signal"> {
	/** The input the line goes into (`inputKeyOf`). */
	inputKey: string | undefined;
	updateInput: UpdateInput;
}

/**
 * Attaches one file to the dock's prompt: what comes of it is written into the inputs the app keeps, as for a prompt on its
 * way (send-prompt.ts). False when the file did not go in; the reason is then on that input.
 */
export async function attachMedia({
	inputKey,
	updateInput,
	...media
}: Attachment): Promise<boolean> {
	updateInput(inputKey, (current) => ({
		...current,
		importing: true,
		error: undefined,
	}));
	try {
		const asset_id = await importFile(media);
		updateInput(inputKey, (current) => ({
			...current,
			importing: false,
			sent: undefined,
			draft: withRequestFiles(current.draft, [
				{ name: media.file.name, asset_id },
			]),
		}));
		return true;
	} catch (error) {
		updateInput(inputKey, (current) => ({
			...current,
			importing: false,
			error: errorMessage(error),
		}));
		return false;
	}
}
