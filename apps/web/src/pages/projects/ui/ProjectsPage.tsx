// The start window's card for 홈, 모든 영상 and 레퍼런스 찾기 (#634 #770 #804): the toolbar and the page. The app draws the
// window's frame around it (widgets/workspace-nav WorkspaceWindow: the sidebar, its toggle, the 찾기 창) and reads the
// list of projects once for the frame, this card and the AI 작업실, so nothing here starts over when the view changes.
//   홈         the start screen (#774): one template card (a frame + script style, with its example poster) starts a
//              project in one step; the continue row lists the last-opened projects. The daemon picks the new project's folder (#1017,
//              <projects-dir>/<yymmdd>-<hhmm>, #1733); creating sends frame.apply (frame and style), the same command
//              `create --frame --style` sends, and for a HyperFrames frame starts its
//              composition (job composition.start). 기존 폴더 열기 is the secondary way in. Every "새 영상" (the tile,
//              the toolbar button, the 찾기 창's row) makes an empty document the same way (lib/start-project.ts, #1732).
//   모든 영상   the projects the daemon has open (CLI-opened ones too), as posters (ui/VideoWall.tsx, #1733), in two tabs:
//              진행 중 and 완료 (#2083). Its toolbar holds the field that filters the wall (the app keeps its text, so it is
//              there after a visit to 지표). A card opens its project through the daemon's open too, so `opened_at`
//              (마지막으로 연 시각) is the newest. The sidebar's count and the home's continue row are the projects in progress.
//   AI 작업실  not a view: a panel on the right of the card, on every view above (#1956). The app builds it (widgets/ai-dock)
//              and hands it in as `dock`; this page only gives it the toolbar slot (the right end, #2116) and the column
//              beside the page.
// 영상 분석 (AnalysisPage.tsx, #2542) and the 지표 page (pages/metrics) are separate cards in the same frame; channel and template pages remain unimplemented.
import { type FormEvent, type ReactNode, useEffect, useState } from "react";
import { foldVersions, matchesProject, splitByDone } from "@/entities/project";
import {
	cardPosterUrl,
	homeTemplateGroups,
	StylePoster,
	templateCards,
} from "@/entities/template-card";
import { BundleImport } from "@/features/project-bundle";
import type { ProjectSummary } from "@/shared/api";
import { canViewSkills, useSkillCatalog } from "@/shared/api/skills.ts";
import { canPickFolder, openSkillSettings, pickFolder } from "@/shared/lib";
import {
	Button,
	NextIcon,
	PlusIcon,
	SearchIcon,
	Skeleton,
	SkeletonLine,
	SkeletonPoster,
	SkillIcon,
} from "@/shared/ui";
import { sortProjects } from "../lib/sort-projects.ts";
import type { ProjectStarter } from "../lib/start-project.ts";
import { DiscoveryPage, type ReferenceSearch } from "./DiscoveryPage.tsx";
import {
	BlueprintPoster,
	FrameName,
	frameName,
	ProjectPoster,
} from "./posters.tsx";
import tile from "./TemplateSource.module.css";
import { VideoWall } from "./VideoWall.tsx";

/** How many recent projects the home screen's continue row shows. */
const CONTINUE_MAX = 4;

export type ProjectsView = "home" | "videos" | "references";

export interface ProjectsPageProps {
	view: ProjectsView;
	/** The projects the daemon has open (the app reads them once for the window); null until the first answer. */
	projects: ProjectSummary[] | null;
	/** The 분석 프로젝트 the daemon has open: a card's 출처 leads to its analysis (#2542). */
	analyses?: readonly ProjectSummary[] | undefined;
	/** Why the list could not be read. */
	listError: string | null;
	/** Reads the list again (after a change this window made; the daemon also says when another writer changed it, #2186). */
	read(): Promise<void>;
	/** The window's one way to start a project (the app's, so the 찾기 창's 새 영상 waits for the same run). */
	start: ProjectStarter;
	onOpen(projectId: string): void;
	/** Opens a project of the list: the daemon's open (its 마지막으로 연 시각) and the editor. */
	onOpenProject(project: ProjectSummary): void;
	/** 모든 영상's filter text; the app keeps it. */
	filter: string;
	onFilter(text: string): void;
	/** A search the 찾기 창 asked 레퍼런스 찾기 to run; the page tells when it has taken it. */
	referenceSearch?: ReferenceSearch | null;
	onReferenceSearchTaken?(): void;
	/** The AI dock (#1956): its toolbar button and its panel, both made by the app so this page does not know Pi. */
	dock?: { toggle: ReactNode; panel: ReactNode; hero?: ReactNode };
}

