// A phone's page of one video (#2091), the same on both ways in: the workspace QR (`/mobile/#/p/<id>`) and the Tailscale
// address (`/#/p/<id>`, `remote`, #2249). The phone leans on the AI: the picture above, the video's conversation with Pi
// below it, and no timeline and no edit buttons (#2520). Edits go to Pi, which uses the same commands and undo record as the
// Mac; the last one can be taken back under its answer. A phone whose AI the Mac turned off shows the picture and says
// where to turn it on: the QR phone's own port says so with the project (`view.phoneAi`), on the Tailscale address the app
// asks the daemon (`useRemoteAiAccess`, #2155) and hands the reason in (`locked`).
// Full screen is the 플랫폼 화면 (#2283): the video as TikTok, Reels or Shorts shows it, whose comment button brings this
// same conversation over the picture.
import { documentDuration, type VideoDocument } from "@fishcut/core/document";
import { isFrameRateRenderable } from "@fishcut/core/planner";
import { frameOfDocument, frameTitleText } from "@fishcut/core/templates";
import {
	type ReactNode,
	useCallback,
	useEffect,
	useMemo,
	useState,
} from "react";
import { createPortal } from "react-dom";
import { ProjectMirror, projectTitle } from "@/entities/project";
import { DocumentEditor } from "@/features/edit";
import { Playback, PreviewFullscreen } from "@/features/playback";
import { Selection } from "@/features/select-segment";
import { daemon, type ProjectSummary } from "@/shared/api";
import {
	MovableSlot,
	minuteText,
	US_PER_SECOND,
	useMediaQuery,
	useMovable,
	useStore,
} from "@/shared/lib";
import {
	BackIcon,
	FullscreenIcon,
	PhoneBar,
	PhoneButton,
	type PhoneEnter,
	PhoneIconButton,
	PhoneNote,
	PhoneRow,
	PhoneScreen,
	SkeletonScreen,
	usePhoneKeyboard,
} from "@/shared/ui";
import {
	hasFootage,
	inputKeyOf,
	type PhoneAi,
	PhoneConversation,
	PhoneFoot,
	type PhonePlace,
	PhoneTalkTools,
	referenceSuggestions,
	useConversation,
	useTalkOf,
	videoStarters,
	videoSuggestions,
} from "@/widgets/ai-dock";
import { Preview } from "@/widgets/preview";
import s from "./MobileProject.module.css";
import { aiEdit, PhoneEditCard } from "./PhoneEditCard.tsx";
import { PhoneStage } from "./PhoneStage.tsx";
import {
	type PhoneLists,
	PhoneRemoveSheet,
	PhoneRenameSheet,
	type PhoneVideoAsk,
	PhoneVideoRows,
} from "./PhoneVideoMenu.tsx";

/** A phone on its side has no room for a picture over a conversation: they stand beside each other. */
const SIDEWAYS = "(orientation: landscape) and (max-height: 520px)";
/** The start of a video is where a player stands before anybody has chosen a place. */
const PLACE_FROM_US = 500_000;

