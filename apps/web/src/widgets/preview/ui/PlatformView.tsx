// 플랫폼 화면 (glossary, #2283): a phone's full-screen preview with the buttons and the caption TikTok, Instagram Reels or
// YouTube Shorts lay over a video, so a person sees at the phone's own size what they cover. It is drawn over the same
// canvas and never reaches the document, the history or an export.
// - The row at the bottom stands where those apps have their own tab row: 닫기, 영상만, the three apps, 여백. 영상만 keeps
//   the full-screen preview's own controls (FullscreenBar).
// - A tap on the picture plays or pauses, as in the apps. The comment button opens the AI 작업실 over the lower part of
//   the screen (`ai`, a place the page fills); the picture shrinks above it, so a caption at its foot stays in sight
//   while Pi moves it. A tap on the picture closes it again.
// - 여백 shows packages/core/templates/safe-zones.json: the part the app may cover, the rest outlined, and the source.
//   The buttons' places are an illustration, not measured in the apps (#374); the account, caption and counts are samples.
// - The view's choices are this device's (view-settings), like the other view settings.
// The Mac editor's preview (#2499) draws the same buttons and 여백 as a picture only (AppScreen), with its own choices.
import type { Fps } from "@fishcut/core/planner";
import {
	hasSafeZone,
	type SafeZonePlatform,
	safeZoneInsets,
	safeZoneSource,
} from "@fishcut/core/templates/safe-zones";
import {
	type CSSProperties,
	type ReactNode,
	useEffect,
	useRef,
	useState,
} from "react";
import type { Playback, PreviewFullscreen } from "@/features/playback";
import { readViewSetting, useStore, writeViewSetting } from "@/shared/lib";
import {
	AppCameraIcon,
	AppCommentIcon,
	AppLikeIcon,
	AppProfileIcon,
	AppRepostIcon,
	AppSaveIcon,
	AppSendIcon,
	AppShareIcon,
	AppSoundIcon,
	ChevronDownIcon,
	CloseIcon,
	FilmIcon,
	InstagramIcon,
	MoreIcon,
	PlayIcon,
	PlusIcon,
	SafeZoneIcon,
	SearchIcon,
	ShortsIcon,
	TiktokIcon,
} from "@/shared/ui";
import { FullscreenBar } from "./FullscreenBar.tsx";
import s from "./PlatformView.module.css";
import { SeekBar } from "./SeekBar.tsx";

export const PLATFORM_APPS = [
	{ id: "tiktok", name: "TikTok", Icon: TiktokIcon },
	{ id: "instagram", name: "Reels", Icon: InstagramIcon },
	{ id: "youtube", name: "Shorts", Icon: ShortsIcon },
] as const satisfies readonly {
	id: SafeZonePlatform;
	[key: string]: unknown;
}[];

const APP_KEY = "fishcut.phone-platform";
const ZONE_KEY = "fishcut.phone-platform-zone";
/** The saved choice of 영상만. */
const PLAIN = "none";

/** What the phone's page gives the view: the AI 작업실's place and whether it is open over the picture. */
export interface PhoneView {
	/** The AI 작업실, drawn while it is open. Without one the comment button is a picture like its neighbours. */
	ai?: ReactNode;
	aiOpen: boolean;
	onAiOpen(open: boolean): void;
	/** The person moved the line here and let go. */
	onSettle(time_us: number): void;
}

export interface PlatformViewProps {
	phone: PhoneView;
	playback: Playback;
	fps: Fps;
	fullscreen: PreviewFullscreen;
	width: number;
	height: number;
}

function savedApp(): SafeZonePlatform | null {
	const saved = readViewSetting(APP_KEY);
	if (saved === PLAIN) return null;
	return PLATFORM_APPS.find(({ id }) => id === saved)?.id ?? "tiktok";
}