export function ProjectsPage({
	view,
	projects,
	analyses,
	listError,
	read,
	start,
	onOpen,
	onOpenProject,
	filter,
	onFilter,
	referenceSearch,
	onReferenceSearchTaken,
	dock,
}: ProjectsPageProps) {
	const { clearError } = start;
	// an error of a start belongs to the screen it happened on
	// biome-ignore lint/correctness/useExhaustiveDependencies: the error clears when the view changes
	useEffect(clearError, [view, clearError]);

	const shown = (projects ?? []).filter((p) => matchesProject(p, filter));
	const title =
		view === "references"
			? "레퍼런스 찾기"
			: view === "home"
				? "홈"
				: "모든 영상";

	return (
		<div className="mac-card">
			<main className="mac-main">
				<header className="mac-toolbar">
					<h1 className="mac-title">{title}</h1>
					<div className="mac-toolbar-actions">
						{view === "videos" && (
							<label className="mac-filter">
								<SearchIcon />
								<input
									type="search"
									placeholder="이름이나 폴더로 거르기"
									aria-label="영상 검색"
									title="영상 검색 (⌘F / Ctrl+F)"
									aria-keyshortcuts="Meta+F Control+F"
									data-find-field=""
									value={filter}
									onChange={(e) => onFilter(e.target.value)}
								/>
							</label>
						)}
						{/* the home starts a video with its prompt; the other views keep the one-click blank video */}
						{view !== "home" && (
							<Button
								variant="primary"
								className="mac-new"
								icon={<PlusIcon />}
								disabled={start.busy}
								data-testid="toolbar-new-project"
								onClick={() => void start.create(null)}
							>
								새 영상
							</Button>
						)}
						{dock?.toggle}
					</div>
				</header>
				<div className="mac-page">
					{view !== "home" && start.error ? (
						<p className="warn" role="alert" data-testid="open-error">
							{start.error}
						</p>
					) : null}
					{view === "references" ? (
						<DiscoveryPage
							projects={projects ?? []}
							onOpen={onOpen}
							search={referenceSearch ?? null}
							onSearchTaken={onReferenceSearchTaken}
						/>
					) : view === "home" ? (
						<StartScreen
							projects={projects}
							listError={listError}
							start={start}
							onOpen={onOpen}
							onOpenProject={onOpenProject}
							prompt={dock?.hero}
						/>
					) : (
						<VideoWall
							projects={projects === null ? null : shown}
							analyses={analyses}
							error={listError}
							searching={filter.trim() !== ""}
							start={start}
							onOpenProject={onOpenProject}
							onChanged={read}
						/>
					)}
				</div>
			</main>
			{dock?.panel}
		</div>
	);
}

/**
 * The home's continue row while the list is awaited (#2726): the same section with cards of the real ones' size, so what
 * is under it does not move for a person who has videos.
 */
function ContinueWait() {
	return (
		<section
			className="mac-shelf"
			aria-labelledby="continue-heading"
			data-testid="continue-wait"
		>
			<h3 className="mac-shelf-title" id="continue-heading">
				이어서 만들기
			</h3>
			<Skeleton label="이어서 만들 영상 불러오는 중">
				<span className="mac-continue-row mac-continue-wait">
					{Array.from({ length: CONTINUE_MAX }, (_, n) => (
						// biome-ignore lint/suspicious/noArrayIndexKey: shapes with nothing to tell them apart
						<span key={n}>
							<span className="project-item">
								<SkeletonPoster />
								<strong>
									<SkeletonLine width="70%" />
								</strong>
							</span>
						</span>
					))}
				</span>
			</Skeleton>
		</section>
	);
}

