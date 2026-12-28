// The "데이터셋" tab of 레퍼런스 찾기 (glossary 레퍼런스 데이터셋, #2215): the public posts of a dataset installed on this
// Mac, with the source's numbers, its reading and its beats. It looks and it saves: a row can become a saved candidate
// ("후보로 저장"), which is the usual candidate store and download path, not a second one. Installing and removing a dataset
// read and delete a folder of this Mac, so they are `fishcut discover dataset ...` only.
//
// What it never does: load a picture from anywhere but the YouTube address built from a YouTube row's own id (the one
// image origin the app allows) and the files the daemon itself fetched for TikTok and Instagram rows (#2229, same
// origin; the daemon asks yt-dlp, the page only says which rows are on screen without a picture), open an embed, or
// ask the daemon on the remote address (the page does not draw this tab there, `useReferenceDatasets` asks nothing).
// The words keep the source's labels apart from Fishcut's: 훅 and 니치 are
// Fishcut's, "출처의 훅 라벨" and "출처의 업종 라벨" are the source's; the numbers are "관측" of a day; the role and device
// chips are a "규칙 대응".
import {
	checkedDatasetUrl,
	DATASET_CANDIDATE_PLATFORMS,
	type DatasetFacets,
	type DatasetHeader,
	type DatasetRowDetail,
	type DatasetRowSummary,
	type DatasetSummary,
} from "@fishcut/core/discovery/dataset";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { errorMessage } from "@/shared/lib";
import { useWork } from "@/shared/lib/use-work.ts";
import { whileLive } from "@/shared/lib/while-live.ts";
import { Button, Skeleton, SkeletonCards } from "@/shared/ui";
import { Select } from "@/shared/ui/Select.tsx";
import {
	beatTime,
	countText,
	DATASET_ERROR_SENTENCES,
	type DatasetFilters,
	dayText,
	type FacetKind,
	facetChoices,
	filtersOn,
	lengthText,
	metricLines,
	NO_FILTERS,
	PAGE_SIZE,
	PERIOD_LABELS,
	PERIODS,
	platformName,
	rowsQuery,
	ruleChips,
	SORT_LABELS,
	SORTS,
} from "../lib/dataset-views.ts";
import { discover } from "../lib/discover.ts";
import {
	createRequester,
	type PictureAnswer,
	pauseLine,
	type ThumbnailsState,
	wantsRowPicture,
} from "../lib/picture-requests.ts";
import { useAskOnScreen } from "./CandidateThumb.tsx";

interface RowsAnswer {
	dataset: DatasetHeader;
	total: number;
	rows: DatasetRowSummary[];
	facets: DatasetFacets;
	/** The daemon's queue of card pictures (#2229). */
	thumbnails?: ThumbnailsState | null;
}

/** One request to the daemon's dataset routes; a refusal throws the sentence the page shows. */
const ask = <T,>(path: string, body?: unknown) =>
	discover<T>(path, body, ({ code }) => DATASET_ERROR_SENTENCES[String(code)]);
/** The path of one row of a dataset. */
const rowPath = (dataset: string, row: string) =>
	`datasets/${encodeURIComponent(dataset)}/rows/${encodeURIComponent(row)}`;

/** The filters a person picks from the rows' facets, as the form names them. */
const FACET_FILTERS: readonly (readonly [FacetKind, string])[] = [
	["platform", "플랫폼"],
	["niche", "출처의 업종 라벨"],
	["hook", "출처의 훅 라벨"],
	["role", "구성 단계 역할(규칙 대응)"],
	["device", "구성 단계 장치(규칙 대응)"],
];

const sameDatasets = (a: DatasetSummary[], b: DatasetSummary[]) =>
	a.length === b.length &&
	a.every(
		(d, i) =>
			d.id === b[i]?.id &&
			d.count === b[i]?.count &&
			d.installed_at === b[i]?.installed_at,
	);

/**
 * The datasets installed on this Mac. The tab shows only when there is one (a page with none has no new tab and asks
 * nothing more than this list). `enabled` is false on the remote address: the daemon refuses the list there, so the page
 * does not ask. A CLI install or removal shows up within a few seconds; a failed look keeps what was last seen.
 */
