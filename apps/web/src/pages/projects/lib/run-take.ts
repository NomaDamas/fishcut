// 가져가 분석 on a phone, step by step (#2717): save the candidate with its memo, make the video when it is a new one,
// attach the source note, download. What is done stays done on the take, so 「다시 시도」 goes on from there and never
// makes a second new video, also when the answer to the first one was lost.
import type { DiscoveryCandidateView } from "@fishcut/core/discovery";
import { downloadable } from "./discovery-views.ts";
import { projectNameOf } from "./phone-references.ts";

export interface Take {
	candidate: Pick<DiscoveryCandidateView, "id" | "url" | "title">;
	/** The memo as it is written; undefined when it is what the candidate has saved. */
	notes: string | undefined;
	/** The candidate is saved with `notes`. */
	saved: boolean;
	/** The video it goes into; none yet for a new one. */
	projectId: string | undefined;
	/** That video's name, as a line about the take says it. */
	name: string;
	/** What the request for a new video is called: the daemon answers the same one for it again. */
	request: string;
	/** The video is one that this take made. */
	made?: boolean;
}

export interface TakePort {
	save(
		candidate: Take["candidate"],
		notes: string | undefined,
	): Promise<unknown>;
	make(
		name: string | undefined,
		request: string,
	): Promise<{ id: string; name: string }>;
	attach(candidate: Take["candidate"], projectId: string): Promise<unknown>;
	/** Is this the refusal of a video that is not in the lists any more? */
	gone(error: unknown): boolean;
	/** The reference asset's id. */
	download(
		projectId: string,
		candidate: Take["candidate"],
	): Promise<string | undefined>;
}

export async function runTake(
	port: TakePort,
	take: Take,
): Promise<{ projectId: string; referenceId: string | undefined }> {
	if (!take.saved) {
		await port.save(take.candidate, take.notes);
		take.saved = true;
	}
	const make = async () => {
		const { id, name } = await port.make(
			projectNameOf(take.candidate.title),
			take.request,
		);
		Object.assign(take, { projectId: id, name, made: true });
		return id;
	};
	const earlier = take.made;
	let projectId = take.projectId ?? (await make());
	try {
		await port.attach(take.candidate, projectId);
	} catch (error) {
		// the video an earlier try made may have been taken out of the lists since: then it is a new one again
		if (!earlier || !port.gone(error)) throw error;
		projectId = await make();
		await port.attach(take.candidate, projectId);
	}
	const referenceId = downloadable(take.candidate)
		? await port.download(projectId, take.candidate)
		: undefined;
	return { projectId, referenceId };
}
