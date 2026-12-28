// The 미디어 tool's panel (glossary 도구 탭): the media bin (glossary 미디어 보관함, docs/editor-structure.md 8), CapCut-style
// (#1141). A bar on top: "+ 가져오기" (from the device, or from the library when the page offers it), the view
// (grid of square thumbnails or a list), the order (imported, name, length) and, in 미디어, a kind filter (영상,
// 사진, 소리). The cards are the document's assets that can sit on a track: a thumbnail (a frame, the picture, or the
// sound's waveform) with the length on it, the name under it, and "추가됨" once a segment uses the asset. An empty
// bin is one big import area that also takes files dropped on it (into the bin only; files dropped on the timeline
// or the canvas go in at once). Importing puts files here and changes nothing on the timeline (asset.add); the new
// cards come in picked. A card's + (shown on hover or focus, "트랙에 추가") puts it on the main track edge nearest
// the playhead (sound on an audio track); dragging puts it where it lands. Several picked cards go in together in
// the order they were picked, as one history entry; the foot counts them. Right-click (or the context-menu key)
// opens 트랙에 추가 and 지우기; 지우기 (also Delete on a card) is asset.delete and is off while a segment uses the
// asset. The 오디오 tool shows the same bin with only its sound cards (`sound`, #1146): its picker takes sound files
// and its test hooks start with `audio-`, so the two panels never share a hook.
import {
	type Asset,
	assetUseCounts,
	type VideoDocument,
} from "@fishcut/core/document";
import { DESKTOP_MEDIA_ACCEPT } from "@fishcut/core/protocol/media-import";
import {
	type DragEvent,
	type KeyboardEvent,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import {
	type DocumentEditor,
	inBin,
	insertAtPlayhead,
	MEDIA_DRAG_TYPE,
} from "@/features/edit";
import type { Playback } from "@/features/playback";
import type { Selection } from "@/features/select-segment";
import { daemon } from "@/shared/api";
import { loadPeaks, useWorkspacePaneVisible } from "@/shared/lib";
import { listStep } from "@/shared/lib/list-step.ts";
import { two } from "@/shared/lib/time.ts";
import { whileLive } from "@/shared/lib/while-live.ts";
import {
	AudioIcon,
	ChevronDownIcon,
	Collection,
	LoaderIcon,
	MediaIcon,
	PlusIcon,
	TrackRowsIcon,
} from "@/shared/ui";
import { FileInput } from "@/shared/ui/FileInput.tsx";
import { Select } from "@/shared/ui/Select.tsx";

export interface MediaBinProps {
	projectId: string;
	doc: VideoDocument;
	editor: DocumentEditor;
	playback: Playback;
	selection: Selection;
	/** Files from the picker or the import area go into the bin only. */
	onImport(files: FileList | readonly File[] | null): Promise<void>;
	/** "+ 가져오기 > 라이브러리에서": when given, the import button is a menu (장치에서, 라이브러리에서). */
	onLibrary?(): void;
	/** The 오디오 tool: only sound cards, a picker for sound files. */
	sound?: boolean;
}

type View = "grid" | "list";
type Order = "imported" | "name" | "length";
type Filter = "all" | "video" | "image" | "audio";

const ORDERS: readonly [Order, string][] = [
	["imported", "가져온 순"],
	["name", "이름순"],
	["length", "길이순"],
];
const FILTERS: readonly [Filter, string][] = [
	["all", "모두"],
	["video", "영상"],
	["image", "사진"],
	["audio", "소리"],
];
/** How many cards a page key moves by. */
const PAGE_STEPS: { [key: string]: number } = { PageDown: 6, PageUp: -6 };

const VIRTUAL_PAGE_SIZE = 60;

/** "00:12", "01:05", "1:02:03": the length badge on a thumbnail (empty for a picture). */
export function badgeOf(asset: Asset): string {
	const us = Number(asset.props.duration_us ?? 0);
	if (asset.kind === "image" || !(us > 0)) return "";
	const total = Math.round(us / 1e6);
	const h = Math.floor(total / 3600);
	const m = Math.floor((total % 3600) / 60);
	const s = total % 60;
	return h > 0 ? `${h}:${two(m)}:${two(s)}` : `${two(m)}:${two(s)}`;
}

/** The sound's waveform over its whole length (the timeline's peaks, shared/lib peaks.ts). */
function WaveThumb({ projectId, asset }: { projectId: string; asset: Asset }) {
	const canvas = useRef<HTMLCanvasElement>(null);
	const [loading, setLoading] = useState(true);
	const sha = asset.source?.sha256;
	useEffect(() => {
		setLoading(true);
		return whileLive(loadPeaks(projectId, asset.id, sha), (peaks) => {
			setLoading(false);
			const c = canvas.current;
			const ctx = c?.getContext("2d");
			if (!c || !ctx || !peaks || peaks.values.length === 0) return;
			const w = c.width;
			const h = c.height;
			ctx.clearRect(0, 0, w, h);
			ctx.fillStyle = getComputedStyle(c).color;
			const per = peaks.values.length / w;
			for (let x = 0; x < w; x++) {
				let peak = 0;
				for (let i = Math.floor(x * per); i < Math.ceil((x + 1) * per); i++)
					peak = Math.max(peak, peaks.values[i] ?? 0);
				// the same dB scale as the timeline's waveform (48 dB below full scale is silence)
				const level = peak / 255;
				const height =
					level > 0
						? Math.min(1, Math.max(0, 1 + (20 * Math.log10(level)) / 48))
						: 0;
				const bar = Math.max(1, height * h * 0.95);
				ctx.fillRect(x, (h - bar) / 2, 1, bar);
			}
		});
	}, [projectId, asset.id, sha]);
	return (
		<span className="bin-preview bin-preview-audio">
			<AudioIcon />
			<canvas ref={canvas} width={120} height={48} />
			{loading ? (
				<span
					className="bin-preview-loading"
					role="status"
					aria-label="파형 불러오는 중"
					data-testid="bin-waveform-loading"
				>
					<LoaderIcon spinning inline size={12} />
				</span>
			) : null}
		</span>
	);
}

function Preview({ projectId, asset }: { projectId: string; asset: Asset }) {
	const src = daemon.mediaUrl(projectId, asset.id);
	if (asset.kind === "image")
		return (
			<img
				className="bin-preview"
				src={src}
				alt=""
				loading="lazy"
				decoding="async"
				draggable={false}
			/>
		);
	if (asset.kind === "video") return <LazyVideoPreview src={src} />;
	return <WaveThumb projectId={projectId} asset={asset} />;
}

/** Load one thumbnail only when it is near the bin's scroll viewport. */
function LazyVideoPreview({ src }: { src: string }) {
	const ref = useRef<HTMLVideoElement>(null);
	const [nearby, setNearby] = useState(false);
	const [loading, setLoading] = useState(false);
	useEffect(() => {
		const video = ref.current;
		if (!video) return;
		if (typeof IntersectionObserver === "undefined") {
			setNearby(true);
			return;
		}
		const root = (() => {
			for (
				let parent = video.parentElement;
				parent;
				parent = parent.parentElement
			)
				if (
					["auto", "scroll", "overlay"].includes(
						getComputedStyle(parent).overflowY,
					)
				)
					return parent;
			return null;
		})();
		const observer = new IntersectionObserver(
			([entry]) => {
				if (!entry?.isIntersecting) return;
				setNearby(true);
				observer.disconnect();
			},
			{ root, rootMargin: "200px" },
		);
		observer.observe(video);
		return () => observer.disconnect();
	}, []);
	return (
		<>
			<video
				ref={ref}
				className="bin-preview"
				src={nearby ? `${src}#t=0.1` : undefined}
				preload={nearby ? "metadata" : "none"}
				muted
				playsInline
				draggable={false}
				onLoadStart={() => setLoading(true)}
				onLoadedMetadata={() => setLoading(false)}
				onError={() => setLoading(false)}
			/>
			{loading ? (
				<span
					className="bin-preview-loading"
					role="status"
					aria-label="영상 미리보기 불러오는 중"
					data-testid="bin-video-preview-loading"
				>
					<LoaderIcon spinning inline size={12} />
				</span>
			) : null}
		</>
	);
}

const nameOf = (a: Asset) => a.name ?? a.id;

export function MediaBin({
	projectId,
	doc,
	editor,
	playback,
	selection,
	onImport,
	onLibrary,
	sound = false,
}: MediaBinProps) {
	// test hooks: `bin-…` in 미디어, `audio-…` in 오디오 (both panels can be in the page at once)
	const hook = sound ? "audio" : "bin";
	const fileRef = useRef<HTMLInputElement>(null);
	const listRef = useRef<HTMLDivElement>(null);
	const typeahead = useRef("");
	const typeaheadTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
	/** Picked cards, in the order they were picked. */
	const [picked, setPicked] = useState<string[]>([]);
	const [activeId, setActiveId] = useState<string | null>(null);
	const [visibleCount, setVisibleCount] = useState(VIRTUAL_PAGE_SIZE);
	const [view, setView] = useState<View>("grid");
	const [order, setOrder] = useState<Order>("imported");
	const [filter, setFilter] = useState<Filter>("all");
	const [menu, setMenu] = useState<{ id: string; x: number; y: number } | null>(
		null,
	);
	const [importMenu, setImportMenu] = useState(false);
	const [over, setOver] = useState(false);
	const [importing, setImporting] = useState(false);
	/** The ids the bin had when an import started: the cards that appear after it come in picked. */
	const before = useRef<Set<string> | null>(null);

	const all = useMemo(
		() => doc.assets.filter((a) => inBin(a) && (!sound || a.kind === "audio")),
		[doc, sound],
	);
	const cards = useMemo(() => {
		const shown = all.filter((a) => filter === "all" || a.kind === filter);
		if (order === "name")
			return [...shown].sort((a, b) => nameOf(a).localeCompare(nameOf(b)));
		if (order === "length")
			return [...shown].sort(
				(a, b) =>
					Number(b.props.duration_us ?? 0) - Number(a.props.duration_us ?? 0),
			);
		return shown;
	}, [all, filter, order]);
	const usage = useMemo(() => assetUseCounts(doc), [doc]);
	const visibleCards = cards.slice(0, visibleCount);
	const alive = picked.filter((id) => all.some((a) => a.id === id));

	// biome-ignore lint/correctness/useExhaustiveDependencies: filter, order and view reset the deterministic collection window.
	useEffect(() => {
		setVisibleCount(VIRTUAL_PAGE_SIZE);
	}, [filter, order, view]);

	useEffect(() => {
		if (cards.length === 0) {
			setActiveId(null);
			return;
		}
		if (!activeId || !cards.some((asset) => asset.id === activeId))
			setActiveId(cards[0]?.id ?? null);
	}, [cards, activeId]);

	// new cards after an import come in picked (CapCut-style), in the order they were added
	useEffect(() => {
		const had = before.current;
		if (!had) return;
		const fresh = all.filter((a) => !had.has(a.id)).map((a) => a.id);
		if (fresh.length === 0) return;
		before.current = null;
		setPicked(fresh);
	}, [all]);

	const paneVisible = useWorkspacePaneVisible();
	// the card menu closes on a click elsewhere, Escape or a scroll
	useEffect(() => {
		if (!paneVisible || (!menu && !importMenu)) return;
		const close = (e: Event) => {
			if (
				e.type === "keydown" &&
				(e as globalThis.KeyboardEvent).key !== "Escape"
			)
				return;
			if (
				e.type === "pointerdown" &&
				(e.target as Element | null)?.closest(".bin-menu, .bin-import-button")
			)
				return;
			setMenu(null);
			setImportMenu(false);
		};
		window.addEventListener("pointerdown", close, true);
		window.addEventListener("keydown", close, true);
		window.addEventListener("scroll", close, true);
		return () => {
			window.removeEventListener("pointerdown", close, true);
			window.removeEventListener("keydown", close, true);
			window.removeEventListener("scroll", close, true);
		};
	}, [menu, importMenu, paneVisible]);

	const importFiles = async (files: FileList | readonly File[] | null) => {
		if (!files || files.length === 0 || importing) return;
		before.current = new Set(all.map((a) => a.id));
		setImporting(true);
		try {
			await onImport(files);
		} finally {
			setImporting(false);
		}
	};

	/** The cards a press on `id` acts on: all picked ones when `id` is one of them, else just `id`. */
	const group = (id: string): string[] => (alive.includes(id) ? alive : [id]);

	const insert = (ids: string[]) =>
		insertAtPlayhead(
			{ doc, editor, playback, selection },
			ids,
			ids.length === 1 ? "보관함에서 넣기" : `보관함에서 ${ids.length}개 넣기`,
		);

	const remove = (asset: Asset) => {
		if ((usage.get(asset.id) ?? 0) > 0) return;
		void editor.apply(
			{ type: "asset.delete", params: { asset_id: asset.id } },
			"보관함에서 지우기",
		);
	};

	const pick = (id: string, additive: boolean) =>
		setPicked((p) =>
			additive
				? p.includes(id)
					? p.filter((x) => x !== id)
					: [...p, id]
				: p.length === 1 && p[0] === id
					? []
					: [id],
		);

	/**
	 * Makes `id` the active card. The cards themselves are never focused (#1741): while the list holds focus it names
	 * the card with aria-activedescendant, and while focus sits on a button inside a card it moves to the same button of
	 * the new card. That happens a frame later, because the card may still be outside the window drawn, and only while
	 * focus is still inside the list, so a press that left the list in the meantime keeps its focus (#1708).
	 */
	const focusOption = (id: string | undefined) => {
		if (!id) return;
		const list = listRef.current;
		const inside = document.activeElement;
		const kind =
			list && inside !== list && list.contains(inside)
				? inside?.closest(".bin-add")
					? ".bin-add"
					: ".bin-card-main"
				: null;
		setActiveId(id);
		const index = cards.findIndex((asset) => asset.id === id);
		if (index >= visibleCount) setVisibleCount(index + 1);
		requestAnimationFrame(() => {
			const card = listRef.current?.querySelector<HTMLElement>(
				`[data-asset-id="${id}"]`,
			);
			card?.scrollIntoView({ block: "nearest" });
			if (kind && listRef.current?.contains(document.activeElement))
				card?.querySelector<HTMLElement>(kind)?.focus();
		});
	};

	const onCollectionKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
		const count = cards.length;
		const at = Math.max(
			0,
			cards.findIndex((asset) => asset.id === activeId),
		);
		const page = PAGE_STEPS[event.key];
		const next = page
			? (at + page + count) % count
			: listStep(event.key, at, count);
		if (next !== undefined) {
			event.preventDefault();
			focusOption(cards[next]?.id);
			return;
		}
		if (event.key === "Enter" || event.key === " ") {
			// a button inside a card (its body, the +) does its own press: only the list itself picks the active card
			if (event.target !== event.currentTarget || !activeId) return;
			event.preventDefault();
			pick(activeId, event.shiftKey || event.metaKey || event.ctrlKey);
			return;
		}
		if (
			event.key.length === 1 &&
			!event.altKey &&
			!event.ctrlKey &&
			!event.metaKey
		) {
			typeahead.current = `${typeahead.current}${event.key.toLocaleLowerCase()}`;
			if (typeaheadTimer.current) clearTimeout(typeaheadTimer.current);
			typeaheadTimer.current = setTimeout(() => {
				typeahead.current = "";
			}, 500);
			const found = cards.find((asset) =>
				nameOf(asset).toLocaleLowerCase().startsWith(typeahead.current),
			);
			if (found) focusOption(found.id);
		}
	};

	const openPicker = () => {
		setImportMenu(false);
		fileRef.current?.click();
	};

	const cardKeys = (e: KeyboardEvent<HTMLButtonElement>, asset: Asset) => {
		if (e.key === "Delete" || e.key === "Backspace") {
			e.preventDefault();
			e.stopPropagation();
			remove(asset);
		} else if (e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey)) {
			e.preventDefault();
			e.stopPropagation();
			const r = e.currentTarget.getBoundingClientRect();
			setMenu({ id: asset.id, x: r.left + 12, y: r.top + 12 });
		}
	};

	const dropArea = {
		onDragOver: (e: DragEvent) => {
			if (!e.dataTransfer.types.includes("Files")) return;
			e.preventDefault();
			e.stopPropagation();
			setOver(true);
		},
		onDragLeave: (e: DragEvent) => {
			if (!e.currentTarget.contains(e.relatedTarget as Node | null))
				setOver(false);
		},
		onDrop: (e: DragEvent) => {
			if (!e.dataTransfer.files.length) return;
			// into the bin only: the editor's own drop handler would put the files on the timeline
			e.preventDefault();
			e.stopPropagation();
			setOver(false);
			void importFiles(Array.from(e.dataTransfer.files));
		},
	};

	const menuAsset = menu ? all.find((a) => a.id === menu.id) : undefined;
	const menuUses = menuAsset ? (usage.get(menuAsset.id) ?? 0) : 0;
	const name = sound ? "오디오" : "미디어";
	const viewLabel = view === "grid" ? "목록으로 보기" : "격자로 보기";

	return (
		<section
			className={`studio-layers media-bin${over ? " is-drop-target" : ""}`}
			aria-label={name}
			data-testid={sound ? "audio-bin" : "media-bin"}
			aria-busy={importing}
			{...dropArea}
		>
			<div className="bin-toolbar">
				<div className="bin-import">
					<button
						type="button"
						className="bin-import-button"
						disabled={importing}
						data-testid={sound ? "import-audio" : "import-media"}
						aria-haspopup={onLibrary ? "menu" : undefined}
						aria-expanded={onLibrary ? importMenu : undefined}
						onClick={() =>
							onLibrary ? setImportMenu(!importMenu) : openPicker()
						}
					>
						<PlusIcon />
						<span>{importing ? "가져오는 중" : "가져오기"}</span>
						{onLibrary ? <ChevronDownIcon /> : null}
					</button>
					{importMenu && onLibrary ? (
						<div className="bin-menu bin-import-menu" role="menu">
							<button
								type="button"
								role="menuitem"
								data-testid={`${hook}-import-device`}
								onClick={openPicker}
							>
								장치에서
							</button>
							<button
								type="button"
								role="menuitem"
								data-testid={`${hook}-import-library`}
								onClick={() => {
									setImportMenu(false);
									onLibrary();
								}}
							>
								라이브러리에서
							</button>
						</div>
					) : null}
				</div>
				<FileInput
					ref={fileRef}
					multiple
					accept={sound ? "audio/*" : DESKTOP_MEDIA_ACCEPT}
					data-testid={sound ? "import-audio-input" : "import-input"}
					onFiles={importFiles}
					disabled={importing}
				/>
				{importing ? (
					<span className="bin-import-status" role="status">
						<LoaderIcon spinning inline size={12} /> 파일을 가져오는 중
					</span>
				) : null}
				<span className="bin-toolbar-gap" />
				<button
					type="button"
					className="bin-tool"
					data-testid={`${hook}-view`}
					data-view={view}
					aria-label={viewLabel}
					title={viewLabel}
					onClick={() => setView(view === "grid" ? "list" : "grid")}
				>
					{view === "grid" ? <TrackRowsIcon /> : <MediaIcon />}
				</button>
				<Select<Order>
					className="bin-tool"
					aria-label="정렬"
					title="정렬"
					data-testid={`${hook}-order`}
					value={order}
					onPick={setOrder}
					options={ORDERS}
				/>
				{sound ? null : (
					<Select<Filter>
						className="bin-tool"
						aria-label="종류 거르기"
						title="종류 거르기"
						data-testid={`${hook}-filter`}
						value={filter}
						onPick={setFilter}
						options={FILTERS}
					/>
				)}
			</div>
			{all.length === 0 ? (
				<button
					type="button"
					className="bin-drop"
					data-testid={`${hook}-empty`}
					onClick={openPicker}
				>
					<span className="bin-drop-plus">
						<PlusIcon />
					</span>
					<b>가져오기</b>
					<small>
						{sound
							? "여기로 오디오 파일을 끌어 놓으세요."
							: "여기로 동영상, 사진, 오디오 파일을 끌어 놓으세요."}
					</small>
				</button>
			) : (
				<>
					<div className="bin-section-label">
						{FILTERS.find(([f]) => f === filter)?.[1]}
					</div>
					<Collection
						ref={listRef}
						ariaLabel={`${name} 항목`}
						multiple
						aria-activedescendant={
							activeId ? `${hook}-option-${activeId}` : undefined
						}
						onKeyDown={onCollectionKeyDown}
						onFocus={(event) => {
							if (event.target === event.currentTarget && !activeId)
								setActiveId(cards[0]?.id ?? null);
						}}
						className={`bin-list${view === "grid" ? " is-grid" : ""}`}
						data-testid={`${hook}-list`}
						data-view={view}
						data-virtualized="prefix-window"
						data-window-size={visibleCards.length}
						onScroll={(event) => {
							const element = event.currentTarget;
							if (
								element.scrollTop + element.clientHeight >=
								element.scrollHeight - 120
							)
								setVisibleCount((count) =>
									Math.min(cards.length, count + VIRTUAL_PAGE_SIZE),
								);
						}}
					>
						{visibleCards.map((asset, index) => {
							const uses = usage.get(asset.id) ?? 0;
							const at = alive.indexOf(asset.id);
							const badge = badgeOf(asset);
							const many = alive.length > 1 && alive.includes(asset.id);
							return (
								<div
									key={asset.id}
									className={`bin-card${at >= 0 ? " is-picked" : ""}${activeId === asset.id ? " is-active" : ""}`}
									data-testid={`${hook}-card-${asset.id}`}
									data-asset-id={asset.id}
									data-uses={uses}
									id={`${hook}-option-${asset.id}`}
									role="option"
									tabIndex={-1}
									aria-selected={at >= 0}
									aria-setsize={cards.length}
									aria-posinset={index + 1}
									aria-label={`${nameOf(asset)}${uses > 0 ? `, 타임라인 ${uses}곳에서 사용` : ""}`}
									onFocus={() => setActiveId(asset.id)}
									draggable
									onDragStart={(e) => {
										e.dataTransfer.setData(
											MEDIA_DRAG_TYPE,
											JSON.stringify(group(asset.id)),
										);
										e.dataTransfer.effectAllowed = "copy";
									}}
									onContextMenu={(e) => {
										e.preventDefault();
										setMenu({ id: asset.id, x: e.clientX, y: e.clientY });
									}}
								>
									<button
										type="button"
										className="bin-card-main"
										aria-pressed={at >= 0}
										title={`${nameOf(asset)} / 눌러서 고르기, Shift나 Cmd로 여럿 고르기, 오른쪽 클릭으로 메뉴`}
										onClick={(e) =>
											pick(asset.id, e.shiftKey || e.metaKey || e.ctrlKey)
										}
										onKeyDown={(e) => cardKeys(e, asset)}
									>
										<span className="bin-thumb">
											<Preview projectId={projectId} asset={asset} />
											{badge && view === "grid" ? (
												<i
													className="bin-duration"
													data-testid={`${hook}-duration-${asset.id}`}
												>
													{badge}
												</i>
											) : null}
											{uses > 0 ? (
												<i
													className="bin-added"
													data-testid={`${hook}-uses-${asset.id}`}
													title={`타임라인에서 ${uses}곳이 씁니다`}
												>
													추가됨
												</i>
											) : null}
											{at >= 0 && alive.length > 1 ? (
												<i className="bin-order">{at + 1}</i>
											) : null}
										</span>
										<span className="bin-card-text">
											<b>{nameOf(asset)}</b>
											{badge && view !== "grid" ? (
												<small
													className="bin-card-duration"
													data-testid={`${hook}-duration-${asset.id}`}
												>
													{badge}
												</small>
											) : null}
										</span>
									</button>
									<button
										type="button"
										className="bin-add"
										data-testid={`${hook}-add-${asset.id}`}
										aria-label="트랙에 추가"
										data-tip={
											many
												? `고른 ${alive.length}개를 트랙에 추가`
												: "트랙에 추가"
										}
										onClick={() => void insert(group(asset.id))}
									>
										<PlusIcon />
									</button>
								</div>
							);
						})}
					</Collection>
				</>
			)}
			{alive.length > 0 ? (
				<footer className="studio-layers-foot" data-testid={`${hook}-foot`}>
					{alive.length}개 항목 선택됨
				</footer>
			) : null}
			{menu && menuAsset ? (
				<div
					className="bin-menu"
					role="menu"
					aria-label={`${nameOf(menuAsset)} 메뉴`}
					style={{ left: menu.x, top: menu.y }}
					data-testid={`${hook}-menu`}
				>
					<button
						type="button"
						role="menuitem"
						onClick={() => {
							setMenu(null);
							void insert(group(menuAsset.id));
						}}
					>
						트랙에 추가
					</button>
					<button
						type="button"
						role="menuitem"
						data-testid={`${hook}-delete-${menuAsset.id}`}
						disabled={menuUses > 0}
						title={
							menuUses > 0
								? `타임라인에서 ${menuUses}곳이 쓰는 중이라 지울 수 없습니다`
								: "보관함에서 지우기 (프로젝트 폴더의 파일은 그대로)"
						}
						onClick={() => {
							setMenu(null);
							remove(menuAsset);
						}}
					>
						지우기
					</button>
				</div>
			) : null}
		</section>
	);
}