function StartScreen({
	projects,
	listError,
	start,
	onOpen,
	onOpenProject,
	prompt,
}: {
	/** The projects the daemon has open, in the order of their first open; null while loading. */
	projects: ProjectSummary[] | null;
	/** Why the list could not be read; the continue row has nothing to show then, so the line takes its place. */
	listError: string | null;
	start: ProjectStarter;
	onOpen(projectId: string): void;
	onOpenProject(project: ProjectSummary): void;
	/** The prompt that starts a new video (the app's AI dock as the home's hero, #2091). */
	prompt?: ReactNode;
}) {
	const cards = templateCards();
	// the style picked inside a tile, by frame; a tile with none picked starts its frame's default style
	const [pickedStyles, setPickedStyles] = useState<Record<string, string>>({});
	const { skills, loaded } = useSkillCatalog();
	// the skill list only counts once this window has read it (#2365): before that, or when the read failed, the tiles
	// come from the template data and show no skill names
	const { groups, fromSkills: localSkills } = homeTemplateGroups(
		canViewSkills() && loaded ? skills : null,
		cards,
	);
	const sources = new Map(
		skills
			.filter((skill) => skill.enabled && skill.frame && skill.description)
			.map((skill) => [skill.frame, skill]),
	);
	const { busy, error, create, open } = start;
	/** The secondary "기존 폴더 열기" part: shown only when asked for (#1017). */
	const [openExisting, setOpenExisting] = useState(false);
	const [path, setPath] = useState("");
	// the desktop app has the native folder picker; a browser tab types the path
	const desktop = canPickFolder();
	// what the person opened in the app first, so a video an agent opened does not push theirs back (#2656); the places
	// left go to the others in 모든 영상's 최근 연 순. A 완료 project is not one to continue (#2083), it is in 모든 영상's 완료
	// tab; one card for one video, as there (#2250)
	const recent = sortProjects(
		splitByDone(foldVersions(projects ?? [])).active,
		"app",
	).slice(0, CONTINUE_MAX);

	const submit = (e: FormEvent) => {
		e.preventDefault();
		if (path.trim()) void open(path.trim());
	};

	return (
		<div className="mac-start">
			{/* AI first (#2091): the home starts a video with a prompt, as chat products do. A blank document is one
			    quiet step beside it, and the templates below */}
			<div className="mac-start-hero">
				<h2 className="mac-start-heading">어떤 영상을 만들까요?</h2>
				{prompt ? (
					<>
						<p className="mac-start-subtitle">
							주제, 참고할 영상, 원하는 길이를 편하게 적어 주세요.
						</p>
						{prompt}
						<button
							type="button"
							className="mac-start-link mac-start-blank"
							data-testid="start-blank"
							disabled={busy}
							onClick={() => void create(null)}
						>
							빈 문서로 바로 편집 <NextIcon />
						</button>
					</>
				) : (
					// this window has no start prompt on the remote address (App.tsx, #2135), only the blank document
					<Button
						variant="primary"
						icon={<PlusIcon />}
						data-testid="start-blank"
						disabled={busy}
						onClick={() => void create(null)}
					>
						빈 문서로 새 영상
					</Button>
				)}
			</div>
			{listError ? (
				<p className="warn" role="alert" data-testid="list-error">
					{listError}
				</p>
			) : null}
			{projects === null && !listError ? (
				<ContinueWait />
			) : recent.length > 0 ? (
				<section
					className="mac-shelf"
					aria-labelledby="continue-heading"
					data-testid="continue-row"
				>
					<h3 className="mac-shelf-title" id="continue-heading">
						이어서 만들기
					</h3>
					<ul className="mac-continue-row">
						{recent.map((p) => {
							const frame = frameName(p);
							return (
								<li key={p.id}>
									<button
										type="button"
										className="project-item"
										onClick={() => onOpenProject(p)}
										data-project-id={p.id}
										title={p.path}
									>
										<ProjectPoster project={p} />
										<strong>{p.name}</strong>
										{frame ? <FrameName name={frame} /> : null}
									</button>
								</li>
							);
						})}
					</ul>
				</section>
			) : null}
			<section className="mac-shelf" aria-labelledby="cards-heading">
				<h3 className="mac-shelf-title" id="cards-heading">
					스킬 템플릿 <small>{groups.length}개</small>
				</h3>
				<p className="mac-start-hint" data-testid="skill-template-hint">
					설치한 스킬로 바로 시작합니다. 지침 전용 스킬은 AI 작업실에서
					고릅니다.
				</p>
				<div className="mac-start-grid">
					{groups.map((group) => {
						const card =
							group.cards.find(
								(c) => c.style.id === pickedStyles[group.frame.id],
							) ?? group.defaultCard;
						const source = sources.get(group.frame.id);
						return (
							<div
								key={group.frame.id}
								className={tile.card}
								data-testid="skill-template-card"
								data-skill={group.skill.name}
							>
								<button
									type="button"
									className={`mac-start-card ${tile.start}`}
									data-testid="template-card"
									data-card={card.id}
									data-frame={card.frame.id}
									data-style={card.style.id}
									data-default={card.isDefault ? "true" : "false"}
									title={card.style.summary}
									disabled={busy}
									onClick={() => void create(card)}
								>
									<StylePoster
										src={cardPosterUrl(card, source)}
										card={card}
										badge={card.frame.label}
									/>
									<span className="mac-start-name">{group.frame.label}</span>
									{localSkills ? (
										<code className={tile.handle}>@{group.skill.name}</code>
									) : null}
									<span className="mac-start-summary">
										{card.style.card_summary}
									</span>
								</button>
								{group.cards.length > 1 ? (
									<fieldset className={tile.styles} data-testid="style-picker">
										<legend className={tile.legend}>
											{group.frame.label} 대본 스타일
										</legend>
										{group.cards.map((c) => (
											<button
												key={c.id}
												type="button"
												className={tile.style}
												data-testid="skill-style-choice"
												data-style-choice={c.style.id}
												aria-pressed={c.id === card.id}
												disabled={busy}
												onClick={() =>
													setPickedStyles((now) => ({
														...now,
														[group.frame.id]: c.style.id,
													}))
												}
											>
												{c.style.label}
											</button>
										))}
									</fieldset>
								) : null}
								{localSkills && source?.styles.includes(card.style.id) ? (
									<Button
										icon={<SkillIcon />}
										className={tile.source}
										title={`${source.name} 스킬 보기`}
										aria-label={`${source.name} 스킬 보기`}
										disabled={busy}
										onClick={() => openSkillSettings(source.name)}
									/>
								) : null}
							</div>
						);
					})}
					<button
						type="button"
						className="mac-start-card"
						data-testid="template-card"
						data-card=""
						data-frame=""
						data-default="true"
						title="틀 없이 빈 문서로 시작합니다. 에셋과 글자는 편집기에서 넣습니다."
						disabled={busy}
						onClick={() => void create(null)}
					>
						<BlueprintPoster name="빈 문서" />
						<span className="mac-start-name">빈 문서</span>
						<span className="mac-start-summary">틀 없이 처음부터</span>
					</button>
				</div>
			</section>
			<section
				className="mac-start-form mac-start-more"
				data-testid="new-project"
			>
				{openExisting ? (
					<form
						className="mac-start-open"
						onSubmit={submit}
						data-testid="open-project"
					>
						<h3 className="mac-shelf-title">기존 폴더 열기</h3>
						<p className="mac-start-hint">
							{desktop
								? "이어서 고칠 영상의 폴더를 고릅니다. 경로를 적어도 됩니다."
								: "이어서 고칠 영상의 폴더 경로를 적습니다."}
						</p>
						<p className="dim" data-testid="project-path-hint">
							절대 경로 또는 ~/로 시작하는 경로를 적습니다.
						</p>
						<div className="mac-start-row">
							{desktop ? (
								<Button
									data-testid="project-pick"
									disabled={busy}
									onClick={() =>
										void pickFolder().then((picked) => {
											if (picked) {
												setPath(picked);
												void open(picked);
											}
										})
									}
								>
									폴더 고르기
								</Button>
							) : null}
							<input
								name="path"
								className="field-input mono"
								value={path}
								onChange={(e) => setPath(e.target.value)}
								placeholder="~/.fishcut/projects/영상 폴더"
								aria-label="열 폴더"
								autoComplete="off"
								spellCheck={false}
								data-testid="project-path"
							/>
							<Button
								type="submit"
								disabled={busy || !path.trim()}
								data-testid="project-open"
							>
								열기
							</Button>
						</div>
					</form>
				) : (
					<button
						type="button"
						className="mac-start-link"
						onClick={() => setOpenExisting(true)}
						data-testid="open-existing"
						data-picker={desktop ? "native" : "path"}
					>
						기존 폴더 열기 <NextIcon />
					</button>
				)}
				<BundleImport onOpen={onOpen} />
				{error ? (
					<p className="warn" role="alert" data-testid="open-error">
						{error}
					</p>
				) : null}
			</section>
		</div>
	);
}