export function useReferenceDatasets(enabled: boolean): DatasetSummary[] {
	const [datasets, setDatasets] = useState<DatasetSummary[]>([]);
	useEffect(() => {
		if (!enabled) return;
		let alive = true;
		const look = () =>
			ask<{ datasets: DatasetSummary[] }>("datasets")
				.then((r) => {
					if (alive)
						setDatasets((old) =>
							sameDatasets(old, r.datasets) ? old : r.datasets,
						);
				})
				.catch(() => {});
		void look();
		const timer = setInterval(() => void look(), 5000);
		return () => {
			alive = false;
			clearInterval(timer);
		};
	}, [enabled]);
	return enabled ? datasets : [];
}

const VIDEO_PLATFORMS: readonly string[] = DATASET_CANDIDATE_PLATFORMS;

function Card({
	row,
	selected,
	onPick,
	onWantPicture,
}: {
	row: DatasetRowSummary;
	selected: boolean;
	onPick(): void;
	/** The card is on screen and a TikTok or Instagram row without a picture: ask the daemon for it (#2229). */
	onWantPicture?(id: string): void;
}) {
	// a YouTube row's address, or the file the daemon fetched for a TikTok or Instagram row; one that does not load becomes a text card
	const [failed, setFailed] = useState(false);
	const card = useRef<HTMLButtonElement>(null);
	useAskOnScreen(card, wantsRowPicture(row) && onWantPicture, row.id);
	const numbers = metricLines(row.metrics)
		.slice(0, 3)
		.map((m) => `${m.label} ${m.value}`)
		.join(" · ");
	return (
		<button
			type="button"
			ref={card}
			className="discovery-card dataset-card"
			data-testid={`dataset-card-${row.id}`}
			data-platform={row.platform}
			aria-pressed={selected}
			onClick={onPick}
		>
			{row.picture && !failed && (
				<img
					src={row.picture}
					alt=""
					data-testid="dataset-picture"
					loading="lazy"
					referrerPolicy="no-referrer"
					onError={() => setFailed(true)}
				/>
			)}
			<small className="dataset-platform">
				{platformName(row.platform)}
				{row.community ? ` · ${row.community}` : ""}
			</small>
			<strong className="dataset-snippet">{row.snippet || "본문 없음"}</strong>
			<span>
				{row.author ?? "작성자 확인 안 됨"} · 게시일 {dayText(row.published_at)}
			</span>
			{numbers && <span>{numbers}</span>}
			{row.rank !== null && <span>출처 순위 {row.rank.toFixed(2)}</span>}
			{(row.hook || row.niche) && (
				<small>
					{row.hook ? `출처의 훅 라벨 ${row.hook}` : ""}
					{row.hook && row.niche ? " · " : ""}
					{row.niche ? `출처의 업종 라벨 ${row.niche}` : ""}
				</small>
			)}
		</button>
	);
}

