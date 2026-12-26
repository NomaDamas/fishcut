// The side of 영상 분석 (#2542), inside the view's card: the analyses made so far, or the opened one's 출처, the person's
// 내 메모 on it (#2859), its template and the videos made from that 출처. All of it is a field of a project summary except
// the memo and the views of those videos, which `/api/discover` answers. The titles and channel names are another
// person's words: they are drawn as plain text and their links open outside the app.
import type { ShelfEntry } from "@fishcut/core/discovery/shelf";
import { findFrame } from "@fishcut/core/templates";
import { useEffect, useRef, useState } from "react";
import {
	type AnalysisProject,
	analysisHash,
	analysisSource,
	foldVersions,
	plainLine,
	sortProjects,
	sourceName,
	videosFromSource,
	webAddress,
} from "@/entities/project";
import { daemon, type ProjectSummary } from "@/shared/api";
import {
	skillLabel,
	skillsChanged,
	useSkillCatalog,
} from "@/shared/api/skills.ts";
import { lastOpenedLabel, openSkillSettings } from "@/shared/lib";
import { AnalysisIcon, Button, Skeleton, SkeletonRows } from "@/shared/ui";
import { discover } from "../lib/discover.ts";
import { madeNumbers, viewsLine } from "../lib/made-numbers.ts";
import { AnalysisMemo } from "./AnalysisMemo.tsx";
import s from "./AnalysisPage.module.css";
import { ProjectPoster } from "./posters.tsx";

const NONE = "아직 없음";

/** A video's length as people say it: "13초", "1분 5초". */
export function lengthLabel(seconds: number): string | null {
	if (!Number.isFinite(seconds) || seconds <= 0) return null;
	const total = Math.max(1, Math.round(seconds));
	const minutes = Math.floor(total / 60);
	const rest = total % 60;
	return [minutes && `${minutes}분`, (rest || !minutes) && `${rest}초`]
		.filter(Boolean)
		.join(" ");
}

/**
 * The analysed video's own first picture: the downloaded reference, served by the daemon (nothing is asked of the site it
 * came from). Its place stays, with the view's icon, until the reference is there or when it does not open.
 */
function SourcePicture({
	project,
	className,
	onLength,
}: {
	project: AnalysisProject;
	className: string | undefined;
	onLength?(seconds: number): void;
}) {
	const { reference_id } = project.analysis;
	const src = reference_id
		? `${daemon.mediaUrl(project.id, reference_id)}#t=0.1`
		: null;
	const [failed, setFailed] = useState<string | null>(null);
	return (
		<span className={className} aria-hidden="true">
			{src && src !== failed ? (
				<video
					src={src}
					preload="metadata"
					muted
					playsInline
					tabIndex={-1}
					data-testid="analysis-picture"
					onLoadedMetadata={(e) => onLength?.(e.currentTarget.duration)}
					onError={() => setFailed(src)}
				/>
			) : (
				<AnalysisIcon size={20} />
			)}
		</span>
	);
}

