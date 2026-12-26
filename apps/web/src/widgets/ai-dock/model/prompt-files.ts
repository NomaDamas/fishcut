// The photos and videos that go with a phone's prompt (#2718). Until the words are sent they are the phone's own files, in
// the app's inputs beside the draft: each can be taken out again, and nothing has been stored anywhere. Then they go
// first, one after the other: into the project, or, where Pi has still to make one, to the daemon, which keeps them for
// it. The request names each by its asset. What did not arrive comes back into the prompt with the words.
import {
	PI_REQUEST_FILES_MAX,
	type PiRequestFile,
	splitRequest,
} from "@fishcut/core/agent";
import { DaemonError } from "@/shared/api";
import { errorMessage } from "@/shared/lib";
import type { AgentWorkspaceInput } from "./workspace-input.ts";

export interface PromptFile {
	readonly file: File;
	/** The asset it is; undefined until the daemon has the file. */
	readonly assetId?: string;
}

/** What adding these changes in a prompt. One takes so many: what is over that stays out, and the prompt says so. */
export function withAdded(
	{ files = [] }: Pick<AgentWorkspaceInput, "files">,
	added: readonly File[],
): Pick<AgentWorkspaceInput, "files" | "error"> {
	const all = [...files, ...added.map((file) => ({ file }))];
	return {
		files: all.slice(0, PI_REQUEST_FILES_MAX),
		error:
			all.length > PI_REQUEST_FILES_MAX
				? `사진과 영상은 ${PI_REQUEST_FILES_MAX}개까지 보낼 수 있습니다.`
				: undefined,
	};
}

/** What taking one out changes. */
export const withoutFile = (
	{ files = [] }: Pick<AgentWorkspaceInput, "files">,
	gone: PromptFile,
): Pick<AgentWorkspaceInput, "files" | "error"> => ({
	files: files.filter((one) => one !== gone),
	error: undefined,
});

/** What a request whose files are still on their way says; undefined once the daemon has them all. */
export function filesOnTheirWay({
	sentFiles = [],
}: Pick<AgentWorkspaceInput, "sentFiles">): string | undefined {
	const arrived = sentFiles.filter((one) => one.assetId).length;
	if (arrived === sentFiles.length) return undefined;
	const count = sentFiles.length > 1 && `${arrived + 1}/${sentFiles.length}`;
	return ["첨부 보내는 중", count].filter(Boolean).join(" ");
}

/** What this page has sent, by its asset: a conversation shows the picture itself, and after a reload its name. */
const pictures = new Map<string, File>();

/** A file as a conversation shows it. */
export interface SaidFile {
	name: string;
	file?: File | undefined;
}

/** The words of a request, the files that went with it, and the reference it was about. */
export function saidWith(text: string) {
	const said = splitRequest(text);
	return {
		...said,
		files: said.files.map(
			({ name, asset_id }): SaidFile => ({
				name,
				file: pictures.get(asset_id),
			}),
		),
	};
}

const uploads = new Map<string | undefined, AbortController>();

/** Stops the files of this input's request; false when none are on their way. */
export function stopFiles(inputKey: string | undefined): boolean {
	const upload = uploads.get(inputKey);
	upload?.abort();
	return upload !== undefined;
}

/** Why a file did not go in. What the daemon says of one it cannot read is English, and does not say which. */
const refusal = (error: unknown): string =>
	error instanceof DaemonError && error.code === "unsupported_media"
		? "사진이나 영상으로 읽을 수 없는 파일입니다."
		: errorMessage(error);

/**
 * Sends what the daemon does not have yet with `put`, which answers the asset's ID. `onArrived` has the list after each
 * one. Undefined when the person stopped it; what could not go in is named in the error.
 */
export async function sendFiles(
	inputKey: string | undefined,
	files: readonly PromptFile[],
	put: (file: File, signal: AbortSignal) => Promise<string>,
	onArrived: (files: readonly PromptFile[]) => void,
): Promise<PiRequestFile[] | undefined> {
	const upload = new AbortController();
	uploads.set(inputKey, upload);
	let now = files;
	const named: PiRequestFile[] = [];
	try {
		for (const one of files) {
			const { file } = one;
			const assetId = one.assetId ?? (await put(file, upload.signal));
			named.push({ name: file.name, asset_id: assetId });
			if (one.assetId) continue;
			pictures.set(assetId, file);
			now = now.map((other) => (other === one ? { file, assetId } : other));
			onArrived(now);
		}
		return upload.signal.aborted ? undefined : named;
	} catch (error) {
		if (upload.signal.aborted) return undefined;
		const name = files[named.length]?.file.name;
		throw new Error([name, refusal(error)].filter(Boolean).join(": "));
	} finally {
		uploads.delete(inputKey);
	}
}

const addresses = new WeakMap<File, string>();

/** An address the page can draw the file from. It stays while the page does, as the file itself does (`pictures`). */
export function fileAddress(file: File): string {
	const address = addresses.get(file) ?? URL.createObjectURL(file);
	addresses.set(file, address);
	return address;
}