export function MobileProjectPage({
	projectId,
	ai,
	locked,
	enter,
	onBack,
	remote = false,
	lists,
	onVideo,
	referenceId,
	onReference,
	onProjectName,
}: {
	projectId: string;
	ai: PhoneAi;
	/** In the conversation's place while this phone may not use the AI 작업실. */
	locked: ReactNode;
	enter?: PhoneEnter;
	onBack(): void;
	/** The page is on the Tailscale address, not on the QR phone's port. */
	remote?: boolean;
	/** The lists the video stands in, where this phone may change its place in them. */
	lists?: PhoneLists;
	/** Opens another video of the workspace: a language version Pi made here. The QR phone has this one project. */
	onVideo?(projectId: string): void;
	/** A reference asset just brought into this video, which the next prompt is about (#2717). */
	referenceId?: string | undefined;
	/** Makes the next prompt about this one, or about none. */
	onReference?(assetId: string | undefined): void;
	onProjectName?(id: string, name: string): void;
}) {
	const mirror = useMemo(() => new ProjectMirror(projectId), [projectId]);
	// the preview needs an editor and a selection to draw; a phone's preview edits nothing (`pairedPhone`, `viewOnly`)
	const editor = useMemo(() => new DocumentEditor(projectId), [projectId]);
	const selection = useMemo(() => new Selection(), []);
	const playback = useMemo(() => new Playback(), []);
	const fullscreen = useMemo(() => new PreviewFullscreen(), []);
	const view = useStore(mirror.store);
	const doc = view.error ? null : view.doc;
	const aiAllowed =
		(remote ? ai.allowed : view.phoneAi === true) && !view.error;

	useEffect(() => {
		mirror.start();
		void mirror.refresh();
		const reopen = () => mirror.reopenIfClosed();
		window.addEventListener("focus", reopen);
		return () => {
			window.removeEventListener("focus", reopen);
			mirror.stop();
		};
	}, [mirror]);
	useEffect(() => () => playback.dispose(), [playback]);
	useEffect(() => {
		if (doc) playback.setDuration(documentDuration(doc));
	}, [doc, playback]);

	const { summary } = view;
	const analysis = summary?.analysis !== undefined;
	const name = summary?.name ?? doc?.name ?? "프로젝트";
	const title = projectTitle({
		title: summary?.title ?? (doc && titleOf(doc)),
		name,
	});
	useEffect(() => {
		if (summary) onProjectName?.(projectId, title);
	}, [projectId, summary, title, onProjectName]);

	// its answers are read here
	const { opened } = ai.overview;
	useEffect(() => {
		opened(projectId);
		return () => opened(projectId);
	}, [projectId, opened]);

	const known = useTalkOf(ai.talks, projectId, aiAllowed);
	const conversationId = known?.id;
	const reads = aiAllowed && known !== undefined;
	const talk = useConversation({
		projectId: reads ? projectId : undefined,
		conversationId,
		inputKey: inputKeyOf(projectId, conversationId),
		startsVideo: false,
		workspacePhone: !remote,
		inputs: ai.inputs,
		setInputs: ai.setInputs,
		activity: ai.activity,
	});
	const place = usePlace(playback);

	// the conversation over the full-screen picture (#2283): the same one, moved there with its answer still running
	const isFullscreen = useStore(fullscreen.active);
	const [aiAsked, setAiAsked] = useState(false);
	const aiOver = aiAsked && isFullscreen && aiAllowed && doc !== null;
	const talkPlace = useMovable(s.place);
	useEffect(() => {
		if (!isFullscreen) setAiAsked(false);
	}, [isFullscreen]);

	const keyboard = usePhoneKeyboard();
	const sideways = useMediaQuery(SIDEWAYS);
	const [readingBack, setReadingBack] = useState(false);
	const folded = (keyboard || readingBack) && !sideways && !isFullscreen;
	const renderable = doc ? isFrameRateRenderable(doc.canvas.fps) : false;
	const under = renderable && aiAllowed && !sideways && !isFullscreen;

	const [asking, setAsking] = useState<PhoneVideoAsk>();
	/** Closes that sheet, and not another one the person has opened since. */
	const asked = (ask: PhoneVideoAsk) =>
		setAsking((now) => (now === ask ? undefined : now));
	// it is being taken out of the lists: what the page says of a closed project is no news to the person
	const [leaving, setLeaving] = useState(false);
	const video = lists?.card ?? summary;

	const duration_us = doc ? documentDuration(doc) : 0;
	// once the document has its asset; one that was taken out of the video is no reference of it
	const asset = doc?.assets.find((a) => a.id === referenceId);
	const brought = asset && {
		id: asset.id,
		title: asset.name,
		seconds:
			typeof asset.props.duration_us === "number"
				? asset.props.duration_us / US_PER_SECOND
				: null,
		picture: daemon.mediaUrl(projectId, asset.id),
	};
	const tools = (
		<PhoneTalkTools
			talk={talk}
			projectId={projectId}
			conversationId={conversationId}
			title={title}
			onTalk={(id) => ai.talks.open(projectId, id)}
			extra={(close) => (
				<>
					{renderable && !isFullscreen && (
						<PhoneRow
							icon={<FullscreenIcon />}
							onClick={() => {
								close();
								void fullscreen.enter();
							}}
						>
							전체 화면으로 보기
						</PhoneRow>
					)}
					{/* what they did is said over the foot of the page, which the full-screen picture covers */}
					{lists && video && !isFullscreen && (
						<PhoneVideoRows
							video={video}
							lists={lists}
							onAsk={(ask) => {
								close();
								setAsking(ask);
							}}
							onClose={close}
						/>
					)}
				</>
			)}
			facts={doc ? factsOf(doc, summary, remote) : []}
		/>
	);

	return (
		<PhoneScreen enter={enter} data-testid="mobile-project">
			<PhoneBar
				lead={
					<PhoneIconButton
						label="뒤로"
						data-testid="back-to-projects"
						onClick={onBack}
					>
						<BackIcon />
					</PhoneIconButton>
				}
				title={title}
				sub={
					doc
						? [title === name ? null : name, minuteText(duration_us)]
								.filter(Boolean)
								.join(", ")
						: undefined
				}
			>
				{doc && aiAllowed && !aiOver && tools}
			</PhoneBar>
			{asking === "name" && summary && (
				<PhoneRenameSheet
					projectId={projectId}
					name={summary.name}
					titled={title !== name}
					onClose={() => asked("name")}
				/>
			)}
			{asking === "remove" && lists && video && (
				<PhoneRemoveSheet
					video={video}
					title={projectTitle(video)}
					lists={lists}
					working={talk.running || talk.pending || talk.otherRunning}
					onBusy={setLeaving}
					onClose={() => asked("remove")}
				/>
			)}
			{leaving && !doc ? null : view.error ? (
				<PhoneNote role="alert">
					<p>
						{view.error}{" "}
						{!remote
							? "Mac에서 연결 상태를 확인하거나 새 QR 코드를 스캔하세요."
							: view.closed
								? "Mac의 Fishcut에서 기존 폴더 열기로 다시 엽니다."
								: "Mac에서 Fishcut과 Tailscale이 켜져 있는지 확인하세요."}
					</p>
					<PhoneButton
						onClick={() => {
							mirror.recheck();
							void mirror.refresh();
						}}
					>
						다시 연결
					</PhoneButton>
				</PhoneNote>
			) : !doc ? (
				<SkeletonScreen label="프로젝트를 여는 중…" />
			) : (
				<div
					className={s.body}
					data-sideways={sideways || undefined}
					data-under={under ? (folded ? "strip" : "picture") : undefined}
				>
					{renderable ? (
						<PhoneStage
							folded={folded}
							ratio={doc.canvas.width / doc.canvas.height}
							playback={playback}
							fps={doc.canvas.fps}
							fullscreen={fullscreen}
							onSettle={place.settle}
						>
							<Preview
								pairedPhone={!remote}
								viewOnly={remote}
								projectId={projectId}
								doc={doc}
								table={view.table}
								fonts={view.fonts}
								playback={playback}
								selection={selection}
								editor={editor}
								fullscreen={fullscreen}
								phoneView={{
									ai: aiAllowed ? (
										<>
											<div className={s.over}>{tools}</div>
											<MovableSlot element={talkPlace} className={s.place} />
										</>
									) : undefined,
									aiOpen: aiOver,
									onAiOpen: setAiAsked,
									onSettle: place.settle,
								}}
							/>
						</PhoneStage>
					) : (
						<PhoneNote>
							<p>
								이 프로젝트의 프레임 속도로는 미리보기를 할 수 없습니다. Mac에서
								프레임 속도를 바꾸세요.
							</p>
						</PhoneNote>
					)}
					{aiAllowed ? (
						<>
							{!aiOver && (
								<MovableSlot element={talkPlace} className={s.place} />
							)}
							{createPortal(
								<PhoneConversation
									talk={talk}
									projectId={projectId}
									conversationId={conversationId}
									analysis={analysis}
									question="무엇을 바꿀까요?"
									{...(!analysis && {
										// a language version is made and gone on with from the Tailscale address: the QR phone begins as it did
										starters: brought
											? []
											: videoStarters(remote ? doc : { tracks: doc.tracks }),
										suggestions: brought
											? referenceSuggestions(hasFootage(doc))
											: hasFootage(doc)
												? videoSuggestions({
														duration_us,
														edited: aiEdit(summary)?.undone === false,
													})
												: [],
									})}
									reference={brought}
									onReference={onReference}
									assetName={(id) => doc.assets.find((a) => a.id === id)?.name}
									// the paired phone's port has no undo of its own: there the person asks Pi
									after={
										remote && (
											<PhoneEditCard
												projectId={projectId}
												summary={summary}
												onStale={() => void mirror.refresh()}
											/>
										)
									}
									place={renderable ? place.place : undefined}
									onReading={under ? setReadingBack : undefined}
									onVideo={onVideo}
								/>,
								talkPlace,
							)}
						</>
					) : (
						<div className={s.locked}>
							<PhoneFoot still>{locked}</PhoneFoot>
						</div>
					)}
				</div>
			)}
		</PhoneScreen>
	);
}

