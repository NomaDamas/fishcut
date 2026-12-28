import {
	analysisHash,
	analysisOfVideo,
	orderedSources,
	plainLine,
	sourceName,
	webAddress,
} from "@/entities/project";
import type { ProjectSummary } from "@/shared/api";
import s from "./VideoWall.module.css";

/**
 * The 출처 under a card of 모든 영상 (#2542): the channel of the video this one comes from. It leads back to the
 * conversation that analysed it while the daemon has that analysis, else to the original. It stands beside the card's
 * button, not in it: a link in a button is neither.
 */
export function SourceLine({
	project,
	analyses,
}: {
	project: ProjectSummary;
	analyses?: readonly ProjectSummary[] | undefined;
}) {
	const [source, ...more] = orderedSources(project);
	if (!source) return null;
	const analysis = analysisOfVideo(analyses, source.video_id);
	const address = webAddress(source.url);
	const words = (
		<>
			출처 <bdi>{plainLine(source.channel) ?? sourceName(source)}</bdi>
			{more.length > 0 && ` 외 ${more.length}`}
		</>
	);
	const title = plainLine(source.title) ?? undefined;
	if (analysis)
		return (
			<a
				className={s.source}
				href={analysisHash(analysis.id)}
				title={title}
				data-testid="project-source"
				data-to="analysis"
			>
				{words}
			</a>
		);
	return address ? (
		<a
			className={s.source}
			href={address}
			target="_blank"
			rel="noopener noreferrer"
			title={title}
			data-testid="project-source"
			data-to="original"
		>
			{words}
		</a>
	) : (
		<span className={s.source} title={title} data-testid="project-source">
			{words}
		</span>
	);
}
