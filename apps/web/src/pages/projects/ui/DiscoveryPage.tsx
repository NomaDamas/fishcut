import {
	type DiscoveryCandidateView as Candidate,
	discoveryIdOfUrl,
	INSTAGRAM_HASHTAG_QUOTA,
	INSTAGRAM_HASHTAG_WINDOW_DAYS,
} from "@fishcut/core/discovery";
import { REFERENCE_RIGHTS_NOTICE } from "@fishcut/core/document";
import { useEffect, useMemo, useRef, useState } from "react";
import {
	daemon,
	type JobRecord,
	jobStatusText,
	type ProjectSummary,
} from "@/shared/api";
import {
	askEditorPanel,
	compactCount,
	dayClockText,
	serviceName,
} from "@/shared/lib";
import { onRemoteAddress, openSettings } from "@/shared/lib/settings-nav.ts";
import {
	BookmarkIcon,
	BookmarkSolidIcon,
	Button,
	CloseIcon,
	EyeIcon,
	LoaderIcon,
	Skeleton,
	SkeletonCards,
	Tabs,
} from "@/shared/ui";
import { Select } from "@/shared/ui/Select.tsx";
import { countText } from "../lib/dataset-views.ts";
import {
	downloadable,
	httpUrl,
	referenceOfCandidate,
} from "../lib/discovery-views.ts";
import { writeMemoDraft } from "../lib/memo-drafts.ts";
import {
	createRequester,
	type PictureAnswer,
	pauseLine,
	type ThumbnailsState,
} from "../lib/picture-requests.ts";
import {
	candidateRequest,
	type DiscoveryTab,
	type ReferenceSearch,
	request,
	useDiscovery,
} from "../model/use-discovery.ts";
import { CandidateThumb, PictureRequestContext } from "./CandidateThumb.tsx";
import {
	FollowedAccounts,
	numbersFrom,
	sourceLabel,
} from "./FollowedAccounts.tsx";
import {
	ReferenceDatasets,
	useReferenceDatasets,
} from "./ReferenceDatasets.tsx";

export { downloadable, type ReferenceSearch };

/** Does the external observation hold numbers worth a card line (not only labelled fields)? */
export const externalNumbers = (c: Pick<Candidate, "external">): boolean =>
	!!c.external &&
	(c.external.metrics.observed_at !== null ||
		c.external.metrics.views !== null ||
		c.external.metrics.outlier !== null);
const outlier = (n: number | null | undefined) =>
	n == null ? "확인 안 됨" : `${n.toFixed(1)}배`;
const day = (iso: string | null) =>
	iso ? new Date(iso).toLocaleDateString("ko-KR") : "확인 안 됨";
/** Said once at the top of the panel on the remote address, where nothing can be changed (#2150). */
export const READ_ONLY_NOTICE =
	"원격 주소에서는 읽기만 됩니다. 검색, 가져오기, 저장, 팔로우는 이 Mac의 Fishcut에서 하세요.";

/** The status word of a search that ended, as the 찾은 후보 line says it. */
const SEARCH_STATES: { readonly [status: string]: string } = {
	completed: "검색 완료",
	canceled: "검색 멈춤",
	failed: "검색 실패",
};
/** How long ago a found video was posted (or, on TikTok, popular: only the week and the month). */
const PERIODS = [
	["all", "전체"],
	["week", "최근 7일"],
	["month", "최근 30일"],
	["year", "최근 1년"],
] as const;
interface DiscoveryPageProps {
	projects: ProjectSummary[];
	onOpen(id: string): void;
	/** A search to run once, as if typed and sent; `onSearchTaken` is told when it has been taken. */
	search?: ReferenceSearch | null;
	onSearchTaken?(): void;
	/**
	 * The page is on the remote address: it only looks. The daemon answers the reads there and refuses every write
	 * (apps/server/src/remote-access.ts), so the screen has no control that writes.
	 */
	readOnly?: boolean;
}

/**
 * The page, and the one place that asks the daemon for the pictures of TikTok and Instagram cards on screen (#2229):
 * the cards (`CandidateThumb`) say they are on screen through the context, the answers come back as `thumbs`. Never
 * asked on the remote address.
 */
