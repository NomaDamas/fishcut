// The 출처 of a project in its 프로젝트 정보 (#2542): the video its template was made from and the ones it refers to, each
// with a link to the original and, when this computer still has its analysis, the way back to that conversation.
import type { ProjectSourceRole } from "@fishcut/core/protocol";
import { useEffect, useState } from "react";
import {
	type AnalysisProject,
	analysisOfVideo,
	orderedSources,
	plainLine,
	sourceName,
	splitAnalyses,
	webAddress,
} from "@/entities/project";
import { daemon, type ProjectSummary } from "@/shared/api";
import { whileLive } from "@/shared/lib/while-live.ts";
import { Button } from "@/shared/ui";
import s from "./AiDock.module.css";

const roleLabel = (role: ProjectSourceRole) =>
	role === "template" ? "템플릿의 원본" : "레퍼런스";

const dayOf = (iso: string | null): string | null => {
	const at = iso ? new Date(iso) : undefined;
	return at && !Number.isNaN(at.getTime())
		? at.toLocaleDateString("ko-KR")
		: null;
};

export function ProjectSources({
	project,
	analyses,
	onAnalysis,
}: {
	project: ProjectSummary;
	/** The analyses the start window read; an editor window has no list and reads it here. */
	analyses?: readonly ProjectSummary[] | undefined;
	onAnalysis?: ((projectId: string) => void) | undefined;
}) {
	const sources = orderedSources(project);
	const [found, setFound] = useState<AnalysisProject[]>([]);
	const reads =
		sources.length > 0 && analyses === undefined && onAnalysis !== undefined;
	useEffect(() => {
		if (!reads) return;
		return whileLive(
			daemon.listProjects(),
			(rows) => setFound(splitAnalyses(rows).analyses),
			() => setFound([]),
		);
	}, [reads]);
	if (sources.length === 0) return null;
	return (
		<section
			className={s.sources}
			aria-labelledby="ai-dock-sources-title"
			data-testid="project-sources"
		>
			<h3 id="ai-dock-sources-title">출처</h3>
			<ul>
				{sources.map((source) => {
					const address = webAddress(source.url);
					const name = <bdi>{sourceName(source)}</bdi>;
					const channel = source.title ? plainLine(source.channel) : null;
					const analysis = analysisOfVideo(analyses ?? found, source.video_id);
					const about = [roleLabel(source.role), dayOf(source.recorded_at)];
					return (
						<li key={`${source.role} ${source.video_id}`}>
							{address ? (
								<a href={address} target="_blank" rel="noopener noreferrer">
									{name}
								</a>
							) : (
								name
							)}
							<span className={s.sourceAbout}>
								{channel && (
									<>
										<bdi>{channel}</bdi>
										{", "}
									</>
								)}
								{about.filter(Boolean).join(", ")}
							</span>
							{analysis && onAnalysis && (
								<Button onClick={() => onAnalysis(analysis.id)}>
									분석 대화 열기
								</Button>
							)}
						</li>
					);
				})}
			</ul>
		</section>
	);
}
