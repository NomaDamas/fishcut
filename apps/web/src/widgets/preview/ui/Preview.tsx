// The preview: the document drawn by the page's compositor at the playhead (at the 훑기 time while the pointer rests
// on the timeline). The canvas keeps the document's
// pixel size (1080x1920 for a short) and CSS scales it to fit; what it holds is the frame export would write.
// Test hooks on the canvas: data-frame (last drawn frame), data-time-us, data-plan-hash, data-drawn (count),
// data-boxes-plan (the plan hash of the drawn frame the pointer surface's boxes now come from; "" while the document
// has changed since that frame, so the boxes show an older document), and for the sound data-audio-scheduled (samples), data-audio-peak, data-audio-decoded (assets).
// Sound: the planner's audio plan mixed by core's AudioMixer and played through WebAudio (AudioPreview); it
// starts and stops with playback and restarts at the playhead on a seek or a new document. While it plays, the peak
// of the sound playing now goes to the playback's 음량 막대 levels once a frame.
// Over the canvas lies the pointer surface (CanvasOverlay): pick, move, scale and rotate what the frame shows,
// with the boxes read from each drawn plan.
// 보기 (#2499, PreviewViewButton in the head): on the Mac editor a 플랫폼 화면 and the document's 미리보기 격자 are drawn
// between the canvas and the pointer surface (PreviewOverlays), in full screen too, as pictures only. The 안내선 (#2595)
// are grabbed in the pointer surface (GuideLayer) and come out of the 눈금자 (Rulers). Neither a phone's page nor a card
// preview has any of them, and no export draws them.
// 카드 미리보기 (glossary): while a text card's preview is set (entities/text-style cardPreview) the canvas draws that
// dry-run document looping over the card's span instead, the head names it with a 닫기 button, the pointer surface and
// the sound stay off, and the real document comes back on 닫기, Esc or once the document changes (data-card-preview).
// 전체 화면 미리보기 (#1639, features/playback PreviewFullscreen): the preview area (`preview-area`) is the element the
// browser puts on the whole screen, so the same canvas, compositor and sound go on, with nothing created or removed
// around the canvas. In it the pointer surface is gone and FullscreenBar (play, time bar, time, exit) takes its place;
// the page's CSS shows the area black with the picture fit inside (Preview.module.css). data-fullscreen on the area.
// A phone's page gives `phoneView`: full screen is then the 플랫폼 화면 (PlatformView, #2283) in place of FullscreenBar.
import type { VideoDocument } from "@fishcut/core/document";
import { frameAtUs, frameStartUs, type TextTable } from "@fishcut/core/planner";
import { hasSafeZone } from "@fishcut/core/templates/safe-zones";
import {
	type CSSProperties,
	type ReactNode,
	useEffect,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { cardPreview } from "@/entities/text-style";
import type { DocumentEditor } from "@/features/edit";
import { guideView } from "@/features/guides";
import {
	isFullscreenShortcut,
	keepsWorkingInFullscreen,
	type Playback,
	type PreviewFullscreen,
	shownTime,
} from "@/features/playback";
import type { Selection } from "@/features/select-segment";
import { daemon, type FontInfo } from "@/shared/api";
import {
	errorMessage,
	onThisMac,
	useStore,
	useStoreValue,
	useWorkspacePaneVisible,
} from "@/shared/lib";
import {
	AudioPreview,
	FrameRenderer,
	loadFonts,
} from "@/shared/lib/compositor";
import { checkPreviewAbort } from "@/shared/lib/compositor/preview-wait.ts";
import { LoaderIcon } from "@/shared/ui";
import {
	type SegmentBox,
	sameBoxes,
	segmentBoxes,
} from "../lib/canvas-geometry.ts";
import { measureText } from "../lib/measure-text.ts";
import { useGuideDrag } from "../lib/use-guide-drag.ts";
import { openViewportPreview } from "../lib/viewport-preview.ts";
import { previewView } from "../model/preview-view.ts";
import { CanvasOverlay } from "./CanvasOverlay.tsx";
import { FullscreenBar } from "./FullscreenBar.tsx";
import { type PhoneView, PlatformView } from "./PlatformView.tsx";
import styles from "./Preview.module.css";
import { PreviewOverlays } from "./PreviewOverlays.tsx";
import { PreviewViewButton } from "./PreviewViewButton.tsx";
import { Rulers } from "./Rulers.tsx";

export interface PreviewProps {
	projectId: string;
	documentRevision?: string;
	doc: VideoDocument;
	table: TextTable;
	fonts: FontInfo[];
	playback: Playback;
	selection: Selection;
	editor: DocumentEditor;
	/** 전체 화면 미리보기: the preview area is what goes full screen (the playbar's button and the page's key ask it). */
	fullscreen: PreviewFullscreen;
	/** A paired phone: its port serves project-scoped files only, and it has no handles on the canvas. */
	pairedPhone?: boolean;
	/** No handles on the canvas on the daemon's own port either: a phone on the Tailscale address (#2249). */
	viewOnly?: boolean;
	/** A phone's page: full screen shows the video as TikTok, Reels or Shorts does (#2283). */
	phoneView?: PhoneView;
	/** Where each segment landed on the frame just drawn (the inspector's 맞춤 buttons read it). */
	onBoxes?(boxes: readonly SegmentBox[]): void;
	/** Opens the project settings; the head's size line is its button (the toolbar no longer has a size chip, #2092). */
	onOpenSettings?(): void;
	/** Opens the 격자 and 안내선 fields of the 속성 panel, on one line when it is named (#2595). */
	onOpenGuides?(id?: string): void;
	/** 같이 보기 (#2543, #2991): what shares the room with the picture. */
	beside?: PreviewBeside | undefined;
}

export interface PreviewBeside {
	/** What stands left of the picture. */
	references: ReactNode;
	/** The line over the picture. */
	head: ReactNode;
	/** The custom properties the stylesheets of both read (pages/editor/lib/panes.ts `besideLayout`). */
	vars: Record<string, string>;
}

function previewFontFingerprint(fonts: readonly FontInfo[]): string {
	return JSON.stringify(
		fonts
			.map(({ family, weight, url }) => [family, weight, url])
			.sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
	);
}

export function Preview({
	projectId,
	documentRevision,
	doc,
	table,
	fonts,
	playback,
	selection,
	editor,
	fullscreen,
	pairedPhone = false,
	viewOnly = false,
	phoneView,
	onBoxes,
	onOpenSettings,
	onOpenGuides,
	beside,
}: PreviewProps) {
	const paneVisible = useWorkspacePaneVisible();
	const canvasRef = useRef<HTMLCanvasElement>(null);
	const areaRef = useRef<HTMLDivElement>(null);
	const isFullscreen = useStore(fullscreen.active);
	const prepareDocument = useRef<() => Promise<void>>(() => Promise.resolve());
	const rendererRef = useRef<FrameRenderer | null>(null);
	const audioRef = useRef<AudioPreview | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [soundProblem, setSoundProblem] = useState<string | null>(null);
	const [missingFilter, setMissingFilter] = useState(false);
	const [boxes, setBoxes] = useState<SegmentBox[]>([]);
	const card = useStore(cardPreview);
	const cardRef = useRef(card);
	cardRef.current = card;
	const onBoxesRef = useRef(onBoxes);
	onBoxesRef.current = onBoxes;
	useEffect(() => onBoxesRef.current?.(boxes), [boxes]);
	// data-boxes-plan bookkeeping: the boxes last handed to React, whether that render is still to commit, and the
	// value the attribute takes once it does
	const docRef = useRef(doc);
	docRef.current = doc;
	// read where the document is handed over: a revision alone is no reason to build the renderer or the sound anew
	const revisionRef = useRef(documentRevision);
	revisionRef.current = documentRevision;
	const wantedBoxes = useRef<SegmentBox[]>([]);
	const boxesRendering = useRef(false);
	const boxesPlan = useRef("");
	// biome-ignore lint/correctness/useExhaustiveDependencies: runs once the boxes render commits; it reads refs only
	useLayoutEffect(() => {
		boxesRendering.current = false;
		const canvas = canvasRef.current;
		if (canvas) canvas.dataset.boxesPlan = boxesPlan.current;
	}, [boxes]);
	// a new document makes the shown boxes an older one's until a frame of it is drawn (declared after the effect
	// above, so a commit that brings both ends with "")
	// biome-ignore lint/correctness/useExhaustiveDependencies: the new document is the signal; the body needs no value of it
	useLayoutEffect(() => {
		const canvas = canvasRef.current;
		if (canvas) canvas.dataset.boxesPlan = "";
	}, [doc]);

	useLayoutEffect(() => {
		const canvas = canvasRef.current;
		if (!canvas) return;
		let drawn = 0;
		const renderer = new FrameRenderer({
			canvas,
			mediaUrl: (id) => daemon.mediaUrl(projectId, id),
			// A phone should not wait for a 4 MiB range when its first frame needs only a small sample.
			...(pairedPhone || viewOnly ? { rangeChunkBytes: 1_024 * 1_024 } : {}),
			// The render-cache endpoint is local-only. The remote address, paired and view-only pages keep the
			// Chromium path and must not send a write-like request to the remote allowlist.
			...(!pairedPhone && !viewOnly && onThisMac(location)
				? {
						renderCache: (request: Parameters<typeof daemon.renderCache>[0]) =>
							daemon.renderCache(request),
						renderSolid: (plan) => daemon.renderSolid(plan),
					}
				: {}),
			lutUrl: (path) =>
				pairedPhone || path.startsWith("luts/")
					? daemon.projectLutUrl(projectId, path)
					: daemon.lutUrl(path),
			// a filter that cannot be read is drawn without; the paths stay on the canvas for the dev tools and tests
			onLutMissing: (path) => {
				if (pairedPhone) setMissingFilter(true);
				const have = canvas.dataset.missingLuts?.split("\n") ?? [];
				if (!have.includes(path))
					canvas.dataset.missingLuts = [...have, path].join("\n");
			},
			onDrawn: (f) => {
				drawn++;
				canvas.dataset.frame = String(f.frame);
				canvas.dataset.timeUs = String(f.time_us);
				canvas.dataset.planHash = f.plan_hash;
				canvas.dataset.drawn = String(drawn);
				// the draw time stays for measuring (dev tools, tests), not as screen text
				canvas.dataset.drawMs = f.ms.toFixed(1);
				const next = segmentBoxes(f.plan, measureText);
				boxesPlan.current = f.document === docRef.current ? f.plan_hash : "";
				if (!sameBoxes(wantedBoxes.current, next)) {
					wantedBoxes.current = next;
					boxesRendering.current = true;
					setBoxes(next);
				} else if (!boxesRendering.current)
					// the boxes on screen already are this frame's
					canvas.dataset.boxesPlan = boxesPlan.current;
				setError(null);
			},
			onError: (e) => setError(errorMessage(e)),
		});
		rendererRef.current = renderer;
		const audio = new AudioPreview(
			(id) => daemon.mediaUrl(projectId, id),
			(s) => {
				canvas.dataset.audioScheduled = String(s.scheduled);
				canvas.dataset.audioPeak = s.peak.toFixed(4);
				canvas.dataset.audioDecoded = String(s.decoded);
			},
			setSoundProblem,
		);
		audioRef.current = audio;
		let last = playback.state;
		audio.setQuiet(last.quiet);
		const show = () => {
			const r = rendererRef.current;
			const now = playback.state;
			if (now.quiet !== last.quiet) audio.setQuiet(now.quiet);
			if (r?.planner && !cardRef.current) r.request(r.frameAt(shownTime(now)));
			// sound follows play/pause and jumps (a seek while playing restarts the mix at the playhead)
			const jumped =
				now.time_us < last.time_us || now.time_us - last.time_us > 250_000;
			if (now.playing && (!last.playing || jumped)) {
				void audio.play(now.time_us, () => playback.state.time_us);
				if (!meter) meter = requestAnimationFrame(readLevels);
			} else if (!now.playing && last.playing) {
				audio.stop();
				playback.levels.set({ l: 0, r: 0 });
			}
			last = now;
		};
		// the 음량 막대 reads the sound playing now, once a frame while playing
		let meter = 0;
		const readLevels = () => {
			meter = 0;
			if (!playback.state.playing) return;
			const v = audio.level();
			const was = playback.levels.get();
			if (v.l !== was.l || v.r !== was.r) playback.levels.set(v);
			meter = requestAnimationFrame(readLevels);
		};
		const unsubscribe = playback.store.subscribe(show);
		// A play click also ends a card preview. React's layout effect below installs the
		// current document before its first frame may release the playhead.
		const prepareFrame = async (timeUs: number, signal: AbortSignal) => {
			await prepareDocument.current();
			checkPreviewAbort(signal);
			await Promise.all([
				renderer.requestReady(renderer.frameAt(timeUs), signal),
				audio.readyAt(timeUs, signal),
			]);
		};
		const detach = playback.setPreparation(async (timeUs, signal) => {
			setError(null);
			if (cardPreview.get()) cardPreview.set(null);
			try {
				await Promise.all([audio.unlock(signal), prepareFrame(timeUs, signal)]);
			} catch (e) {
				if (!signal.aborted)
					setError(
						`재생을 준비하지 못했습니다. 다시 재생해 주세요. ${errorMessage(e)}`,
					);
				throw e;
			}
		});
		return () => {
			detach();
			unsubscribe();
			cancelAnimationFrame(meter);
			renderer.dispose();
			audio.dispose();
			rendererRef.current = null;
			audioRef.current = null;
		};
	}, [projectId, playback, pairedPhone, viewOnly]);

	// the area is what the browser puts on the screen; leaving the editor takes it back
	useEffect(() => {
		const area = areaRef.current;
		return area
			? fullscreen.attach(area, () => openViewportPreview(area))
			: undefined;
	}, [fullscreen]);

	// The viewport dialog owns its keys, including on a paired phone without an editor shortcut handler.
	useEffect(() => {
		const area = areaRef.current;
		if (!isFullscreen || !area?.hasAttribute("data-fullscreen-viewport"))
			return;
		const onKey = (event: KeyboardEvent) => {
			if (event.isComposing || event.defaultPrevented) return;
			if (isFullscreenShortcut(event)) {
				event.preventDefault();
				void fullscreen.exit();
				return;
			}
			// Buttons and the range use their own native Space and arrow behaviour.
			if (event.target !== area || !keepsWorkingInFullscreen(event)) return;
			event.preventDefault();
			if (event.code === "Space") playback.toggle();
			else {
				const by = event.key === "ArrowLeft" ? -1 : 1;
				const now = playback.state.time_us;
				playback.seek(
					event.shiftKey
						? now + by * 1_000_000
						: frameStartUs(
								Math.max(0, frameAtUs(now, doc.canvas.fps) + by),
								doc.canvas.fps,
							),
				);
			}
		};
		area.addEventListener("keydown", onKey);
		return () => area.removeEventListener("keydown", onKey);
	}, [isFullscreen, fullscreen, playback, doc.canvas.fps]);

	// A card preview made from an older document is stale.
	useEffect(() => {
		const shown = cardPreview.get();
		if (shown && shown.base !== doc) cardPreview.set(null);
	}, [doc]);

	// Esc ends a card preview (before the page's Esc clears the selection).
	useEffect(() => {
		if (!card || !paneVisible) return;
		const onKey = (e: KeyboardEvent) => {
			if (
				e.key !== "Escape" ||
				(e.target instanceof Element && e.target.closest('[aria-modal="true"]'))
			)
				return;
			e.stopPropagation();
			cardPreview.set(null);
		};
		window.addEventListener("keydown", onKey, true);
		return () => window.removeEventListener("keydown", onKey, true);
	}, [card, paneVisible]);

	// A card preview: its document, looping over its span until it ends.
	useEffect(() => {
		if (!card || !paneVisible) return;
		let live = true;
		let raf = 0;
		loadFonts(card.fonts).then(
			() => {
				const r = rendererRef.current;
				if (!live || !r) return;
				audioRef.current?.stop();
				r.setDocument(card.doc, card.table);
				const start = performance.now();
				const span = Math.max(1, card.to_us - card.from_us);
				const tick = () => {
					const t =
						card.from_us +
						Math.floor(((performance.now() - start) * 1000) % span);
					r.request(r.frameAt(t));
					raf = requestAnimationFrame(tick);
				};
				tick();
			},
			(e) => live && setError(`글꼴: ${errorMessage(e)}`),
		);
		return () => {
			live = false;
			cancelAnimationFrame(raf);
		};
	}, [card, paneVisible]);

	// Fonts, frame planner and sound all belong to the same document revision.
	useLayoutEffect(() => {
		if (card) {
			playback.pause();
			return;
		}
		const revision = new AbortController();
		setMissingFilter(false);
		// A refetch during cold preparation must prepare the new revision at the same position.
		const restart = playback.state.preparing;
		if (restart) playback.pause();
		let ready: Promise<void> | undefined;
		const prepare = () => {
			if (ready) return ready;
			const r = rendererRef.current;
			if (!r || revision.signal.aborted) return Promise.resolve();
			const fontsReady = loadFonts(fonts, revision.signal);
			const prepareMedia = async () => {
				r.setDocument(doc, table, fontsReady, {
					revision: revisionRef.current,
					fonts: previewFontFingerprint(fonts),
				});
				r.request(r.frameAt(shownTime(playback.state)));
				const audio = audioRef.current;
				if (audio && r.planner) {
					audio.setDocument(
						doc,
						r.planner,
						playback.state.time_us,
						pairedPhone || viewOnly ? "none" : "all",
					);
					if (playback.state.playing)
						void audio.play(
							playback.state.time_us,
							() => playback.state.time_us,
						);
				}
			};
			ready = Promise.all([fontsReady, prepareMedia()]).then(
				() => {},
				(e) => {
					ready = undefined;
					throw e;
				},
			);
			return ready;
		};
		prepareDocument.current = prepare;
		void prepare().catch((e) => {
			if (!revision.signal.aborted) setError(errorMessage(e));
		});
		if (restart) playback.play();
		return () => {
			revision.abort();
		};
	}, [doc, table, fonts, playback, card, pairedPhone, viewOnly]);

	const { width, height } = doc.canvas;
	// 29.97, not 29.97002997002997: the head has 보기 beside this line, also in a narrow column
	const rate =
		Math.round((doc.canvas.fps.num / doc.canvas.fps.den) * 100) / 100;
	const sizeLabel = `${width} × ${height} / ${rate}fps`;
	// the 보기 menu is the Mac editor's: a phone's page has its own 플랫폼 화면, a card preview shows the card alone
	const view = useStore(previewView);
	const viewable = !phoneView && !pairedPhone && !viewOnly && !card;
	const app = viewable ? view.app : null;
	const lineView = useStore(guideView);
	const guides = useGuideDrag(doc, editor, playback, canvasRef, boxes);
	const handles = !(card || isFullscreen || pairedPhone || viewOnly);
	const ruler = viewable && handles && lineView.ruler;
	return (
		// focusable by code only: F6 lands here (#1739, pages/editor/lib/regions.ts)
		<section className="preview" aria-label="미리보기" tabIndex={-1}>
			<div className="preview-head">
				{card ? (
					<span className="preview-card" data-testid="card-preview-head">
						<b>미리보기 - {card.label}</b>
						<button
							type="button"
							className="preview-card-close"
							data-testid="card-preview-close"
							onClick={() => cardPreview.set(null)}
						>
							닫기
						</button>
					</span>
				) : (
					<b className="preview-title">미리보기</b>
				)}
				{!isFullscreen && <PreparingStatus playback={playback} />}
				{missingFilter && (
					<span className="warn" role="status">
						일부 색상 필터를 불러오지 못했습니다.
					</span>
				)}
				{soundProblem ? (
					<span
						className="warn"
						role="status"
						data-testid="preview-sound-problem"
					>
						{soundProblem}
					</span>
				) : null}
				{error ? (
					<span className="warn" role="status">
						{error}
					</span>
				) : null}
				{card ? null : onOpenSettings ? (
					<button
						type="button"
						className="preview-size"
						title="프로젝트 설정 (화면 비율, 해상도, 프레임 속도)"
						data-testid="canvas-size"
						onClick={onOpenSettings}
					>
						{sizeLabel}
					</button>
				) : (
					<span className="preview-size">{sizeLabel}</span>
				)}
				{viewable ? (
					<PreviewViewButton
						doc={doc}
						editor={editor}
						onOpenGuides={onOpenGuides}
					/>
				) : null}
			</div>
			{/* the same elements with and without `beside`: the canvas, its renderer and the full-screen area stay */}
			<div
				className={styles.pair}
				data-beside={beside ? "" : undefined}
				style={beside?.vars as CSSProperties | undefined}
			>
				{beside?.references ?? null}
				<div className={styles.mine}>
					{beside?.head ?? null}
					<div
						ref={areaRef}
						className={`preview-area ${styles.area}`}
						// focusable by code only: going full screen puts the focus here, so Space and the arrows reach the editor's keys
						tabIndex={-1}
						data-testid="preview-area"
						data-fullscreen={isFullscreen ? "1" : "0"}
						data-phone-view={
							phoneView ? (phoneView.aiOpen ? "ai" : "1") : undefined
						}
						// the popups of the AI 작업실 over the picture are drawn in here: outside, the full screen would cover them
						data-popup-layer={phoneView && isFullscreen ? "" : undefined}
						data-app-screen={app ?? undefined}
						data-ruler={ruler ? "" : undefined}
					>
						{app ? <div className={styles.backdrop} /> : null}
						<canvas
							ref={canvasRef}
							className="preview-canvas"
							data-testid="preview-canvas"
							data-card-preview={card?.key}
							width={width}
							height={height}
							// --ratio: the fit inside the area reads it (.preview-canvas in app/styles/preview.css)
							style={
								{
									aspectRatio: `${width} / ${height}`,
									"--ratio": width / height,
								} as CSSProperties
							}
						/>
						{viewable ? (
							<PreviewOverlays
								app={app}
								zone={view.zone && hasSafeZone(width, height)}
								lines={guides.lines}
								grid={lineView.grid}
								guides={isFullscreen && lineView.guides}
								canvasRef={canvasRef}
							/>
						) : null}
						{!handles ? null : (
							<CanvasOverlay
								doc={doc}
								boxes={boxes}
								canvasRef={canvasRef}
								playback={playback}
								selection={selection}
								editor={editor}
								guides={guides}
								onEditGuide={(id) => onOpenGuides?.(id)}
							/>
						)}
						{ruler ? (
							<Rulers
								canvas={doc.canvas}
								canvasRef={canvasRef}
								locked={lineView.locked}
								onPull={(axis, e) => {
									if (lineView.locked)
										editor.fail(
											"안내선이 잠겨 있습니다. 「보기」의 안내선 잠금을 끄면 놓을 수 있습니다",
										);
									else {
										selection.select(null);
										guides.pull(axis, e);
									}
								}}
							/>
						) : null}
						{!isFullscreen ? null : phoneView ? (
							<PlatformView
								phone={phoneView}
								playback={playback}
								fps={doc.canvas.fps}
								fullscreen={fullscreen}
								width={width}
								height={height}
							/>
						) : (
							<FullscreenBar
								playback={playback}
								fps={doc.canvas.fps}
								fullscreen={fullscreen}
							/>
						)}
					</div>
				</div>
			</div>
		</section>
	);
}

function PreparingStatus({ playback }: { playback: Playback }) {
	const preparing = useStoreValue(playback.store, (state) => state.preparing);
	return preparing ? (
		<span role="status">
			<LoaderIcon spinning inline size={12} /> 재생 준비 중…
		</span>
	) : null;
}