export function DiscoveryPage(props: DiscoveryPageProps) {
	const readOnly = props.readOnly ?? onRemoteAddress(window.location);
	const [thumbs, setThumbs] = useState<ThumbnailsState | null>(null);
	const requester = useMemo(
		() =>
			readOnly
				? null
				: createRequester({
						send: (ids) => request<PictureAnswer>("thumbnails", { ids }),
						onAnswer: (answer) => {
							if (answer.thumbnails) setThumbs(answer.thumbnails);
						},
					}),
		[readOnly],
	);
	useEffect(() => () => requester?.stop(), [requester]);
	return (
		<PictureRequestContext.Provider value={requester?.ask ?? null}>
			<DiscoveryBody
				{...props}
				readOnly={readOnly}
				thumbs={thumbs}
				onThumbs={setThumbs}
			/>
		</PictureRequestContext.Provider>
	);
}

function DiscoveryBody({
	projects,
	onOpen,
	search: asked = null,
	onSearchTaken,
	readOnly,
	thumbs,
	onThumbs,
}: DiscoveryPageProps & {
	readOnly: boolean;
	/** The daemon's account of its picture queue, from the page's providers read and from its picture requests. */
	thumbs: ThumbnailsState | null;
	onThumbs(state: ThumbnailsState | null): void;
}) {
	const {
		query,
		setQuery,
		period,
		setPeriod,
		platform,
		setPlatform,
		country,
		setCountry,
		tab,
		setTab,
		scope,
		setScope,
		search,
		results,
		temporary,
		saved,
		accounts,
		accountId,
		accountRows,
		notice,
		selected,
		setSelected,
		notes,
		memoUnsaved,
		busy,
		error,
		loading,
		counted,
		link,
		setLink,
		message,
		setMessage,
		active,
		provider,
		storeError,
		cannotSearch,
		perform,
		start,
		cancelSearch,
		choose,
		writeNotes,
		toggleSave,
		saveMemo,
		importLink,
		pickAccount,
		follow,
		readAccount,
		unfollowAccount,
	} = useDiscovery({
		readOnly,
		asked,
		onAskTaken: onSearchTaken,
		onThumbs,
	});
	const datasets = useReferenceDatasets(!readOnly);
	// the last dataset was removed while its tab was open
	useEffect(() => {
		if (tab === "datasets" && datasets.length === 0) setTab("found");
	}, [tab, datasets.length, setTab]);
	const [project, setProject] = useState("");
	/** A project this page just made; the start window's list may not have it yet. */
	const [made, setMade] = useState<{ id: string; name: string } | null>(null);
	const [job, setJob] = useState<JobRecord | null>(null);
	const composing = useRef(false);
	const instagram = platform === "instagram";
	const tiktok = platform === "tiktok";
	/**
	 * 가져가 분석 (glossary): one press for what took four before. Saves the candidate with the memo, makes or picks the
	 * project, attaches the candidate's source note, downloads the video when the link can be downloaded (the rights notice
	 * is right above the button) and opens the editor on the 분석 작업면 of that reference (#2198; a candidate with no
	 * link opens the 레퍼런스 tab). It never runs an analysis: a model may be paid.
	 * Pressing it again is how a person goes back to the analysis, so a video the project already has as a reference is
	 * not downloaded again (the attach is the same note each time; a download would add a second reference).
	 */
	const takeToAnalysis = (c: Candidate) =>
		perform<true>(async () => {
			await candidateRequest(c, "save", { user_notes: notes });
			writeMemoDraft(c.id, null);
			let id = project;
			if (!id) {
				id = (await daemon.createProject({ name: c.title })).project.id;
				setMade({ id, name: c.title });
			}
			// the new project is the chosen one now: pressing again takes it to that project, not to another new one
			setProject(id);
			await candidateRequest(c, "attach", { project_id: id, actor: "human" });
			setMessage("프로젝트에 연결함");
			// the project's own references say it, not the candidate's 받은 자리 (that record outlives a deleted reference)
			const had = downloadable(c)
				? referenceOfCandidate((await daemon.getProject(id)).doc, c)
				: undefined;
			// the reference the editor opens the 분석 작업면 of
			let reference = had?.id;
			if (had) {
				setJob(null);
				setMessage("이미 이 프로젝트의 레퍼런스라 내려받지 않음");
			} else if (downloadable(c)) {
				let current = await daemon.startJob(id, "reference.download", {
					url: c.url,
				});
				setJob(current);
				while (
					active.current &&
					(current.status === "queued" || current.status === "running")
				) {
					current = await daemon.job(current.id, 1);
					if (active.current) setJob(current);
				}
				if (!active.current) return;
				if (current.status !== "done")
					throw new Error(
						// the daemon's text of a cancel is the English "cancelled": the status word says it
						(current.status === "canceled" ? null : current.error) ??
							`내려받기 ${jobStatusText(current.status)}`,
					);
				setMessage("내려받음");
				const got = current.result as { reference_id?: unknown } | null;
				if (typeof got?.reference_id === "string") reference = got.reference_id;
			}
			askEditorPanel(id, "reference", reference);
			onOpen(id);
		});
	const running = search?.status === "running";
	const lastOnly = scope === "last" && !!search;
	const rows =
		tab === "saved"
			? saved
			: tab === "accounts"
				? accountRows
				: lastOnly
					? results
					: temporary;
	const account = accounts.find((a) => a.id === accountId);
	/** The three candidate lists: their tab, what it is called and how many they hold. */
	const lists = [
		{ id: "found", name: "찾은 후보", size: temporary.length },
		{ id: "saved", name: "저장한 후보", size: saved.length },
		{ id: "accounts", name: "팔로우 계정", size: accounts.length },
	] as const;
	/**
	 * The one state line under the tabs (#1734), or null when the tab has none. 찾은 후보 says what the last search did
	 * while it shows that search ("검색 기록 없음", "… · 검색 완료 · 결과 없음" in this same line, not a second one), and how
	 * long unsaved candidates stay while it shows them all. With no followed account the accounts tab already says
	 * "팔로우한 계정 없음", so it adds no line of its own. While the first read runs, the skeleton below says so.
	 */
	const statusLine: string | null =
		tab === "accounts"
			? accountId
				? `${account?.name ?? account?.account_id ?? ""}의 후보 ${accountRows.length}개`
				: accounts.length === 0
					? null
					: "계정을 고르면 그 계정의 후보가 나옵니다"
			: loading
				? null
				: tab === "saved"
					? null
					: running
						? `${serviceName(search.platform)}에서 후보를 찾는 중입니다`
						: lastOnly || temporary.length === 0
							? search
								? `${search.query} · ${SEARCH_STATES[search.status] ?? search.status}${search.status === "completed" && results.length === 0 ? " · 결과 없음" : ""}`
								: counted
									? "검색 기록 없음"
									: null
							: "저장하지 않은 후보입니다. 찾거나 가져온 지 7일이 지나면 사라집니다";
	/** On an empty 찾은 후보, the way to what the person already has (the line stays one line, #1734). */
	const elsewhere =
		tab === "found" && !loading && temporary.length === 0
			? lists.filter((l) => l.size > 0)
			: [];
	/** What another source observed about the open candidate. */
	const seen = selected?.external?.details;
	return (
		<section
			className="discovery"
			data-testid="discovery-page"
			aria-label="레퍼런스 찾기"
		>
			<div className="discovery-tabs">
				<Tabs<DiscoveryTab>
					look="segmented"
					ariaLabel="보기"
					testId="discovery-tabs"
					value={tab}
					onValueChange={setTab}
					items={[
						...lists,
						...(datasets.length > 0
							? [
									{
										id: "datasets",
										name: "데이터셋",
										size: datasets.length,
									} as const,
								]
							: []),
					].map(({ id, name, size }) => ({
						id,
						label: counted || id === "datasets" ? `${name} ${size}` : name,
						testId: `discovery-tab-${id}`,
						tabId: `discovery-tab-${id}`,
						controls:
							id !== "datasets"
								? "discovery-panel"
								: tab === "datasets"
									? "discovery-dataset-panel"
									: undefined,
					}))}
				/>
			</div>
			{!readOnly && tab !== "datasets" && pauseLine(thumbs) && (
				<p className="dim" role="status" data-testid="thumbnail-pause">
					{pauseLine(thumbs)}
				</p>
			)}
			{/* the dataset tab has its own panel below: this one stays mounted (its search and lists keep) but hidden */}
			<div
				className="discovery-panel"
				id="discovery-panel"
				role="tabpanel"
				aria-labelledby={`discovery-tab-${tab}`}
				hidden={tab === "datasets"}
			>
				{storeError && (
					<p className="reference-error" role="status">
						저장 파일을 읽지 못해 옮겼습니다: {storeError}
					</p>
				)}
				{readOnly && (
					<p className="dim" role="status" data-testid="discovery-read-only">
						{READ_ONLY_NOTICE}
					</p>
				)}
				{tab === "found" && !readOnly && (
					<>
						<form
							className="discovery-controls"
							onSubmit={(e) => {
								e.preventDefault();
								if (!composing.current) void start();
							}}
						>
							<label className="discovery-query">
								검색어
								<input
									aria-label="레퍼런스 검색어"
									value={query}
									placeholder={
										tiktok
											? "인기 해시태그 한 개 또는 *"
											: instagram
												? "해시태그 하나 입력 (예: #여행)"
												: "주제나 상황으로 검색"
									}
									onChange={(e) => setQuery(e.target.value)}
									onCompositionStart={() => {
										composing.current = true;
									}}
									onCompositionEnd={() => {
										composing.current = false;
									}}
									onKeyDown={(e) => {
										if (
											e.key === "Enter" &&
											(composing.current ||
												e.nativeEvent.isComposing ||
												e.keyCode === 229)
										)
											e.preventDefault();
									}}
								/>
							</label>
							<Select
								label="플랫폼"
								aria-label="검색 플랫폼"
								value={platform}
								onPick={(to) => {
									setPlatform(to);
									if (to === "tiktok" && period !== "month") setPeriod("week");
								}}
								options={[
									["youtube", "YouTube"],
									["instagram", "Instagram 해시태그"],
									["tiktok", "TikTok 인기 영상"],
								]}
							/>
							{tiktok && (
								<label>
									국가 코드
									<input
										aria-label="인기 영상 국가 코드"
										maxLength={2}
										size={3}
										value={country}
										onChange={(e) =>
											setCountry(e.currentTarget.value.toUpperCase())
										}
									/>
								</label>
							)}
							<Select
								label={tiktok ? "인기 기간" : "게시 기간"}
								aria-label={tiktok ? "인기 기간" : "게시 기간"}
								value={period}
								onPick={setPeriod}
								options={tiktok ? PERIODS.slice(1, 3) : PERIODS}
							/>
							<Button variant="primary" type="submit" disabled={cannotSearch}>
								검색
							</Button>
							{running && (
								<Button onClick={() => void cancelSearch()}>검색 멈추기</Button>
							)}
						</form>
						{tiktok && (
							<p className="dim discovery-provider">
								인기 해시태그 한 개 또는 *로 상위 태그 10개까지 검색합니다.
								영상별 지표는 제공되지 않습니다.
								{!provider?.available && provider?.state !== "cooldown" && (
									<>
										{" "}
										설정의 게시 구역에서 TikTok Business 인기 영상 검색을
										연결하세요.{" "}
										<Button
											data-testid="discovery-business-settings"
											onClick={() => openSettings("publishing")}
										>
											게시 설정
										</Button>
									</>
								)}
							</p>
						)}
						{instagram && (
							<p className="dim discovery-provider">
								해시태그 검색을 켠 첫 Instagram 채널로 인기 게시물을 읽고, 릴스
								후보가 없으면 같은 태그의 최신 게시물을 한 번 더 읽습니다. 최근{" "}
								{INSTAGRAM_HASHTAG_WINDOW_DAYS}일간 계정당 서로 다른 태그{" "}
								{INSTAGRAM_HASHTAG_QUOTA}개까지 검색할 수 있습니다. 앱의
								Instagram Public Content Access 승인이 필요합니다.
							</p>
						)}
						{provider &&
							provider.state !== "ready" &&
							(!tiktok || provider.state === "cooldown") && (
								<p className="dim discovery-provider" role="status">
									{provider.state === "key_missing"
										? `${provider.name} 키 없음`
										: provider.state === "cooldown" && provider.retry_at
											? `${provider.name} 검색 한도 초과 · ${dayClockText(provider.retry_at)}부터 다시 검색`
											: instagram
												? "설정에서 Instagram 채널을 해시태그 검색 옵션으로 연결하세요."
												: `${provider.name} 사용할 수 없음`}
									{provider.state === "key_missing" && (
										<Button
											data-testid="discovery-key-setting"
											onClick={() =>
												openSettings("keys", provider.key_name ?? undefined)
											}
										>
											API 키 설정
										</Button>
									)}
								</p>
							)}
						<details className="discovery-import">
							<summary>
								다른 곳에서 찾은 링크 가져오기 (YouTube, Instagram, TikTok)
							</summary>
							<div>
								<input
									type="url"
									aria-label="가져올 영상 링크"
									disabled={busy}
									value={link}
									onChange={(e) => setLink(e.target.value)}
									placeholder="YouTube Shorts, Instagram Reels, TikTok 링크"
								/>
								<Button
									disabled={busy || !link.trim()}
									onClick={() => void importLink(false)}
								>
									가져와 저장
								</Button>
								{discoveryIdOfUrl(link.trim())?.startsWith("tiktok:") && (
									<Button
										data-testid="discovery-tiktok-oembed"
										disabled={busy}
										onClick={() => void importLink(true)}
									>
										TikTok에서 제목과 작성자도 조회해 저장
									</Button>
								)}
							</div>
						</details>
					</>
				)}
				{tab === "found" && search && (
					<fieldset className="discovery-scope" aria-label="찾은 후보 범위">
						{(
							[
								["all", "모두", temporary],
								["last", "마지막 검색만", results],
							] as const
						).map(([id, name, list]) => (
							<button
								type="button"
								key={id}
								aria-pressed={lastOnly === (id === "last")}
								data-testid={`discovery-scope-${id}`}
								onClick={() => setScope(id)}
							>
								{name} {list.length}
							</button>
						))}
					</fieldset>
				)}
				{tab === "accounts" && (
					<FollowedAccounts
						read={counted}
						readOnly={readOnly}
						accounts={accounts}
						selected={accountId}
						busy={busy}
						onSelect={pickAccount}
						onFollow={async (url) => (await follow(url)) !== null}
						onRefresh={(a) => void readAccount(a)}
						onUnfollow={(a) => void unfollowAccount(a)}
						notice={notice}
					/>
				)}
				{statusLine !== null && (
					<p className="dim discovery-status" role="status">
						{tab === "found" && running ? (
							<>
								<LoaderIcon spinning inline size={12} />{" "}
							</>
						) : null}
						{statusLine}
						{tab === "found" && lastOnly && search?.error
							? ` · ${search.error}`
							: ""}
						{elsewhere.map((e) => (
							<button
								type="button"
								key={e.id}
								className="discovery-elsewhere"
								data-testid={`discovery-go-${e.id}`}
								onClick={() => setTab(e.id)}
							>
								{e.name} {e.size}
							</button>
						))}
					</p>
				)}
				{tab === "found" &&
					lastOnly &&
					search?.warnings?.map((w) => (
						<p key={w} className="reference-error" role="status">
							일부 결과: {w}
						</p>
					))}
				{error && (
					<p role="alert" className="reference-error">
						{error}
					</p>
				)}
				{loading && tab !== "accounts" && rows.length === 0 ? (
					<Skeleton label="목록 불러오는 중">
						<SkeletonCards min={160} />
					</Skeleton>
				) : null}
				<div className="discovery-layout">
					<div className="discovery-results">
						{counted && !loading && rows.length === 0 && tab !== "found" && (
							<p className="dim">
								{tab === "saved"
									? "저장한 후보 없음"
									: accountId
										? "이 계정의 후보 없음"
										: ""}
							</p>
						)}
						{rows.map((c) => (
							<button
								type="button"
								className="discovery-card"
								key={c.id}
								onClick={() => choose(c)}
								aria-pressed={selected?.id === c.id}
							>
								<span className="discovery-thumb">
									<CandidateThumb candidate={c} />
									{c.metrics.views != null && (
										<span
											className="discovery-views"
											title={`조회수 ${countText(c.metrics.views)} · ${numbersFrom(c)}`}
										>
											<EyeIcon size={12} />
											{compactCount(c.metrics.views)}
										</span>
									)}
									{c.metrics.outlier != null && (
										<span
											className="discovery-outlier"
											title={`아웃라이어 · ${numbersFrom(c)}`}
										>
											×{c.metrics.outlier.toFixed(1)}
										</span>
									)}
									{c.saved && (
										<span className="discovery-saved" title="저장한 후보">
											<BookmarkSolidIcon size={12} />
										</span>
									)}
								</span>
								<strong>{c.title}</strong>
								<span className="discovery-byline">
									{[
										c.creator,
										serviceName(c.platform),
										c.published_at ? day(c.published_at) : null,
									]
										.filter(Boolean)
										.join(" · ")}
								</span>
							</button>
						))}
					</div>
					{selected && (
						<aside
							className="discovery-detail"
							aria-label="후보 상세"
							data-testid="discovery-detail"
						>
							<div className="discovery-detail-head">
								<h2>{selected.title}</h2>
								{!readOnly && (
									<button
										type="button"
										className="chrome-button"
										aria-label="저장"
										aria-pressed={selected.saved}
										title={selected.saved ? "저장 해제" : "저장"}
										data-testid="discovery-save"
										disabled={busy}
										onClick={() => void toggleSave(selected)}
									>
										{selected.saved ? <BookmarkSolidIcon /> : <BookmarkIcon />}
									</button>
								)}
								<button
									type="button"
									className="chrome-button"
									aria-label="상세 닫기"
									onClick={() => setSelected(null)}
								>
									<CloseIcon size={14} />
								</button>
							</div>
							<p className="dim">
								{[
									selected.creator ?? "채널 확인 안 됨",
									serviceName(selected.platform),
									`게시일 ${day(selected.published_at)}`,
								].join(" · ")}
								{downloadable(selected) && (
									<>
										{" · "}
										<a
											href={httpUrl(selected.url)}
											target="_blank"
											rel="noopener noreferrer"
										>
											원본 열기
										</a>
									</>
								)}
							</p>
							<dl className="discovery-numbers">
								<div>
									<dt>조회수</dt>
									<dd>{countText(selected.metrics.views)}</dd>
								</div>
								<div>
									<dt>아웃라이어</dt>
									<dd>{outlier(selected.metrics.outlier)}</dd>
								</div>
								<div>
									<dt>숏폼</dt>
									<dd>
										{selected.evidence.short_form === "confirmed"
											? "숏폼 링크"
											: "확인 안 됨"}
									</dd>
								</div>
							</dl>
							<p className="dim">
								{sourceLabel(selected)} · {day(selected.evidence.observed_at)}{" "}
								확인
							</p>
							{externalNumbers(selected) && selected.external && (
								<p
									className="discovery-external"
									data-testid="discovery-external"
								>
									외부 관측 · 조회수{" "}
									{countText(selected.external.metrics.views)} · 아웃라이어{" "}
									{outlier(selected.external.metrics.outlier)} ·{" "}
									{day(selected.external.evidence.observed_at)}
								</p>
							)}
							<details className="discovery-evidence">
								<summary>수집 근거와 한계</summary>
								<p>{selected.evidence.source}</p>
								{selected.metrics.outlier_definition && (
									<p>아웃라이어 정의: {selected.metrics.outlier_definition}</p>
								)}
								<p>
									지표 관측:{" "}
									{selected.metrics.observed_at
										? new Date(selected.metrics.observed_at).toLocaleString(
												"ko-KR",
											)
										: "확인 안 됨"}
								</p>
								{selected.evidence.limitations.map((v) => (
									<p key={v}>{v}</p>
								))}
								{selected.external && (
									<>
										<p>외부 관측: {selected.external.evidence.source}</p>
										{(
											[
												["외부 관측 제목", seen?.title],
												["외부 관측 채널", seen?.creator],
												["외부 관측 게시일", seen?.published_at?.slice(0, 10)],
												[
													"외부 관측 길이",
													seen?.duration_s != null && `${seen.duration_s}초`,
												],
												[
													"아웃라이어 정의",
													selected.external.metrics.outlier_definition,
												],
											] as const
										).map(
											([name, value]) =>
												value && (
													<p key={name}>
														{name}: {value}
													</p>
												),
										)}
										<p>
											외부 관측 시각:{" "}
											{new Date(
												selected.external.evidence.observed_at,
											).toLocaleString("ko-KR")}
										</p>
										{selected.external.evidence.limitations.map((v) => (
											<p key={`external-${v}`}>{v}</p>
										))}
									</>
								)}
							</details>
							<section
								className="discovery-interpretation"
								aria-label="에이전트 해석"
							>
								<h3>에이전트 해석</h3>
								<p
									className={selected.interpretation ? undefined : "dim"}
									data-testid="discovery-interpretation"
								>
									{selected.interpretation ||
										"에이전트가 아직 해석하지 않았습니다"}
								</p>
							</section>
							{readOnly ? (
								selected.user_notes && (
									<p data-testid="discovery-user-notes">
										내 메모: {selected.user_notes}
									</p>
								)
							) : (
								<>
									<label>
										내 메모
										<textarea
											aria-label="후보 메모"
											value={notes}
											onChange={(e) => writeNotes(selected, e.target.value)}
										/>
									</label>
									<div className="discovery-memo-save">
										<Button
											disabled={busy || (selected.saved && !memoUnsaved)}
											data-testid="discovery-memo-save"
											onClick={() => void saveMemo(selected)}
										>
											메모와 후보 저장
										</Button>
										{memoUnsaved && (
											<small
												className="dim"
												role="status"
												data-testid="discovery-memo-unsaved"
											>
												저장하지 않은 메모
											</small>
										)}
									</div>
									<div className="discovery-take">
										<Select
											label="가져갈 프로젝트"
											aria-label="가져갈 프로젝트"
											value={project}
											onPick={setProject}
											options={projects.map((p) => [p.id, p.name])}
										>
											<option value="">새 프로젝트</option>
											{made && !projects.some((p) => p.id === made.id) && (
												<option value={made.id}>{made.name}</option>
											)}
										</Select>
										{downloadable(selected) ? (
											<small className="dim" data-testid="discovery-rights">
												{REFERENCE_RIGHTS_NOTICE}
											</small>
										) : (
											<small className="dim">
												이 후보는 링크가 없어 내려받지 않습니다. 편집기의
												레퍼런스 탭에서 파일을 넣으세요.
											</small>
										)}
										<Button
											variant="primary"
											disabled={busy}
											data-testid="discovery-take"
											onClick={() => void takeToAnalysis(selected)}
										>
											가져가 분석
										</Button>
										{job &&
											(job.status === "running" || job.status === "queued") && (
												<Button onClick={() => void daemon.cancelJob(job.id)}>
													내려받기 멈추기
												</Button>
											)}
									</div>
									<p role="status">
										{message}
										{job && job.status !== "done"
											? ` · ${job.message ?? jobStatusText(job.status)}`
											: ""}
									</p>
								</>
							)}
						</aside>
					)}
				</div>
			</div>
			{tab === "datasets" && datasets.length > 0 && (
				<ReferenceDatasets
					datasets={datasets}
					onOpenSaved={() => setTab("saved")}
				/>
			)}
		</section>
	);
}