/** The title the frame of the video shows, for a daemon answer that leaves it out (the paired phone's). */
function titleOf(doc: VideoDocument): string[] | undefined {
	const frame = frameOfDocument(doc);
	return frame && frameTitleText(doc, frame);
}

function factsOf(
	doc: VideoDocument,
	summary: ProjectSummary | null,
	/** The folder is the Mac's own business on a paired phone's port. */
	folder: boolean,
): [string, string][] {
	return [
		...(folder && summary
			? [["폴더", summary.display_path ?? summary.path] as [string, string]]
			: []),
		["캔버스", `${doc.canvas.width} × ${doc.canvas.height}`],
		["길이", minuteText(documentDuration(doc))],
		["트랙", String(doc.tracks.length)],
		["에셋", String(doc.assets.length)],
		...(Array.isArray(summary?.undo)
			? [["편집 기록", String(summary.undo.length)] as [string, string]]
			: []),
	];
}

/** The start of a video is no place somebody chose. */
const placeAt = (us: number) => (us > PLACE_FROM_US ? us : null);

/**
 * The place in the video the next prompt is about: where the person paused or let go of the line, until they play on,
 * send the prompt or take it off. Once there is one it goes with the line, however that is moved.
 */
function usePlace(playback: Playback): {
	place: PhonePlace;
	settle(time_us: number): void;
} {
	const [pinned, setPinned] = useState<number | null>(null);
	const settle = useCallback((us: number) => setPinned(placeAt(us)), []);
	useEffect(() => {
		let ran = false;
		let frame = 0;
		const stop = playback.store.subscribe(() => {
			const { playing, preparing, time_us } = playback.state;
			const runs = playing || preparing;
			if (runs === ran) {
				if (!runs) setPinned((at) => (at === null ? at : placeAt(time_us)));
				return;
			}
			ran = runs;
			cancelAnimationFrame(frame);
			if (runs) return setPinned(null);
			// a seek while it plays stops the player for a moment; the end of the video is no place somebody chose
			frame = requestAnimationFrame(() => {
				const { time_us, duration_us } = playback.state;
				if (time_us < duration_us) settle(time_us);
			});
		});
		return () => {
			stop();
			cancelAnimationFrame(frame);
		};
	}, [playback, settle]);
	const place = useMemo(
		() => ({
			pinned,
			current: () => playback.state.time_us,
			pin: setPinned,
			unpin: () => setPinned(null),
		}),
		[pinned, playback],
	);
	return { place, settle };
}
