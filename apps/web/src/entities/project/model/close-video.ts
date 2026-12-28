import { agentName } from "@fishcut/core/agent";
import { DaemonError, daemon, type ProjectSummary } from "@/shared/api";
import { versionsOpen } from "../lib/versions.ts";

/** One that is out already is what was asked for: the answer to an earlier press was lost, or another window did it. */
const close = (id: string): Promise<unknown> =>
	daemon.closeProject(id).catch((error) => {
		if (!(error instanceof DaemonError && error.code === "project_not_open"))
			throw error;
	});

/**
 * 목록에서 빼기 of a video: the open versions of it go first, since each one left open would become a card of its own. The
 * files stay. The daemon refuses a project with a turn in it, so a video with versions is asked about as a whole before
 * any of it goes: a phone could not put back the ones that went.
 */
export async function closeVideo(
	projects: readonly ProjectSummary[],
	video: ProjectSummary,
): Promise<void> {
	const versions = versionsOpen(projects, video).map((v) => v.id);
	if (versions.length > 0) {
		const { activity } = await daemon.agentActivity();
		const at = activity.find((a) =>
			[video.id, ...versions].includes(a.project_id),
		);
		if (at)
			throw new Error(
				`${agentName(at.by)}가 이 영상이나 이 영상의 버전에서 작업 중입니다. 끝난 뒤에 뺄 수 있습니다.`,
			);
	}
	await Promise.all(versions.map(close));
	await close(video.id);
}
