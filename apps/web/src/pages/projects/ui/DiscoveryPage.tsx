// 레퍼런스 찾기 on the remote address (#2150): it only looks. The daemon answers the reads there and refuses every write
// (apps/server/src/remote-access.ts), so the screen has no control that writes. This Mac's window has a page of its own
// (`pages/references`, #2660), and so has a phone the Mac allowed (`PhoneDiscovery.tsx`).
import {
	type DiscoveryCandidateView as Candidate,
	DISCOVERY_UNSAVED_DAYS,
} from "@fishcut/core/discovery";
import { compactCount, serviceName } from "@/shared/lib";
import {
	BookmarkSolidIcon,
	CloseIcon,
	EyeIcon,
	LoaderIcon,
	Skeleton,
	SkeletonCards,
	Tabs,
} from "@/shared/ui";
import { countText, downloadable, httpUrl } from "../lib/discovery-views.ts";
import { type DiscoveryTab, useDiscovery } from "../model/use-discovery.ts";
import { CandidateThumb } from "./CandidateThumb.tsx";
import {
	FollowedAccounts,
	numbersFrom,
	sourceLabel,
} from "./FollowedAccounts.tsx";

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
/** Said once at the top of the panel. */
export const READ_ONLY_NOTICE =
	"원격 주소에서는 읽기만 됩니다. 검색, 가져오기, 저장, 팔로우는 이 Mac의 Fishcut에서 하세요.";

/** The status word of a search that ended, as the 찾은 후보 line says it. */
const SEARCH_STATES: { readonly [status: string]: string } = {
	completed: "검색 완료",
	canceled: "검색 멈춤",
	failed: "검색 실패",
};

export function DiscoveryPage() {
	const {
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
		selected,
		setSelected,
		error,
		loading,
		counted,
		storeError,
		choose,
		pickAccount,
	} = useDiscovery({});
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
							: `저장하지 않은 후보입니다. 찾거나 가져온 지 ${DISCOVERY_UNSAVED_DAYS}일이 지나면 사라집니다`;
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
					items={lists.map(({ id, name, size }) => ({
						id,
						label: counted ? `${name} ${size}` : name,
						testId: `discovery-tab-${id}`,
						tabId: `discovery-tab-${id}`,
						controls: "discovery-panel",
					}))}
				/>
			</div>
			<div
				className="discovery-panel"
				id="discovery-panel"
				role="tabpanel"
				aria-labelledby={`discovery-tab-${tab}`}
			>
				{storeError && (
					<p className="reference-error" role="status">
						저장 파일을 읽지 못해 옮겼습니다: {storeError}
					</p>
				)}
				<p className="dim" role="status" data-testid="discovery-read-only">
					{READ_ONLY_NOTICE}
				</p>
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
						accounts={accounts}
						selected={accountId}
						onSelect={pickAccount}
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
							{selected.user_notes && (
								<p data-testid="discovery-user-notes">
									내 메모: {selected.user_notes}
								</p>
							)}
						</aside>
					)}
				</div>
			</div>
		</section>
	);
}
