// 사진과 영상 검색 (glossary, #1260): the 미디어 tool's search of free photos, illustrations and stock video. The page
// reads the daemon only (`GET /api/visual-search`, its sources and previews); the daemon calls the source. A result's
// + fetches it into the project (`visual_search.fetch`, the asset keeps its 출처 기록) and puts it at the playhead.
// Licenses follow the 허용 라이선스: the no-credit families by default, CC BY only when 「CC BY 포함」 is on, and a
// result whose license asks for a credit line says so. A source that needs a key shows the 키 없음 줄 (its name, 키
// 없음 and the button to the API 키 section). Each source's own link sits under its results (Pexels and Pixabay ask
// for a visible link, Openverse for saying it does not vouch for the licenses).
import type { VideoDocument } from "@fishcut/core/document";
import {
	type FormEvent,
	type KeyboardEvent,
	useEffect,
	useRef,
	useState,
} from "react";
import { type DocumentEditor, insertAtPlayhead } from "@/features/edit";
import type { Playback } from "@/features/playback";
import type { Selection } from "@/features/select-segment";
import {
	DaemonError,
	daemon,
	runJob,
	type VisualItem,
	type VisualKind,
	type VisualSource,
} from "@/shared/api";
import { errorMessage } from "@/shared/lib/error-message.ts";
import { listStep } from "@/shared/lib/list-step.ts";
import { two } from "@/shared/lib/time.ts";
import {
	BrandLogo,
	Button,
	Collection,
	KeyMissingRow,
	LoaderIcon,
	PlusIcon,
	SearchIcon,
	Switch,
	Tabs,
	WarningIcon,
} from "@/shared/ui";
import s from "./VisualSearch.module.css";

const KIND_LABELS: { [kind in VisualKind]: string } = {
	photo: "사진",
	illustration: "일러스트",
	video: "영상",
};
const KINDS: readonly VisualKind[] = ["photo", "illustration", "video"];

interface Props {
	projectId: string;
	doc: VideoDocument;
	editor: DocumentEditor;
	playback: Playback;
	selection: Selection;
	/** The panel is on screen: the source list is read the first time it is. */
	active: boolean;
}

const PROBLEMS: { [code: string]: string } = {
	key_missing: "이 출처는 API 키가 있어야 찾을 수 있습니다",
	key_rejected: "출처가 API 키를 받지 않았습니다. 설정에서 키를 확인하세요",
	rate_limited: "출처의 호출 한도에 걸렸습니다. 잠시 뒤 다시 찾으세요",
};

/** What went wrong, in words for the person. */
const problem = (e: unknown): string =>
	(e instanceof DaemonError && PROBLEMS[e.code]) || errorMessage(e);

const seconds = (ms: number) =>
	`${Math.floor(ms / 60000)}:${two(Math.round(ms / 1000) % 60)}`;

const keyOf = (item: VisualItem) => `${item.source}/${item.id}`;

type PreviewState = "idle" | "loading" | "playing" | "error";