function Detail({
	header,
	row,
	busy,
	saved,
	onSave,
	onOpenSaved,
	onClose,
}: {
	header: DatasetHeader;
	row: DatasetRowDetail;
	busy: boolean;
	/** The row was just saved as a candidate. */
	saved: boolean;
	onSave(): void;
	onOpenSaved(): void;
	onClose(): void;
}) {
	// checked again here: the daemon checked at install and on every read, and the page does not rely on that alone
	const link = row.url ? checkedDatasetUrl(row.platform, row.url) : null;
	const day = dayText(header.source.collected_at);
	const reading = row.reading;
	const lines = metricLines(row.metrics);
	const length = lengthText(row.seconds);
	return (
		<aside
			className="discovery-detail dataset-detail"
			aria-label="데이터셋 줄 상세"
			data-testid="dataset-detail"
		>
			<div className="discovery-detail-head">
				<h2>
					{platformName(row.platform)} · {row.author ?? row.id}
				</h2>
				<Button aria-label="상세 닫기" onClick={onClose}>
					닫기
				</Button>
			</div>
			<p className="dim">
				게시일 {dayText(row.published_at)}
				{length ? ` · 길이 ${length}` : ""}
				{row.vertical === true ? " · 세로 영상" : ""}
				{row.community ? ` · ${row.community}` : ""}
			</p>
			{link ? (
				<a
					href={link}
					target="_blank"
					rel="noopener noreferrer"
					data-testid="dataset-open"
				>
					원본 열기
				</a>
			) : (
				<p className="dim" data-testid="dataset-no-link">
					링크 없음
				</p>
			)}
			<section>
				<h3>지표</h3>
				<p className="dim">
					출처({header.source.name})가 {day}에 관측한 값입니다. Fishcut이
					확인하지 않았습니다.
				</p>
				<dl className="dataset-metrics" data-testid="dataset-metrics">
					{lines.length === 0 && <dd>주어진 지표 없음</dd>}
					{lines.map((m) => (
						<div key={m.key}>
							<dt>{m.label}</dt>
							<dd>{m.value}</dd>
						</div>
					))}
				</dl>
				{row.rank !== null && (
					<p className="dim">
						출처 순위 {row.rank.toFixed(2)} (출처가 매긴 순위이고 Fishcut의
						지표가 아닙니다)
					</p>
				)}
			</section>
			<section data-testid="dataset-reading">
				<h3>출처 해석</h3>
				<p className="dim">
					출처({header.source.name})가 붙인 해석입니다({day} 기준). Fishcut의
					판단이 아닙니다.
				</p>
				{reading?.why && <p>{reading.why}</p>}
				{reading?.hook && <p>출처의 훅 라벨: {reading.hook}</p>}
				{reading?.niche && <p>출처의 업종 라벨: {reading.niche}</p>}
				{reading && reading.topics.length > 0 && (
					<p className="dataset-chips">
						{reading.topics.map((t) => (
							<span className="dataset-chip" key={t}>
								{t}
							</span>
						))}
					</p>
				)}
				{(!reading || (!reading.why && !reading.hook && !reading.niche)) && (
					<p className="dim">출처 해석 없음</p>
				)}
			</section>
			{row.beats.length > 0 && (
				<section data-testid="dataset-beats">
					<h3>구간 분해</h3>
					<p className="dim">
						시각, 라벨, 내용은 출처의 것입니다. 역할과 장치 칩은 출처의 라벨을
						규칙으로 Fishcut의 구성 단계 단어에 대응한 값(규칙 대응)이고 출처가
						정한 것이 아닙니다.
					</p>
					<table className="dataset-beat-table">
						<thead>
							<tr>
								<th scope="col">구간</th>
								<th scope="col">출처의 라벨과 내용</th>
								<th scope="col">규칙 대응</th>
							</tr>
						</thead>
						<tbody>
							{row.beats.map((b, i) => (
								// biome-ignore lint/suspicious/noArrayIndexKey: beats have no id; the list never reorders
								<tr key={i} data-testid="dataset-beat">
									<td>{beatTime(b)}</td>
									<td>
										{b.label && <strong>{b.label}</strong>}
										{b.what && <div>{b.what}</div>}
									</td>
									<td>
										<span className="dataset-chips">
											{ruleChips(b).map((c) => (
												<span
													className="dataset-chip"
													data-kind={c.kind}
													key={`${c.kind}-${c.id}`}
												>
													{c.kind === "role" ? "역할 " : "장치 "}
													{c.word}
												</span>
											))}
										</span>
									</td>
								</tr>
							))}
						</tbody>
					</table>
				</section>
			)}
			<section>
				<h3>본문</h3>
				<p className="dim">출처가 본문을 잘라 둔 값일 수 있습니다.</p>
				<p className="dataset-text" data-testid="dataset-text">
					{row.text || "본문 없음"}
				</p>
			</section>
			{row.saveable ? (
				<>
					<Button
						variant="primary"
						disabled={busy}
						onClick={onSave}
						data-testid="dataset-save"
					>
						후보로 저장
					</Button>
					<small className="dim">
						외부 관측으로 저장한 후보 목록에 들어갑니다. 영상 연결과 내려받기는
						저장한 후보에서 하세요.
					</small>
				</>
			) : (
				VIDEO_PLATFORMS.includes(row.platform) && (
					<p className="dim" data-testid="dataset-not-saveable">
						후보로 저장하려면 이 줄의 영상(릴스) 링크가 필요합니다.
					</p>
				)
			)}
			{saved && (
				<p role="status" data-testid="dataset-message">
					후보로 저장함{" "}
					<Button onClick={onOpenSaved} data-testid="dataset-open-saved">
						저장한 후보에서 보기
					</Button>
				</p>
			)}
		</aside>
	);
}

