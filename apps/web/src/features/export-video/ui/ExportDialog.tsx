// The export dialog (CapCut식 내보내기 창, #1145, a modal <dialog> #1701): the 내보내기 button opens it instead of
// starting at once. Left, the cover (the picture at the playhead until 커버 편집 picks another frame or an image asset, #1164); right, the file
// name and folder (저장 위치: the desktop window's folder button opens the native picker, a browser tab writes into
// the project's default output folder), the 동영상 section (resolution, bitrate, codec,
// container, frame rate (core FRAME_RATES, the project settings list), the colour space every export has), the 오디오 section (a sound file next to the video), and at
// the bottom the length and an estimated size with 취소 / 내보내기. Every list comes from the export settings
// (packages/core/protocol/export-settings.ts) and the codecs this machine's ffmpeg can make (GET /api/export/options);
// 내보내기 sends them as `export.render` params, the same ones `./fishcut export` takes. 취소 closes it and writes nothing.
// Where it differs from CapCut and why: apps/web/README.md "내보내기 창".
import {
	documentDuration,
	FRAME_RATES,
	type VideoDocument,
} from "@fishcut/core/document";
import type { Json } from "@fishcut/core/kernel";
import {
	CUSTOM_KBPS,
	codecById,
	documentFrameRate,
	documentResolution,
	EXPORT_AUDIO_FILES,
	EXPORT_BITRATES,
	EXPORT_CODECS,
	EXPORT_COLOR_SPACE,
	EXPORT_CONTAINERS,
	EXPORT_RESOLUTIONS,
	type ExportAudioFile,
	type ExportBitrate,
	type ExportContainer,
	type ExportSettings,
	estimateExportBytes,
	exportSize,
	MAX_NAME,
} from "@fishcut/core/protocol/export-settings";
import {
	type CSSProperties,
	useEffect,
	useId,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { daemon, type ExportCodecAvailability } from "@/shared/api";
import {
	canPickExportFolder,
	errorMessage,
	type PickedExportFolder,
	pickExportFolder,
	timecodeOf,
	useWorkspacePaneVisible,
} from "@/shared/lib";
import {
	Button,
	CheckIcon,
	ChevronDownIcon,
	ChevronUpIcon,
	FilmIcon,
	LoaderIcon,
	rangeFill,
} from "@/shared/ui";
import { exportSelection } from "../model/export-selection.ts";

export interface ExportDialogProps {
	doc: VideoDocument;
	/** The daemon's default folder for this project's results. */
	outputDir?: string;
	/** The picture at the playhead when the dialog opened (a data URL), or null: the default cover. */
	cover: string | null;
	/** The playhead time when the dialog opened (the default cover frame), µs. */
	playheadUs: number;
	/** The document's picture at a timeline time (커버 편집's frame), or null when it cannot be read. */
	coverAt(timeUs: number, doc: VideoDocument): Promise<string | null>;
	/** URL the daemon serves an asset's file at (커버 편집's images). */
	imageUrl(assetId: string): string;
	onCancel(): void;
	onExport(params: { [key: string]: Json }): void;
	/** 고른 조각 내보내기 (#1168): the segment's name; the export is that segment alone. */
	only?: string;
	segmentId?: string;
}

interface ChoiceItem {
	id: string;
	label: string;
	note?: string;
	disabled?: string | null;
	/** `disabled` says an answer that is still on its way. */
	waiting?: boolean;
}

/** A field whose list opens inside the window (a native select's menu is a separate window and cannot be styled). */
function Choice({
	id,
	label,
	value,
	items,
	disabled,
	onPick,
}: {
	id: string;
	label: string;
	value: string;
	items: readonly ChoiceItem[];
	disabled?: boolean;
	onPick(id: string): void;
}) {
	const paneVisible = useWorkspacePaneVisible();
	const [open, setOpen] = useState(false);
	// the list is placed against the window (the dialog body scrolls and would clip it): under the field, or above
	// it when the window has more room there
	const [place, setPlace] = useState<CSSProperties | undefined>();
	const root = useRef<HTMLDivElement>(null);
	const face = useRef<HTMLButtonElement>(null);
	const list = useRef<HTMLDivElement>(null);
	const listId = useId();
	// a pick, Escape or Tab closes the list and gives the focus back to the field
	const close = () => {
		setOpen(false);
		face.current?.focus({ preventScroll: true });
	};
	useLayoutEffect(() => {
		if (!paneVisible || !open || !root.current || !list.current) {
			setPlace(undefined);
			return;
		}
		const face = root.current.getBoundingClientRect();
		const need = list.current.scrollHeight + 4;
		const below = window.innerHeight - face.bottom - 8;
		const above = face.top - 8;
		const side = { left: face.left, width: face.width };
		setPlace(
			need <= below || below >= above
				? { top: face.bottom + 4, maxHeight: below, ...side }
				: {
						bottom: window.innerHeight - face.top + 4,
						maxHeight: above,
						...side,
					},
		);
	}, [open, paneVisible]);
	// once placed (hidden until then, and a hidden element takes no focus) the list takes the focus on the picked
	// item, as the project settings' ratio list does
	useEffect(() => {
		if (!paneVisible || !place || !list.current) return;
		(
			list.current.querySelector<HTMLElement>(
				'[aria-selected="true"]:not(:disabled)',
			) ??
			list.current.querySelector<HTMLElement>('[role="option"]:not(:disabled)')
		)?.focus();
	}, [place, paneVisible]);
	useEffect(() => {
		if (!open || !paneVisible) return;
		const onDown = (e: PointerEvent) => {
			if (!root.current?.contains(e.target as Node)) setOpen(false);
		};
		// Escape closes only the list: preventDefault keeps the key from asking the dialog to close
		const onKey = (e: KeyboardEvent) => {
			if (e.key === "Escape") {
				e.preventDefault();
				e.stopPropagation();
				setOpen(false);
				face.current?.focus({ preventScroll: true });
			}
		};
		// the list stays where it opened, so a scroll of the dialog closes it
		const onScroll = (e: Event) => {
			if (list.current?.contains(e.target as Node)) return;
			// the focus was in the list: it goes back to the field rather than to the page
			const inside = !!list.current?.contains(document.activeElement);
			setOpen(false);
			if (inside) face.current?.focus({ preventScroll: true });
		};
		window.addEventListener("pointerdown", onDown, true);
		window.addEventListener("keydown", onKey, true);
		window.addEventListener("scroll", onScroll, true);
		return () => {
			window.removeEventListener("pointerdown", onDown, true);
			window.removeEventListener("keydown", onKey, true);
			window.removeEventListener("scroll", onScroll, true);
		};
	}, [open, paneVisible]);
	const current = items.find((i) => i.id === value);
	// up/down, Home/End walk the items that can be picked; Enter and Space pick (the item is a button); Tab leaves
	// the list from the field, so the next Tab stop is the one after the field
	const moveIn = (e: React.KeyboardEvent<HTMLDivElement>) => {
		const options = Array.from(
			e.currentTarget.querySelectorAll<HTMLElement>(
				'[role="option"]:not(:disabled)',
			),
		);
		const at = options.indexOf(document.activeElement as HTMLElement);
		const go = (i: number) =>
			options[(i + options.length) % options.length]?.focus();
		if (e.key === "ArrowDown") go(at + 1);
		else if (e.key === "ArrowUp") go(at < 0 ? -1 : at - 1);
		else if (e.key === "Home") go(0);
		else if (e.key === "End") go(options.length - 1);
		else if (e.key === "Tab") {
			close();
			return;
		} else return;
		e.preventDefault();
	};
	return (
		<div className="export-choice" ref={root}>
			<button
				ref={face}
				type="button"
				className="export-choice-face"
				data-testid={`export-${id}`}
				data-value={value}
				aria-label={label}
				aria-haspopup="listbox"
				aria-expanded={open}
				aria-controls={listId}
				disabled={disabled}
				onClick={() => setOpen((o) => !o)}
			>
				<span>{current?.label ?? value}</span>
				<ChevronDownIcon />
			</button>
			{open ? (
				<div
					ref={list}
					id={listId}
					className="export-choice-list"
					style={place ?? { visibility: "hidden" }}
					role="listbox"
					aria-label={label}
					data-testid={`export-${id}-list`}
					onKeyDown={moveIn}
				>
					{items.map((item) => (
						<button
							key={item.id}
							type="button"
							role="option"
							tabIndex={-1}
							aria-selected={item.id === value}
							className={`export-choice-item${item.id === value ? " is-selected" : ""}`}
							data-testid={`export-${id}-option-${item.id}`}
							disabled={!!item.disabled}
							title={item.disabled ?? undefined}
							onClick={() => {
								onPick(item.id);
								close();
							}}
						>
							<span className="export-choice-label">{item.label}</span>
							{item.note || item.disabled ? (
								<span className="export-choice-note">
									{item.waiting ? (
										<>
											<LoaderIcon spinning inline size={12} />{" "}
										</>
									) : null}
									{item.disabled ?? item.note}
								</span>
							) : null}
							<span className="export-choice-check" aria-hidden="true">
								{item.id === value ? <CheckIcon size={14} /> : null}
							</span>
						</button>
					))}
				</div>
			) : null}
		</div>
	);
}

/** A section head: checkbox (write this part or not) and the arrow that folds the section. */
function SectionHead({
	id,
	label,
	checked,
	open,
	onCheck,
	onToggle,
}: {
	id: string;
	label: string;
	checked: boolean;
	open: boolean;
	onCheck(on: boolean): void;
	onToggle(): void;
}) {
	return (
		<div className="export-section-head">
			<label className="export-check">
				<input
					type="checkbox"
					data-testid={`export-${id}-on`}
					checked={checked}
					onChange={(e) => onCheck(e.currentTarget.checked)}
				/>
				{label}
			</label>
			<button
				type="button"
				className={`export-fold${open ? " is-open" : ""}`}
				data-testid={`export-${id}-fold`}
				aria-expanded={open}
				aria-label={open ? `${label} 접기` : `${label} 펼치기`}
				title={open ? `${label} 접기` : `${label} 펼치기`}
				onClick={onToggle}
			>
				<ChevronUpIcon />
			</button>
		</div>
	);
}

function lengthText(us: number): string {
	const seconds = Math.max(1, Math.round(us / 1e6));
	const m = Math.floor(seconds / 60);
	const s = seconds % 60;
	return m > 0 ? `${m}분 ${s}초` : `${s}초`;
}

function sizeText(bytes: number): string {
	const mb = bytes / 1e6;
	if (mb >= 1000) return `약 ${(mb / 1000).toFixed(1)} GB`;
	if (mb >= 10) return `약 ${Math.round(mb)} MB`;
	return `약 ${Math.max(0.1, mb).toFixed(1)} MB`;
}

export function ExportDialog({
	doc: sourceDoc,
	outputDir,
	cover,
	playheadUs: timelinePlayheadUs,
	coverAt,
	imageUrl,
	onCancel,
	onExport,
	only,
	segmentId,
}: ExportDialogProps) {
	const { doc, playheadUs, available } = useMemo(
		() => exportSelection(sourceDoc, segmentId, timelinePlayheadUs),
		[sourceDoc, segmentId, timelinePlayheadUs],
	);
	const docResolution = documentResolution(doc.canvas);
	const docRate = documentFrameRate(doc.canvas.fps);
	const [name, setName] = useState(doc.name);
	const [video, setVideo] = useState(true);
	const [videoOpen, setVideoOpen] = useState(true);
	const [resolution, setResolution] = useState(docResolution ?? "");
	const [bitrate, setBitrate] = useState<ExportBitrate["id"]>("recommended");
	const [customMbps, setCustomMbps] = useState(CUSTOM_KBPS.default / 1000);
	const [codec, setCodec] = useState("h264");
	const [container, setContainer] = useState<ExportContainer>("mp4");
	const [fps, setFps] = useState(docRate ?? "");
	const [audio, setAudio] = useState(false);
	const [audioOpen, setAudioOpen] = useState(false);
	const [audioFile, setAudioFile] = useState<ExportAudioFile["id"]>("m4a");
	const [codecs, setCodecs] = useState<ExportCodecAvailability[] | null>(null);
	const [error, setError] = useState<string | null>(null);
	// 커버: a frame of the video (default: the playhead) or an image asset
	const [coverEdit, setCoverEdit] = useState(false);
	const [coverKind, setCoverKind] = useState<"frame" | "image">("frame");
	const [coverUs, setCoverUs] = useState(playheadUs);
	const [coverPicture, setCoverPicture] = useState(segmentId ? null : cover);
	const [coverAsset, setCoverAsset] = useState<string | null>(null);
	const coverAsk = useRef(0);
	useEffect(() => {
		if (!segmentId || !available || coverKind !== "frame") return;
		let live = true;
		const ask = ++coverAsk.current;
		void coverAt(coverUs, doc)
			.then((picture) => {
				if (live && coverAsk.current === ask) {
					setCoverPicture(picture);
					setError(null);
				}
			})
			.catch((reason) => {
				if (live && coverAsk.current === ask)
					setError(`커버 프레임을 읽지 못했습니다: ${errorMessage(reason)}`);
			});
		return () => {
			live = false;
		};
	}, [segmentId, available, coverKind, coverUs, doc, coverAt]);
	const images = doc.assets.filter((a) => a.kind === "image");
	// A folder grant is sent only after picking a destination in the desktop window.
	const [picked, setPicked] = useState<PickedExportFolder | null>(null);
	const folderPicker = canPickExportFolder();
	const nameRef = useRef<HTMLInputElement>(null);
	useEffect(() => {
		let live = true;
		daemon
			.exportOptions()
			.then((c) => {
				if (live) {
					setCodecs(c);
					setError(null);
				}
			})
			.catch((reason) => {
				if (live) {
					setCodecs([]);
					setError(`코덱 목록을 읽지 못했습니다: ${errorMessage(reason)}`);
				}
			});
		nameRef.current?.select();
		return () => {
			live = false;
		};
	}, []);
	// a modal <dialog> (#1701): the editor under it is inert and Tab stays inside; closing gives the focus back to what
	// opened it. Escape is the dialog's cancel (an open list takes it first, Choice); a close the browser forces
	// anyway (repeated close requests) is a 취소 too.
	const dialog = useRef<HTMLDialogElement>(null);
	const paneVisible = useWorkspacePaneVisible();
	const cancelRef = useRef(onCancel);
	cancelRef.current = onCancel;
	useLayoutEffect(() => {
		const d = dialog.current;
		if (!d || !paneVisible) return;
		const opener =
			document.activeElement instanceof HTMLElement
				? document.activeElement
				: null;
		const onNativeClose = () => {
			if (!d.open) cancelRef.current();
		};
		d.addEventListener("close", onNativeClose);
		if (!d.open) d.showModal();
		return () => {
			// the listener goes first, so the close below is not taken for one the browser made
			d.removeEventListener("close", onNativeClose);
			if (d.open) d.close();
			if (opener?.isConnected) opener.focus({ preventScroll: true });
		};
	}, [paneVisible]);

	const spec = codecById(codec) ?? EXPORT_CODECS[0];
	const fixedRate = spec?.rate === "fixed";
	const availability = (id: string) => codecs?.find((c) => c.id === id);
	const customKbps = Math.round(customMbps * 1000);
	const customOk =
		Number.isFinite(customKbps) &&
		customKbps >= CUSTOM_KBPS.min &&
		customKbps <= CUSTOM_KBPS.max;
	const trimmed = name.trim();
	const nameOk =
		trimmed.length > 0 &&
		trimmed.length <= MAX_NAME &&
		!/[/\\:]|^\./.test(trimmed);
	const codecOk = !video || availability(codec)?.available === true;
	// 사진 always has a picture: picking it takes the first image, and a project without one cannot pick it.
	const coverImage =
		coverKind === "image" ? images.find((a) => a.id === coverAsset) : undefined;
	const settings: ExportSettings = {
		name: trimmed,
		resolution: resolution || null,
		codec,
		bitrate: fixedRate ? "recommended" : bitrate,
		bitrate_kbps: !fixedRate && bitrate === "custom" ? customKbps : null,
		crf: null,
		container,
		fps: fps || null,
		video,
		audio: audio ? audioFile : null,
		cover: !video
			? null
			: coverImage
				? { kind: "image", asset_id: coverImage.id }
				: { kind: "frame", time_us: coverUs },
		folder: picked?.folder ?? null,
	};
	const canExport =
		available &&
		nameOk &&
		codecOk &&
		(video || audio) &&
		(fixedRate || bitrate !== "custom" || customOk);
	const duration = documentDuration(doc);
	const bytes = estimateExportBytes(
		settings,
		doc.canvas,
		doc.canvas.fps,
		duration,
	);
	const size = exportSize(doc.canvas, settings.resolution);

	const pickCodec = (id: string) => {
		setCodec(id);
		const c = codecById(id);
		if (c && !c.containers.includes(container))
			setContainer(c.containers[0] as ExportContainer);
	};

	const showFrame = (us: number) => {
		setCoverUs(us);
		if (segmentId) return; // The selected snapshot effect owns its render.
		const ask = ++coverAsk.current;
		void coverAt(us, doc)
			.then((picture) => {
				// a later pick wins
				if (ask === coverAsk.current) {
					setCoverPicture(picture);
					setError(null);
				}
			})
			.catch((reason) => {
				if (ask === coverAsk.current)
					setError(`커버 프레임을 읽지 못했습니다: ${errorMessage(reason)}`);
			});
	};

	const submit = () => {
		if (!canExport) return;
		const params: { [key: string]: Json } = { name: trimmed };
		// the port takes a folder only as the grant the desktop app's picker got for it (folder-grants.ts)
		if (picked) params.folder_grant = picked.grant;
		if (video) {
			if (settings.cover?.kind === "image")
				params.cover_asset = settings.cover.asset_id;
			else params.cover_us = coverUs;
			if (settings.resolution) params.resolution = settings.resolution;
			params.codec = codec;
			if (!fixedRate) {
				params.bitrate = bitrate;
				if (bitrate === "custom") params.bitrate_kbps = customKbps;
			}
			params.container = container;
			if (settings.fps) params.fps = settings.fps;
		} else params.video = false;
		if (audio) params.audio = audioFile;
		onExport(params);
	};

	const resolutionItems: ChoiceItem[] = [
		...(docResolution
			? []
			: [
					{
						id: "",
						label: `문서 크기 ${doc.canvas.width}x${doc.canvas.height}`,
					},
				]),
		...EXPORT_RESOLUTIONS.map((r) => ({ id: r.id, label: r.label })),
	];
	const fpsItems: ChoiceItem[] = [
		...(docRate
			? []
			: [
					{
						id: "",
						label: `문서 프레임 속도 ${(doc.canvas.fps.num / doc.canvas.fps.den).toFixed(2)}fps`,
					},
				]),
		...FRAME_RATES.map((f) => ({ id: f.id, label: f.label })),
	];
	const folder = picked?.folder ?? outputDir ?? "기본 결과물 폴더";
	const fps1 = doc.canvas.fps.den / doc.canvas.fps.num;
	const coverShown = coverImage ? imageUrl(coverImage.id) : coverPicture;

	return (
		<dialog
			ref={dialog}
			className="export-dialog-backdrop"
			aria-modal="true"
			aria-labelledby="export-dialog-title"
			data-testid="export-dialog-backdrop"
			onCancel={(e) => {
				e.preventDefault();
				onCancel();
			}}
		>
			<div className="export-dialog" data-testid="export-dialog">
				<div className="export-dialog-head">
					<h2 id="export-dialog-title">내보내기</h2>
					{only ? (
						<p className="export-only" data-testid="export-only">
							고른 조각만: {only}
						</p>
					) : null}
				</div>
				<div className="export-dialog-body">
					<div className="export-cover-column">
						<figure
							className="export-cover"
							data-testid="export-cover"
							data-cover-kind={coverKind}
							data-cover-us={coverKind === "frame" ? coverUs : undefined}
							data-cover-asset={
								coverKind === "image" ? (coverImage?.id ?? "") : undefined
							}
						>
							{coverShown ? (
								<img
									src={coverShown}
									alt="커버"
									style={{
										aspectRatio: `${doc.canvas.width} / ${doc.canvas.height}`,
										objectFit: "cover",
									}}
								/>
							) : (
								<div
									className="export-cover-empty"
									style={{
										aspectRatio: `${doc.canvas.width} / ${doc.canvas.height}`,
									}}
								/>
							)}
						</figure>
						<Button
							className="export-cover-edit"
							data-testid="export-cover-edit"
							aria-expanded={coverEdit}
							disabled={!video}
							onClick={() => setCoverEdit((o) => !o)}
						>
							커버 편집
						</Button>
						{coverEdit && video ? (
							<div
								className="export-cover-panel"
								data-testid="export-cover-panel"
							>
								<div className="export-cover-kinds">
									<Button
										aria-pressed={coverKind === "frame"}
										data-testid="export-cover-kind-frame"
										onClick={() => setCoverKind("frame")}
									>
										영상 프레임
									</Button>
									<Button
										aria-pressed={coverKind === "image"}
										data-testid="export-cover-kind-image"
										disabled={images.length === 0}
										title={
											images.length === 0
												? "미디어에 사진이 없습니다"
												: undefined
										}
										onClick={() => {
											setCoverKind("image");
											setCoverAsset((now) =>
												images.some((a) => a.id === now)
													? now
													: (images[0]?.id ?? null),
											);
										}}
									>
										사진
									</Button>
								</div>
								{coverKind === "frame" ? (
									<label className="export-cover-time">
										<input
											className="insp-range"
											style={rangeFill(coverUs, 0, Math.max(0, duration - 1))}
											type="range"
											data-testid="export-cover-time"
											aria-label="커버 프레임 시각"
											min={0}
											max={Math.max(0, duration - 1)}
											step={Math.max(1, Math.round(fps1 * 1e6))}
											value={Math.min(coverUs, Math.max(0, duration - 1))}
											onChange={(e) => showFrame(Number(e.currentTarget.value))}
										/>
										<span className="mono">
											{timecodeOf(coverUs, doc.canvas.fps)}
										</span>
									</label>
								) : (
									<div className="export-cover-images">
										{images.map((a) => (
											<button
												type="button"
												key={a.id}
												data-testid={`export-cover-image-${a.id}`}
												aria-pressed={coverAsset === a.id}
												title={a.name ?? a.id}
												onClick={() => setCoverAsset(a.id)}
											>
												<img src={imageUrl(a.id)} alt={a.name ?? a.id} />
											</button>
										))}
									</div>
								)}
							</div>
						) : null}
					</div>
					<div className="export-fields">
						<div className="export-row">
							<label htmlFor="export-name-field">이름</label>
							<input
								id="export-name-field"
								ref={nameRef}
								className="export-input"
								data-testid="export-name"
								value={name}
								maxLength={MAX_NAME}
								aria-invalid={!nameOk}
								onChange={(e) => setName(e.currentTarget.value)}
								onKeyDown={(e) => {
									if (e.key === "Enter") submit();
								}}
							/>
						</div>
						<div className="export-row">
							<span className="export-label">저장 위치</span>
							<span className="export-folder-line">
								<span
									className="export-folder mono"
									data-testid="export-folder"
									title={folder}
								>
									{folder}
								</span>
								{folderPicker ? (
									<Button
										className="export-folder-pick"
										data-testid="export-folder-pick"
										aria-label="저장 위치 고르기"
										onClick={() =>
											void pickExportFolder()
												.then((p) => {
													if (p) {
														setPicked(p);
														setError(null);
													}
												})
												.catch((reason) =>
													setError(
														`저장 위치를 고르지 못했습니다: ${errorMessage(reason)}`,
													),
												)
										}
									>
										변경
									</Button>
								) : null}
							</span>
						</div>
						{folderPicker ? null : (
							<p
								className="export-folder-note"
								data-testid="export-folder-note"
							>
								브라우저 탭에서는 폴더를 고를 수 없어 기본 결과물 폴더에
								저장합니다.
							</p>
						)}
						<section className="export-section" aria-label="동영상">
							<SectionHead
								id="video"
								label="동영상"
								checked={video}
								open={videoOpen}
								onCheck={setVideo}
								onToggle={() => setVideoOpen((o) => !o)}
							/>
							{videoOpen ? (
								<div className={`export-section-body${video ? "" : " is-off"}`}>
									<div className="export-row">
										<span className="export-label">해상도</span>
										<Choice
											id="resolution"
											label="해상도"
											value={resolution}
											items={resolutionItems}
											disabled={!video}
											onPick={setResolution}
										/>
									</div>
									<div className="export-row">
										<span className="export-label">비트 전송률</span>
										<Choice
											id="bitrate"
											label="비트 전송률"
											value={fixedRate ? "fixed" : bitrate}
											items={
												fixedRate
													? [{ id: "fixed", label: "코덱이 정함" }]
													: EXPORT_BITRATES.map((b) => ({
															id: b.id,
															label: b.label,
														}))
											}
											disabled={!video || fixedRate}
											onPick={(id) => setBitrate(id as ExportBitrate["id"])}
										/>
									</div>
									{!fixedRate && bitrate === "custom" ? (
										<div className="export-row">
											<label htmlFor="export-kbps-field">
												사용자 지정 (Mbps)
											</label>
											<input
												id="export-kbps-field"
												className="export-input export-number"
												data-testid="export-bitrate-mbps"
												type="number"
												min={CUSTOM_KBPS.min / 1000}
												max={CUSTOM_KBPS.max / 1000}
												step={0.5}
												value={customMbps}
												aria-invalid={!customOk}
												disabled={!video}
												onChange={(e) =>
													setCustomMbps(Number(e.currentTarget.value))
												}
											/>
										</div>
									) : null}
									<div className="export-row">
										<span className="export-label">코덱</span>
										<Choice
											id="codec"
											label="코덱"
											value={codec}
											items={EXPORT_CODECS.map((c) => {
												const a = availability(c.id);
												return {
													id: c.id,
													label: c.label,
													note: c.note,
													waiting: codecs === null,
													disabled:
														codecs === null
															? "확인하는 중"
															: a?.available
																? null
																: (a?.reason ?? "이 기기에서 만들 수 없습니다"),
												};
											})}
											disabled={!video}
											onPick={pickCodec}
										/>
									</div>
									<div className="export-row">
										<span className="export-label">파일 형식</span>
										<Choice
											id="container"
											label="파일 형식"
											value={container}
											items={EXPORT_CONTAINERS.map((c) => ({
												id: c,
												label: c,
												disabled: spec?.containers.includes(c)
													? null
													: `${spec?.label}은 ${spec?.containers.join(", ")}에만 들어갑니다`,
											}))}
											disabled={!video}
											onPick={(id) => setContainer(id as ExportContainer)}
										/>
									</div>
									<div className="export-row">
										<span className="export-label">프레임 속도</span>
										<Choice
											id="fps"
											label="프레임 속도"
											value={fps}
											items={fpsItems}
											disabled={!video}
											onPick={setFps}
										/>
									</div>
									<div className="export-row is-fixed">
										<span className="export-label">컬러 공간</span>
										<span data-testid="export-color-space">
											{EXPORT_COLOR_SPACE}
										</span>
									</div>
								</div>
							) : null}
						</section>
						<section className="export-section" aria-label="오디오">
							<SectionHead
								id="audio"
								label="오디오"
								checked={audio}
								open={audioOpen}
								onCheck={setAudio}
								onToggle={() => setAudioOpen((o) => !o)}
							/>
							{audioOpen && audio ? (
								<div className="export-section-body">
									<div className="export-row">
										<span className="export-label">파일 형식</span>
										<Choice
											id="audio-file"
											label="오디오 파일 형식"
											value={audioFile}
											items={EXPORT_AUDIO_FILES.map((a) => ({
												id: a.id,
												label: a.label,
												note: a.note,
											}))}
											onPick={(id) => setAudioFile(id as ExportAudioFile["id"])}
										/>
									</div>
								</div>
							) : null}
						</section>
					</div>
				</div>
				<div className="export-dialog-foot">
					{error ? (
						<p
							className="reference-error"
							role="alert"
							data-testid="export-error"
						>
							{error}
						</p>
					) : null}
					<span className="export-estimate" data-testid="export-estimate">
						<FilmIcon />
						길이: {lengthText(duration)} | 크기: {sizeText(bytes)}
						{video ? (
							<span className="export-estimate-size">
								{" "}
								({size.width}x{size.height})
							</span>
						) : null}
					</span>
					<div className="export-dialog-actions">
						<Button data-testid="export-cancel" onClick={onCancel}>
							취소
						</Button>
						<Button
							variant="primary"
							data-testid="export-start"
							disabled={!canExport}
							onClick={submit}
						>
							내보내기
						</Button>
					</div>
				</div>
			</div>
		</dialog>
	);
}