export function AnalysisRail({
	current,
	analyses,
	videos,
	error,
	canStart,
	onOpen,
	onOpenProject,
	onUseTemplate,
}: {
	/** The opened analysis; undefined lists the ones made so far. */
	current: AnalysisProject | undefined;
	/** Null until the list is read. */
	analyses: AnalysisProject[] | null;
	/** The person's videos: those from the same 출처 are listed. */
	videos: readonly ProjectSummary[];
	error: string | null;
	/** False on the remote address: it starts nothing, and the memo is only read there. */
	canStart: boolean;
	/** An analysis was picked here (its link does the going). */
	onOpen(): void;
	onOpenProject(project: ProjectSummary): void;
	onUseTemplate(skill: string): void;
}) {
	const folded = foldVersions(videos);
	const { skills, loaded } = useSkillCatalog();
	// `analysis.skill` is a record: the skill may have been removed since. Where the list is not read it is all there is
	const hasTemplate = (skill: string | null) =>
		skill !== null && (!loaded || skills.some((item) => item.name === skill));
	if (current)
		return (
			<aside
				className={s.rail}
				aria-label="출처"
				data-testid="analysis-rail"
				data-analysis={current.id}
			>
				<Source key={current.id} project={current} />
				<AnalysisMemo
					key={`memo-${current.id}`}
					source={analysisSource(current)}
					remote={!canStart}
				/>
				<Template
					skill={current.analysis.skill}
					canStart={canStart}
					onUse={onUseTemplate}
				/>
				<MadeVideos
					key={`made-${current.id}`}
					videoId={current.analysis.video_id}
					projects={videos}
					remote={!canStart}
					videos={sortProjects(
						videosFromSource(folded, current.analysis.video_id),
						"recent",
					)}
					onOpenProject={onOpenProject}
				/>
			</aside>
		);
	return (
		<aside
			className={s.rail}
			aria-labelledby="analysis-list-title"
			data-testid="analysis-rail"
		>
			<h2 className={s.head} id="analysis-list-title">
				분석한 영상
			</h2>
			{analyses === null ? (
				error ? (
					<p className={s.quiet} role="alert">
						{error}
					</p>
				) : (
					<Skeleton label="분석한 영상 불러오는 중">
						<SkeletonRows picture />
					</Skeleton>
				)
			) : analyses.length === 0 ? (
				<p className={s.quiet}>{NONE}</p>
			) : (
				<ul className={s.list}>
					{sortProjects(analyses, "recent").map((item) => {
						// `sortProjects` hands the same projects back
						const project = item as AnalysisProject;
						const source = analysisSource(project);
						const channel = source.title && plainLine(source.channel);
						const made = videosFromSource(
							folded,
							project.analysis.video_id,
						).length;
						return (
							<li key={project.id}>
								<a
									className={s.row}
									href={analysisHash(project.id)}
									onClick={onOpen}
									data-analysis={project.id}
								>
									<SourcePicture project={project} className={s.thumb} />
									<span className={s.words}>
										<strong className={s.title}>
											<bdi>{sourceName(source)}</bdi>
										</strong>
										{channel && (
											<span className={s.quietLine}>
												<bdi>{channel}</bdi>
											</span>
										)}
										<span className={s.quietLine}>
											{[
												// brought by a 프로젝트 묶음 beside the one the link opens
												project.analysis.copy && "사본",
												hasTemplate(project.analysis.skill)
													? "템플릿 1개"
													: "템플릿 없음",
												made > 0 && `영상 ${made}개`,
											]
												.filter(Boolean)
												.join(", ")}
										</span>
									</span>
								</a>
							</li>
						);
					})}
				</ul>
			)}
		</aside>
	);
}

function Source({ project }: { project: AnalysisProject }) {
	const [seconds, setSeconds] = useState(Number.NaN);
	const source = analysisSource(project);
	const channel = source.title && plainLine(source.channel);
	const length = lengthLabel(seconds);
	const address = webAddress(source.url);
	return (
		<section aria-labelledby="analysis-source-title">
			<h2 className={s.head} id="analysis-source-title">
				출처
			</h2>
			<div className={s.source}>
				<SourcePicture
					project={project}
					className={s.picture}
					onLength={setSeconds}
				/>
				<div className={s.words}>
					<strong className={s.title} data-testid="analysis-source-name">
						<bdi>{sourceName(source)}</bdi>
					</strong>
					{channel && (
						<span className={s.quietLine}>
							<bdi>{channel}</bdi>
						</span>
					)}
					{length && <span className={s.quietLine}>{length}</span>}
					{address && (
						<a
							className={s.link}
							href={address}
							target="_blank"
							rel="noopener noreferrer"
							data-testid="analysis-source-link"
						>
							원본 열기
						</a>
					)}
				</div>
			</div>
		</section>
	);
}