export function VisualSearch({
	projectId,
	doc,
	editor,
	playback,
	selection,
	active,
}: Props) {
	const [sources, setSources] = useState<VisualSource[] | null>(null);
	const [sourceId, setSourceId] = useState("");
	const [kind, setKind] = useState<VisualKind>("photo");
	const [query, setQuery] = useState("");
	const [portrait, setPortrait] = useState(true);
	const [items, setItems] = useState<VisualItem[]>([]);
	const [activeItemKey, setActiveItemKey] = useState<string | null>(null);
	const [page, setPage] = useState(0);
	const [pages, setPages] = useState<number | null>(null);
	const [searched, setSearched] = useState("");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	const [adding, setAdding] = useState<{ [key: string]: string }>({});
	const [previewStates, setPreviewStates] = useState<{
		[key: string]: PreviewState;
	}>({});
	const [waiting, setWaiting] = useState<string[]>([]);
	const alive = useRef(true);
	useEffect(
		() => () => {
			alive.current = false;
		},
		[],
	);

	useEffect(() => {
		if (!active || sources) return;
		daemon
			.visualSources()
			.then((list) => {
				if (!alive.current) return;
				setSources(list);
				setSourceId(list.find((x) => x.default)?.id ?? list[0]?.id ?? "");
			})
			.catch((e) => alive.current && setError(problem(e)));
	}, [active, sources]);

	// a fetched asset reaches the document through the project's events; it goes on the timeline once it is there
	useEffect(() => {
		const ready = waiting.filter((id) => doc.assets.some((a) => a.id === id));
		if (ready.length === 0) return;
		setWaiting((w) => w.filter((id) => !ready.includes(id)));
		void insertAtPlayhead(
			{ doc, editor, playback, selection },
			ready,
			"검색 결과 넣기",
		);
	}, [doc, waiting, editor, playback, selection]);

	const source = sources?.find((x) => x.id === sourceId);
	const sourcesOf = (k: VisualKind) =>
		(sources ?? []).filter((x) => x.kinds.includes(k));
	const shown = sourcesOf(kind);
	const needsKey = !!source && source.key_required && !source.key_present;

	const clear = () => {
		setItems([]);
		setPage(0);
		setSearched("");
		setPreviewStates({});
	};
	const pickKind = (k: VisualKind) => {
		setKind(k);
		clear();
		if (source && !source.kinds.includes(k)) {
			const able = sourcesOf(k);
			const next = able.find((x) => !x.key_required) ?? able[0];
			if (next) setSourceId(next.id);
		}
	};
	const pickSource = (id: string) => {
		setSourceId(id);
		clear();
		setError("");
	};

	const search = async (next: number) => {
		const q = query.trim();
		if (!q || !source || busy) return;
		setBusy(true);
		setError("");
		try {
			const a = await daemon.visualSearch({
				q,
				source: source.id,
				kind,
				orientation: portrait ? "portrait" : "any",
				page: next,
			});
			if (!alive.current) return;
			setItems((old) => (next === 1 ? a.items : [...old, ...a.items]));
			setPage(a.page);
			setPages(a.page_count);
			setSearched(q);
		} catch (e) {
			if (alive.current) setError(problem(e));
		} finally {
			if (alive.current) setBusy(false);
		}
	};
	const submit = (e: FormEvent) => {
		e.preventDefault();
		void search(1);
	};

	const add = async (item: VisualItem) => {
		const key = keyOf(item);
		if (adding[key]) return;
		setAdding((a) => ({ ...a, [key]: "받는 중" }));
		try {
			const job = await runJob(
				projectId,
				"visual_search.fetch",
				{ source: item.source, id: item.id },
				(j) =>
					alive.current &&
					setAdding((a) => ({
						...a,
						[key]: `받는 중 ${Math.round((j.progress ?? 0) * 100)}%`,
					})),
			);
			const id = job.result?.asset_id;
			if (typeof id === "string") setWaiting((w) => [...w, id]);
		} catch (e) {
			if (alive.current) setError(problem(e));
		} finally {
			if (alive.current)
				setAdding((a) => {
					const { [key]: _, ...rest } = a;
					return rest;
				});
		}
	};

	const focusResult = (key: string) => {
		setActiveItemKey(key);
		document
			.querySelector<HTMLElement>(
				`[data-testid="visual-search-results"] [data-result-key="${key}"]`,
			)
			?.focus();
	};
	const setPreviewState = (key: string, state: PreviewState) => {
		if (!alive.current) return;
		setPreviewStates((current) => ({ ...current, [key]: state }));
	};

	const onResultsKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
		if (items.length === 0) return;
		const at = items.findIndex((item) => keyOf(item) === activeItemKey);
		const next =
			items[listStep(event.key, Math.max(0, at), items.length) ?? -1];
		if (next) {
			event.preventDefault();
			focusResult(keyOf(next));
		} else if (event.key === "Enter" || event.key === " ") {
			const item = items[at];
			if (!item) return;
			event.preventDefault();
			void add(item);
		}
	};

	return (
		<section
			className={s.panel}
			aria-label="사진과 영상 검색"
			data-testid="visual-search"
		>
			<Tabs<VisualKind>
				look="segmented"
				ariaLabel="찾을 종류"
				value={kind}
				onValueChange={pickKind}
				items={KINDS.map((k) => ({
					id: k,
					label: KIND_LABELS[k],
					testId: `visual-kind-${k}`,
				}))}
			/>
			{shown.length > 0 ? (
				<div className={s.sources}>
					<Tabs<string>
						look="pill"
						ariaLabel="검색 출처"
						testId="visual-sources"
						value={
							shown.some((x) => x.id === sourceId)
								? sourceId
								: (shown[0]?.id ?? "")
						}
						onValueChange={pickSource}
						items={shown.map((x) => ({
							id: x.id,
							// the first word fits the row ("Openverse 이미지" -> "Openverse"); the full name is read out
							label: x.label.split(" ")[0] ?? x.label,
							ariaLabel: x.label,
							testId: `visual-source-${x.id}`,
						}))}
					/>
				</div>
			) : null}
			<form
				className={s.form}
				onSubmit={submit}
				data-testid="visual-search-form"
			>
				<input
					className={s.query}
					type="search"
					value={query}
					onChange={(e) => setQuery(e.target.value)}
					placeholder="찾을 말 (예: city night)"
					aria-label="찾을 말"
					maxLength={200}
					data-testid="visual-search-query"
				/>
				<Button
					type="submit"
					variant="primary"
					icon={<SearchIcon />}
					aria-label="찾기"
					disabled={busy || !query.trim() || !source || needsKey}
					data-testid="visual-search-submit"
				/>
			</form>
			<div className={s.options}>
				<div>
					<Switch
						aria-label="세로만"
						checked={portrait}
						onCheckedChange={setPortrait}
						data-testid="visual-search-portrait"
					/>
					<span>세로만</span>
				</div>
			</div>
			{needsKey && source ? (
				<KeyMissingRow
					name={source.label}
					keyName={source.key_names[0]}
					testId="visual-search-key"
					buttonTestId="visual-search-open-keys"
				/>
			) : null}
			{error ? (
				<p className={s.error} role="alert" data-testid="visual-search-error">
					<WarningIcon />
					{error}
				</p>
			) : null}
			{searched && items.length === 0 && !busy ? (
				<p className={s.empty} data-testid="visual-search-empty">
					허용 라이선스인 결과가 없습니다
				</p>
			) : null}
			<Collection
				as="ul"
				ariaLabel="검색 결과"
				className={s.grid}
				data-testid="visual-search-results"
				data-virtualized="page"
				data-window-size={items.length}
				aria-activedescendant={
					activeItemKey ? `visual-option-${activeItemKey}` : undefined
				}
				onKeyDown={onResultsKeyDown}
			>
				{items.map((item, index) => {
					const key = keyOf(item);
					const state = adding[key];
					const previewState = previewStates[key] ?? "idle";
					const nc = !item.license_commercial;
					const optionProps = {
						role: "option" as const,
						tabIndex: activeItemKey === key ? 0 : -1,
						"aria-selected": false,
						"aria-setsize": items.length,
						"aria-posinset": index + 1,
					};
					return (
						<li
							key={key}
							className={s.card}
							data-testid={`visual-result-${item.id}`}
							data-result-key={key}
							id={`visual-option-${key}`}
							{...optionProps}
							onFocus={() => setActiveItemKey(key)}
						>
							<span
								className={s.thumb}
								data-preview-state={previewState}
								aria-busy={previewState === "loading"}
							>
								<img
									src={item.preview}
									alt=""
									loading="lazy"
									draggable={false}
								/>
								{item.preview_video ? (
									<video
										className={s.moving}
										src={item.preview_video}
										muted
										loop
										playsInline
										preload="none"
										onMouseEnter={(e) => {
											const video = e.currentTarget;
											setPreviewState(key, "loading");
											void video.play().then(
												() =>
													setPreviewState(
														key,
														video.paused ? "idle" : "playing",
													),
												() => setPreviewState(key, "error"),
											);
										}}
										onMouseLeave={(e) => {
											e.currentTarget.pause();
											setPreviewState(key, "idle");
										}}
										onPlaying={() => setPreviewState(key, "playing")}
										onWaiting={() => setPreviewState(key, "loading")}
										onStalled={() => setPreviewState(key, "loading")}
										onError={() => setPreviewState(key, "error")}
									/>
								) : null}
								{previewState === "loading" ? (
									<span className={s.previewStatus} role="status">
										<LoaderIcon spinning inline size={12} /> 미리보기 불러오는
										중
									</span>
								) : previewState === "error" ? (
									<span className={s.previewStatus} role="status">
										<WarningIcon /> 미리보기를 재생하지 못했습니다
									</span>
								) : null}
								{item.duration_ms ? (
									<i className={s.duration}>{seconds(item.duration_ms)}</i>
								) : null}
								{nc ? (
									<i
										className={s.nc}
										title="수익을 내는 게시물에 쓸 수 없습니다"
										data-testid={`visual-result-${item.id}-nc`}
									>
										비상업
									</i>
								) : null}
								<Button
									className={s.add}
									icon={<PlusIcon />}
									aria-label={`${item.title} 넣기${nc ? " (비상업 이용만)" : ""}`}
									title={
										nc
											? "재생 헤드에 넣기. 비상업 이용만: 수익을 내는 게시물에 쓸 수 없습니다"
											: "재생 헤드에 넣기"
									}
									disabled={!!state}
									onClick={() => void add(item)}
									data-testid={`visual-result-${item.id}-add`}
								/>
								{state ? (
									<i
										className={s.state}
										data-testid={`visual-result-${item.id}-state`}
									>
										<LoaderIcon spinning inline size={10} /> {state}
									</i>
								) : null}
							</span>
							<span className={s.text}>
								<b title={item.title}>{item.title}</b>
								<a
									href={item.source_url}
									target="_blank"
									rel="noreferrer"
									title={item.attribution_text}
								>
									{item.author}
								</a>
								<small
									className={
										item.license_credit === "required" ? s.credit : undefined
									}
									data-testid={`visual-result-${item.id}-license`}
								>
									{item.license_label}
									{item.license_credit === "required" ? ", 출처 표기 필요" : ""}
									{item.license_condition ? `, ${item.license_condition}` : ""}
								</small>
							</span>
						</li>
					);
				})}
			</Collection>
			{items.length > 0 && pages !== null && page < pages ? (
				<Button
					className={s.more}
					disabled={busy}
					onClick={() => void search(page + 1)}
					data-testid="visual-search-more"
				>
					더 보기
				</Button>
			) : null}
			{source ? (
				<footer className={s.foot} data-testid="visual-search-provider">
					{source.brand_logo ? (
						<BrandLogo
							search="visual-search"
							source={source.id}
							name={source.label}
							href={source.home_url}
							testId="visual-search-provider-link"
						/>
					) : (
						<a
							href={source.home_url}
							target="_blank"
							rel="noreferrer"
							data-testid="visual-search-provider-link"
						>
							{source.label}
						</a>
					)}
					에서 찾은 결과
					{source.id === "openverse-images"
						? ". Openverse는 이 앱을 보증하지 않고 라이선스도 확인해 주지 않으니 원본 페이지에서 확인하세요"
						: source.id === "coverr"
							? ". Coverr API로 받은 영상은 비상업 이용만 됩니다"
							: ""}
				</footer>
			) : null}
		</section>
	);
}