export function PlatformView({
	phone,
	playback,
	fps,
	fullscreen,
	width,
	height,
}: PlatformViewProps) {
	const [app, setApp] = useState(savedApp);
	const zoned = hasSafeZone(width, height);
	const [zone, setZone] = useState(() => readViewSetting(ZONE_KEY) === "1");
	const choose = (next: SafeZonePlatform | null) => {
		setApp(next);
		writeViewSetting(APP_KEY, next ?? PLAIN);
	};
	const { aiOpen, onAiOpen, onSettle } = phone;
	return (
		<>
			{app ? (
				<div className={s.stage} data-testid="platform-view" data-app={app}>
					<div className={s.picture}>
						<PictureTap
							playback={playback}
							aiOpen={aiOpen}
							onClose={() => onAiOpen(false)}
						/>
						<AppChrome
							key={app}
							app={app}
							onComment={phone.ai ? () => onAiOpen(!aiOpen) : undefined}
							aiOpen={aiOpen}
						/>
						{zone && zoned && (
							<SafeZone app={app} source={aiOpen ? "none" : "link"} />
						)}
						<SeekBar
							playback={playback}
							fps={fps}
							className={s.seek}
							testId="platform-seek"
							onSettle={onSettle}
						/>
					</div>
				</div>
			) : aiOpen ? null : (
				<FullscreenBar
					playback={playback}
					fps={fps}
					fullscreen={fullscreen}
					onSettle={onSettle}
				/>
			)}
			{aiOpen && phone.ai ? (
				<AiSheet onClose={() => onAiOpen(false)}>{phone.ai}</AiSheet>
			) : (
				<div className={s.tabs} role="toolbar" aria-label="플랫폼 화면">
					<button
						type="button"
						data-testid="platform-close"
						onClick={() => void fullscreen.exit()}
					>
						<CloseIcon size={20} />
						닫기
					</button>
					<button
						type="button"
						aria-pressed={app === null}
						onClick={() => choose(null)}
					>
						<FilmIcon size={20} />
						영상만
					</button>
					{PLATFORM_APPS.map(({ id, name, Icon }) => (
						<button
							key={id}
							type="button"
							aria-pressed={app === id}
							onClick={() => choose(id)}
						>
							<Icon size={20} />
							{name}
						</button>
					))}
					<button
						type="button"
						aria-pressed={zone && zoned && app !== null}
						disabled={!zoned}
						title={
							zoned
								? "앱의 단추와 설명글이 가릴 수 있는 영역"
								: "여백은 9:16 영상에만 있습니다"
						}
						onClick={() => {
							const next = app === null || !zone;
							if (app === null) choose("tiktok");
							setZone(next);
							writeViewSetting(ZONE_KEY, next ? "1" : null);
						}}
					>
						<SafeZoneIcon size={20} />
						여백
					</button>
				</div>
			)}
		</>
	);
}

/** The whole picture is the play button, as in the apps; with the AI 작업실 open it closes that instead. */
function PictureTap({
	playback,
	aiOpen,
	onClose,
}: {
	playback: Playback;
	aiOpen: boolean;
	onClose(): void;
}) {
	const { playing, preparing } = useStore(playback.store);
	const running = playing || preparing;
	return (
		<>
			<button
				type="button"
				className={s.tap}
				data-testid="platform-tap"
				data-playing={playing ? "1" : "0"}
				aria-label={aiOpen ? "AI 작업실 닫기" : running ? "일시 정지" : "재생"}
				onClick={() => (aiOpen ? onClose() : playback.toggle())}
			/>
			{!running && !aiOpen && (
				<span className={s.paused} aria-hidden="true">
					<PlayIcon />
				</span>
			)}
		</>
	);
}

const CAPTION =
	"영상 설명이 여기에 나옵니다. 길게 쓰면 두 줄에서 접히고, 누르면 펼쳐져 영상을 더 가립니다.\n#해시태그 #예시";

/** The 플랫폼 화면 as a picture only, for the Mac editor's preview (#2499): nothing in it takes the pointer or the
 * focus, and a screen reader skips it (the 보기 button says what is chosen). Its container gives the picture's size. */
export function AppScreen({
	app,
	zone,
}: {
	app: SafeZonePlatform;
	zone: boolean;
}) {
	return (
		<div
			className={`${s.picture} ${s.still}`}
			aria-hidden="true"
			data-testid="preview-app"
			data-app={app}
		>
			<AppChrome app={app} aiOpen={false} still />
			{zone && <SafeZone app={app} source="text" />}
		</div>
	);
}