/** The template made from the analysis: its name, its `@name` where skills are shown, and a new video with it. */
function Template({
	skill,
	canStart,
	onUse,
}: {
	skill: string | null;
	canStart: boolean;
	onUse(skill: string): void;
}) {
	const { skills, loaded, error } = useSkillCatalog();
	const found = skills.find((item) => item.name === skill);
	// 「템플릿 만들기」, here or in the terminal, installs the skill while this window has the older lists: read them once more
	// for a name they do not know
	const asked = useRef<string | null>(null);
	useEffect(() => {
		if (!skill || !loaded || found || asked.current === skill) return;
		asked.current = skill;
		skillsChanged();
	}, [skill, loaded, found]);
	const missing = loaded && !found;
	const off = found?.enabled === false;
	return (
		<section
			className={s.part}
			aria-labelledby="analysis-template-title"
			data-testid="analysis-template"
		>
			<h2 className={s.head} id="analysis-template-title">
				템플릿
			</h2>
			{skill ? (
				<>
					<p className={s.template}>
						<strong>
							{(found && skillLabel(found)) || findFrame(skill)?.label || skill}
						</strong>
						{found ? (
							<button
								type="button"
								className={s.handle}
								title="스킬 설정 열기"
								onClick={() => openSkillSettings(skill)}
							>
								@{skill}
							</button>
						) : null}
					</p>
					{missing || off || error ? (
						<p className={s.quiet} role="status">
							{off ? "사용 중지" : missing ? "설치되어 있지 않음" : error}
						</p>
					) : canStart && found ? (
						<Button
							variant="primary"
							className={s.use}
							data-testid="analysis-use-template"
							onClick={() => onUse(skill)}
						>
							이 템플릿으로 새 영상
						</Button>
					) : null}
				</>
			) : (
				<p className={s.quiet}>{NONE}</p>
			)}
		</section>
	);
}

/**
 * The 레퍼런스 보관함, for the views of the rows. It reads the publish records and the project folders, so it is read for
 * other rows (`rows` names them, "" for nothing to read) and when the window comes back to the front, not for every new
 * list of videos: an edit anywhere makes one. A read that fails leaves what was there: the list does not wait for it.
 */
function useShelf(rows: string) {
	const [entries, setEntries] = useState<ShelfEntry[]>([]);
	useEffect(() => {
		if (!rows) return;
		let asked = 0;
		const read = () => {
			const mine = ++asked;
			discover<{ entries: ShelfEntry[] }>(
				"shelf",
				undefined,
				() => undefined,
			).then(
				(answer) => {
					// a later read, or another set of rows, has the say
					if (mine === asked) setEntries(answer.entries);
				},
				() => {},
			);
		};
		read();
		window.addEventListener("focus", read);
		return () => {
			asked++;
			window.removeEventListener("focus", read);
		};
	}, [rows]);
	return entries;
}

function MadeVideos({
	videoId,
	videos,
	projects,
	remote,
	onOpenProject,
}: {
	videoId: string;
	/** The rows: the videos made from this 출처. */
	videos: ProjectSummary[];
	/** Every video, the versions of the rows too. */
	projects: readonly ProjectSummary[];
	remote: boolean;
	onOpenProject(project: ProjectSummary): void;
}) {
	// which videos the rows are, whatever their order; the remote address cannot read the 보관함
	const rows =
		remote || videos.length === 0
			? ""
			: [videoId, ...videos.map((video) => video.id).sort()].join("\n");
	const shelf = useShelf(rows);
	const numbers = madeNumbers(shelf, videoId, videos, projects);
	return (
		<section
			className={s.part}
			aria-labelledby="analysis-videos-title"
			data-testid="analysis-videos"
		>
			<h2 className={s.head} id="analysis-videos-title">
				이 출처로 만든 영상
			</h2>
			{videos.length === 0 ? (
				<p className={s.quiet}>{NONE}</p>
			) : (
				<ul className={s.made}>
					{videos.map((project) => {
						const opened = lastOpenedLabel(project.opened_at);
						const views = viewsLine(numbers.get(project.id));
						return (
							<li key={project.id}>
								<button
									type="button"
									className={s.row}
									title={project.path}
									data-project-id={project.id}
									onClick={() => onOpenProject(project)}
								>
									<span className={s.poster}>
										<ProjectPoster project={project} />
									</span>
									<span className={s.words}>
										<strong className={s.title}>{project.name}</strong>
										{views ? (
											<span
												className={s.views}
												data-tone={views.tone}
												data-testid="analysis-video-views"
											>
												{views.words}
											</span>
										) : (
											opened && <span className={s.quietLine}>{opened}</span>
										)}
									</span>
								</button>
							</li>
						);
					})}
				</ul>
			)}
		</section>
	);
}