export function ReferenceDatasets({
	datasets,
	onOpenSaved,
}: {
	/** What is installed on this Mac: at least one (the tab is drawn only then). */
	datasets: DatasetSummary[];
	/** Show the 저장한 후보 tab, where a saved row now is. */
	onOpenSaved(): void;
}) {
	const [datasetId, setDatasetId] = useState(datasets[0]?.id ?? "");
	const active = datasets.find((d) => d.id === datasetId) ?? datasets[0];
	const id = active?.id ?? "";
	// a replaced dataset (a new install time) is read again
	const version = active?.installed_at ?? "";
	const [filters, setFilters] = useState<DatasetFilters>(NO_FILTERS);
	const [text, setText] = useState("");
	const [page, setPage] = useState<RowsAnswer | null>(null);
	const [loading, setLoading] = useState(true);
	const { busy, error, setError, run } = useWork();
	const [pickedId, setPickedId] = useState<string | null>(null);
	const [detail, setDetail] = useState<{
		header: DatasetHeader;
		row: DatasetRowDetail;
	} | null>(null);
	const [savedId, setSavedId] = useState<string | null>(null);
	const [thumbs, setThumbs] = useState<ThumbnailsState | null>(null);
	const latest = useRef(0);

	// biome-ignore lint/correctness/useExhaustiveDependencies: `version` only says the dataset was installed again
	const load = useCallback(
		async (offset: number) => {
			if (!id) return;
			const mine = ++latest.current;
			setLoading(true);
			setError(null);
			try {
				const answer = await ask<RowsAnswer>(
					`datasets/${encodeURIComponent(id)}/rows?${rowsQuery(filters, offset)}`,
				);
				if (mine !== latest.current) return;
				setThumbs(answer.thumbnails ?? null);
				setPage((old) => {
					if (offset === 0 || !old) return answer;
					const seen = new Set(old.rows.map((r) => r.id));
					return {
						...answer,
						rows: [...old.rows, ...answer.rows.filter((r) => !seen.has(r.id))],
					};
				});
			} catch (e) {
				if (mine === latest.current) setError(errorMessage(e));
			} finally {
				if (mine === latest.current) setLoading(false);
			}
		},
		[id, filters, version, setError],
	);
	useEffect(() => {
		void load(0);
	}, [load]);

	// the pictures of TikTok and Instagram rows on screen are fetched by the daemon one at a time; a card that gets its
	// file here shows it without reading the whole page again
	// biome-ignore lint/correctness/useExhaustiveDependencies: `version` only says the dataset was installed again
	const requester = useMemo(
		() =>
			id
				? createRequester({
						send: (ids) =>
							ask<PictureAnswer>(
								`datasets/${encodeURIComponent(id)}/pictures`,
								{
									rows: ids,
								},
							),
						onAnswer: (answer) => {
							if (answer.thumbnails) setThumbs(answer.thumbnails);
							const got = new Map(
								answer.items.flatMap((i) =>
									i.state === "stored" && i.picture
										? [[i.id, i.picture] as const]
										: [],
								),
							);
							if (got.size > 0)
								setPage(
									(old) =>
										old && {
											...old,
											rows: old.rows.map((r) => ({
												...r,
												picture: r.picture ?? got.get(r.id) ?? null,
											})),
										},
								);
						},
					})
				: null,
		[id, version],
	);
	useEffect(() => () => requester?.stop(), [requester]);
	const pause = pauseLine(thumbs);

	// the row the person picked, read whole
	useEffect(() => {
		if (!pickedId || !id) {
			setDetail(null);
			return;
		}
		setSavedId(null);
		return whileLive(
			ask<{ dataset: DatasetHeader; row: DatasetRowDetail }>(
				rowPath(id, pickedId),
			),
			(r) => setDetail({ header: r.dataset, row: r.row }),
			(e) => {
				setDetail(null);
				setError(errorMessage(e));
			},
		);
	}, [id, pickedId, setError]);

	const change = (patch: Partial<DatasetFilters>) =>
		setFilters((old) => ({ ...old, ...patch }));
	const chooseDataset = (next: string) => {
		setDatasetId(next);
		setFilters(NO_FILTERS);
		setText("");
		setPage(null);
		setPickedId(null);
	};
	const save = (row: DatasetRowDetail) =>
		run(async () => {
			await ask(`${rowPath(id, row.id)}/candidate`, {});
			setSavedId(row.id);
		});

	return (
		<div
			className="discovery-panel dataset-panel"
			id="discovery-dataset-panel"
			role="tabpanel"
			aria-labelledby="discovery-tab-datasets"
			data-testid="dataset-panel"
		>
			{datasets.length > 1 && (
				<Select
					label="데이터셋"
					aria-label="데이터셋"
					data-testid="dataset-choose"
					value={id}
					onPick={chooseDataset}
					options={datasets.map((d) => [d.id, d.name])}
				/>
			)}
			{active && (
				<div data-testid="dataset-source">
					<p className="dim">
						<strong>{active.name}</strong> · 출처 {active.source.name} ·{" "}
						{dayText(active.source.collected_at)} 수집 · 줄{" "}
						{countText(active.count)}개
					</p>
					<p className="dim">
						이 Mac에만 있는 자료입니다. 지표는 출처가 그날 관측한 값이고
						Fishcut이 확인하지 않았습니다. 그림은 YouTube 줄과, 이 Mac이 받아 둔
						TikTok, Instagram 줄만 보이고 나머지는 글 카드입니다.
					</p>
					{active.limitations.length > 0 && (
						<details className="discovery-evidence">
							<summary>출처가 알린 한계 {active.limitations.length}개</summary>
							{active.limitations.map((v) => (
								<p key={v}>{v}</p>
							))}
						</details>
					)}
				</div>
			)}
			<form
				className="discovery-controls dataset-controls"
				onSubmit={(e) => {
					e.preventDefault();
					change({ q: text.trim() });
				}}
			>
				<label className="discovery-query">
					글 검색
					<input
						aria-label="데이터셋 글 검색"
						data-testid="dataset-search"
						value={text}
						placeholder="본문, 작성자, 주제, 출처 해석에서 찾기"
						onChange={(e) => setText(e.target.value)}
						onKeyDown={(e) => {
							if (
								e.key === "Enter" &&
								(e.nativeEvent.isComposing || e.keyCode === 229)
							)
								e.preventDefault();
						}}
					/>
				</label>
				<Button type="submit" variant="primary" data-testid="dataset-search-go">
					검색
				</Button>
				{FACET_FILTERS.map(([kind, label]) => (
					<Select
						key={kind}
						label={label}
						aria-label={label}
						data-testid={`dataset-filter-${kind}`}
						value={filters[kind]}
						onPick={(value) => change({ [kind]: value })}
						options={facetChoices(
							kind,
							page?.facets[kind] ?? [],
							filters[kind],
						).map((c) => [c.value, c.label])}
					>
						<option value="">
							{kind === "platform" ? "전체 플랫폼" : "전체"}
						</option>
					</Select>
				))}
				<Select
					label="게시 기간"
					aria-label="게시 기간"
					data-testid="dataset-filter-period"
					value={filters.period}
					onPick={(period) => change({ period })}
					options={PERIODS.map((p) => [p, PERIOD_LABELS[p]])}
				/>
				<Select
					label="정렬"
					aria-label="정렬"
					data-testid="dataset-filter-sort"
					value={filters.sort}
					onPick={(sort) => change({ sort })}
					options={SORTS.map((s) => [s, SORT_LABELS[s]])}
				/>
				{filtersOn(filters) && (
					<Button
						data-testid="dataset-clear"
						onClick={() => {
							setFilters((old) => ({ ...NO_FILTERS, sort: old.sort }));
							setText("");
						}}
					>
						거르기 풀기
					</Button>
				)}
			</form>
			<p className="dim" role="status" data-testid="dataset-count">
				{page
					? `${countText(page.total)}개 중 ${countText(page.rows.length)}개 보는 중${filtersOn(filters) ? " (거른 결과)" : ""}`
					: ""}
			</p>
			{pause && (
				<p className="dim" role="status" data-testid="thumbnail-pause">
					{pause}
				</p>
			)}
			{error && (
				<p role="alert" className="reference-error" data-testid="dataset-error">
					{error}
				</p>
			)}
			<div className="discovery-layout dataset-layout">
				<div className="dataset-results">
					{!page && loading ? (
						<Skeleton label="불러오는 중">
							<SkeletonCards min={160} />
						</Skeleton>
					) : null}
					<div className="discovery-results">
						{page && page.rows.length === 0 && !loading && (
							<p className="dim">조건에 맞는 줄이 없습니다</p>
						)}
						{page?.rows.map((r) => (
							<Card
								key={r.id}
								row={r}
								selected={pickedId === r.id}
								onPick={() => setPickedId(r.id)}
								onWantPicture={requester?.ask}
							/>
						))}
					</div>
					{page && page.rows.length < page.total && (
						<Button
							disabled={loading}
							data-testid="dataset-more"
							onClick={() => void load(page.rows.length)}
						>
							더 보기 ({Math.min(PAGE_SIZE, page.total - page.rows.length)}개)
						</Button>
					)}
				</div>
				{pickedId && detail && (
					<Detail
						header={detail.header}
						row={detail.row}
						busy={busy}
						saved={savedId === detail.row.id}
						onSave={() => void save(detail.row)}
						onOpenSaved={onOpenSaved}
						onClose={() => setPickedId(null)}
					/>
				)}
			</div>
		</div>
	);
}