function AppChrome({
	app,
	onComment,
	aiOpen,
	still = false,
}: {
	app: SafeZonePlatform;
	onComment?: () => void;
	aiOpen: boolean;
	/** A picture only: the caption is not a button. */
	still?: boolean;
}) {
	const [open, setOpen] = useState(false);
	const comment = onComment ? (
		<button
			type="button"
			data-testid="platform-comment"
			aria-label="AI 작업실 열기"
			aria-expanded={aiOpen}
			onClick={onComment}
		>
			<AppCommentIcon />
			<span aria-hidden="true">128</span>
		</button>
	) : (
		<Mark icon={<AppCommentIcon />} label="128" />
	);
	return (
		<>
			<div className={s.shade} />
			<div className={s.top} aria-hidden="true">
				{app === "tiktok" ? (
					<>
						<span />
						<span className={s.feeds}>
							<span>팔로잉</span>
							<b>추천</b>
						</span>
						<SearchIcon />
					</>
				) : app === "instagram" ? (
					<>
						<b>릴스</b>
						<AppCameraIcon />
					</>
				) : (
					<>
						<b>Shorts</b>
						<SearchIcon />
					</>
				)}
			</div>
			<div className={s.rail}>
				{app === "tiktok" && (
					<span className={s.profile} aria-hidden="true">
						<AppProfileIcon />
						<i>
							<PlusIcon />
						</i>
					</span>
				)}
				<Mark icon={<AppLikeIcon />} label="1.2만" />
				{comment}
				{app === "tiktok" ? (
					<>
						<Mark icon={<AppSaveIcon />} label="940" />
						<Mark icon={<AppShareIcon />} label="312" />
					</>
				) : app === "instagram" ? (
					<>
						<Mark icon={<AppRepostIcon />} label="86" />
						<Mark icon={<AppSendIcon />} label="312" />
						<Mark icon={<MoreIcon />} />
					</>
				) : (
					<>
						<Mark icon={<AppShareIcon />} label="공유" />
						<Mark icon={<AppRepostIcon />} label="리믹스" />
					</>
				)}
				<span className={s.sound} data-app={app} aria-hidden="true" />
			</div>
			<div className={s.info}>
				<span className={s.account} aria-hidden="true">
					{app !== "tiktok" && (
						<span className={s.face}>
							<AppProfileIcon />
						</span>
					)}
					{app === "youtube" ? "@my_channel" : "my_channel"}
					{app !== "tiktok" && (
						<span className={s.follow} data-app={app}>
							{app === "instagram" ? "팔로우" : "구독"}
						</span>
					)}
				</span>
				{still ? (
					<span className={s.caption}>{CAPTION}</span>
				) : (
					<button
						type="button"
						className={s.caption}
						data-testid="platform-caption"
						aria-expanded={open}
						aria-label={open ? "견본 설명글 접기" : "견본 설명글 펼치기"}
						onClick={() => setOpen(!open)}
					>
						{CAPTION}
					</button>
				)}
				{app !== "youtube" && (
					<span className={s.music} aria-hidden="true">
						<AppSoundIcon />
						오리지널 오디오
					</span>
				)}
			</div>
		</>
	);
}

function Mark({ icon, label }: { icon: ReactNode; label?: string }) {
	return (
		<span aria-hidden="true">
			{icon}
			{label}
		</span>
	);
}

const percent = (part: number) => `${part * 100}%`;

function SafeZone({
	app,
	source,
}: {
	app: SafeZonePlatform;
	/** The source line: a link; words only where nothing may take the pointer (the Mac editor, whose canvas is under
	 * it); none on the small picture over the AI 작업실, where it would take the tap that closes it. */
	source: "link" | "text" | "none";
}) {
	const insets = safeZoneInsets(app);
	const from = safeZoneSource(app);
	const line = `권장 영역 (${from.title}, CC BY 4.0)`;
	return (
		<div
			className={s.zone}
			data-testid={source === "text" ? "preview-zone" : "platform-zone"}
			style={
				{
					"--top": percent(insets.top),
					"--right": percent(insets.right),
					"--bottom": percent(insets.bottom),
					"--left": percent(insets.left),
				} as CSSProperties
			}
		>
			<i />
			<i />
			<i />
			<i />
			<b>
				{source === "link" ? (
					<a
						href={from.url}
						target="_blank"
						rel="noreferrer"
						title={from.notice}
					>
						{line}
					</a>
				) : source === "text" ? (
					<span className={s.source}>{line}</span>
				) : null}
			</b>
		</div>
	);
}

/** The part of the window the on-screen keyboard covers: a fixed sheet does not move up by itself on iPhone. */
function useKeyboardInset(ref: { readonly current: HTMLElement | null }) {
	useEffect(() => {
		const view = window.visualViewport;
		if (!view) return;
		const fit = () => {
			const covered =
				view.scale > 1.01
					? 0
					: Math.max(0, window.innerHeight - view.height - view.offsetTop);
			ref.current?.style.setProperty("--keyboard", `${Math.round(covered)}px`);
		};
		fit();
		view.addEventListener("resize", fit);
		view.addEventListener("scroll", fit);
		return () => {
			view.removeEventListener("resize", fit);
			view.removeEventListener("scroll", fit);
		};
	}, [ref]);
}

function AiSheet({
	onClose,
	children,
}: {
	onClose(): void;
	children: ReactNode;
}) {
	const sheet = useRef<HTMLDivElement>(null);
	useKeyboardInset(sheet);
	return (
		<div ref={sheet} className={s.sheet} data-testid="platform-ai">
			<button
				type="button"
				className={s.fold}
				aria-label="AI 작업실 접기"
				onClick={onClose}
			>
				<ChevronDownIcon size={20} />
			</button>
			{children}
		</div>
	);
}
