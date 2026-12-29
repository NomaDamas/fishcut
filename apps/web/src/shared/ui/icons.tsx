// UI icons (glossary UI 아이콘): every icon comes from react-icons, never drawn by hand. The default set is Lucide
// (`react-icons/lu`); another react-icons set when Lucide lacks the picture, such as Simple Icons (`react-icons/si`)
// for brand logos and Tabler (`react-icons/tb`) for the sidebar glyphs with a filled column (AGENTS.md 디자인 시스템,
// docs/decisions.md 2026-11-15, #1234, 2026-12-08 #2116). The names say what the icon is for,
// so a call site does not care which set or glyph stands behind it. Decorative: the control around an icon carries the label.
// 16px in currentColor by default; `size` follows the old text size where a control is small (the keyframe < ◆ >).
import type { IconType } from "react-icons";
import {
	LuAlignCenter,
	LuAlignCenterHorizontal,
	LuAlignCenterVertical,
	LuAlignEndHorizontal,
	LuAlignEndVertical,
	LuAlignLeft,
	LuAlignRight,
	LuAlignStartHorizontal,
	LuAlignStartVertical,
	LuAlignVerticalJustifyCenter,
	LuAlignVerticalJustifyEnd,
	LuAlignVerticalJustifyStart,
	LuArrowDown,
	LuArrowLeft,
	LuArrowLeftToLine,
	LuArrowRight,
	LuArrowRightToLine,
	LuArrowUp,
	LuBan,
	LuBookmark,
	LuBookOpen,
	LuBrain,
	LuBrush,
	LuCamera,
	LuCaptions,
	LuChartLine,
	LuCheck,
	LuChevronDown,
	LuChevronLeft,
	LuChevronRight,
	LuChevronUp,
	LuCircle,
	LuCircleAlert,
	LuClapperboard,
	LuClipboard,
	LuCloud,
	LuCompass,
	LuContrast,
	LuDiamond,
	LuDownload,
	LuEllipsis,
	LuExternalLink,
	LuEye,
	LuEyeOff,
	LuFilm,
	LuFolderOpen,
	LuHeart,
	LuHeartPulse,
	LuHistory,
	LuHouse,
	LuImage,
	LuInfo,
	LuKeyboard,
	LuKeyRound,
	LuLayers,
	LuLayoutGrid,
	LuLayoutPanelLeft,
	LuLink,
	LuLoaderCircle,
	LuLock,
	LuMagnet,
	LuMaximize,
	LuMaximize2,
	LuMenu,
	LuMic,
	LuMinimize,
	LuMinimize2,
	LuMonitor,
	LuMousePointer2,
	LuMusic,
	LuPanelBottom,
	LuPanelBottomDashed,
	LuPanelLeft,
	LuPanelLeftDashed,
	LuPanelRight,
	LuPanelRightDashed,
	LuPause,
	LuPenTool,
	LuPipette,
	LuPlay,
	LuPlug,
	LuPlus,
	LuRectangleHorizontal,
	LuRedo2,
	LuRefreshCw,
	LuRotateCcw,
	LuRotateCw,
	LuRows3,
	LuScan,
	LuScanEye,
	LuScanLine,
	LuScissors,
	LuScissorsLineDashed,
	LuSearch,
	LuServer,
	LuSettings,
	LuShapes,
	LuShare,
	LuSkipBack,
	LuSmartphone,
	LuSparkles,
	LuSquare,
	LuSquarePen,
	LuSquareTerminal,
	LuStar,
	LuStretchHorizontal,
	LuTextCursorInput,
	LuTrash2,
	LuTriangleAlert,
	LuType,
	LuUndo2,
	LuUnlink,
	LuUpload,
	LuVibrate,
	LuVolume2,
	LuVolumeX,
	LuX,
	LuZap,
	LuZoomIn,
	LuZoomOut,
} from "react-icons/lu";
import {
	SiCursor,
	SiDeepseek,
	SiFacebook,
	SiGithubcopilot,
	SiGooglegemini,
	SiInstagram,
	SiLmstudio,
	SiMeta,
	SiMistralai,
	SiMoonshotai,
	SiOllama,
	SiOpencode,
	SiOpenrouter,
	SiReddit,
	SiTiktok,
	SiX,
	SiYoutube,
	SiYoutubeshorts,
} from "react-icons/si";
import {
	TbBookmarkFilled,
	TbBrandLinkedin,
	TbBrandOpenai,
	TbHeartFilled,
	TbLayoutSidebar,
	TbLayoutSidebarFilled,
	TbLayoutSidebarRight,
	TbLayoutSidebarRightFilled,
	TbMessageCircleFilled,
	TbMusic,
	TbRepeat,
	TbSend,
	TbShare3,
	TbUserFilled,
} from "react-icons/tb";
import s from "./icons.module.css";

export interface IconProps {
	size?: number;
	/** In a line of text: on the text's baseline. */
	inline?: boolean;
	/** The icon represents work that is still in progress. */
	spinning?: boolean;
}

/** `fallback` is the size an icon has when the caller gives none: 16, or the smaller size it had before #1234 where
 * the screen sets no size of its own (search fields, track header, warning band). */
function named(Icon: IconType, solid = false, fallback = 16) {
	return function UiIcon({
		size = fallback,
		inline = false,
		spinning = false,
	}: IconProps = {}) {
		return (
			<Icon
				className={`${inline ? `icon ${s.inline}` : "icon"}${spinning ? ` ${s.spinning}` : ""}`}
				size={size}
				aria-hidden="true"
				// a fill paints the Lucide outline solid (the transport's play and pause, the keyframe diamond)
				{...(solid ? { fill: "currentColor" } : {})}
			/>
		);
	};
}

export const PlayIcon = named(LuPlay, true);
export const PauseIcon = named(LuPause, true);
export const StopIcon = named(LuSquare, true);
export const ToStartIcon = named(LuSkipBack);
export const PrevIcon = named(LuChevronLeft);
export const NextIcon = named(LuChevronRight);
export const ExternalLinkIcon = named(LuExternalLink);
export const ChevronDownIcon = named(LuChevronDown);
export const ChevronRightIcon = named(LuChevronRight);
export const ChevronUpIcon = named(LuChevronUp);
export const ZoomInIcon = named(LuZoomIn);
export const ZoomOutIcon = named(LuZoomOut);
export const BackIcon = named(LuArrowLeft);
export const UndoIcon = named(LuUndo2);
export const RedoIcon = named(LuRedo2);
export const CheckIcon = named(LuCheck);
export const ExportIcon = named(LuShare);
export const SettingsIcon = named(LuSettings);
export const PanelLeftIcon = named(LuPanelLeft);
export const PanelRightIcon = named(LuPanelRight);
export const PanelBottomIcon = named(LuPanelBottom);
/** A folded panel: the same glyph with a dashed panel (the layout buttons say the state by the glyph, #1731). */
export const PanelLeftDashedIcon = named(LuPanelLeftDashed);
export const PanelRightDashedIcon = named(LuPanelRightDashed);
export const PanelBottomDashedIcon = named(LuPanelBottomDashed);
/** The toolbar's 배치 button (#2471). */
export const ArrangementIcon = named(LuLayoutPanelLeft);
/** The sidebar toggles (#2116): the panel with a bar at its side, and the same panel with that side column filled. Lucide
 * has no filled column, so these four are Tabler's. Two glyphs, one per state, that the toggle cross-fades. */
export const SidebarLeftIcon = named(TbLayoutSidebar, false, 18);
export const SidebarLeftFilledIcon = named(TbLayoutSidebarFilled, false, 18);
export const SidebarRightIcon = named(TbLayoutSidebarRight, false, 18);
export const SidebarRightFilledIcon = named(
	TbLayoutSidebarRightFilled,
	false,
	18,
);
/** The 사이드바 button of a phone's pages, where the sidebar lies over the page (#2520). */
export const PhoneSidebarIcon = named(LuMenu);
/** The start window's views in its sidebar (#2116): one size and one line weight for all, no tiles. */
export const HomeIcon = named(LuHouse);
export const VideosIcon = named(LuClapperboard);
/** 레퍼런스 찾기: a compass, not the magnifier the 찾기 창 and the search fields use. */
export const ReferencesIcon = named(LuCompass);
/** 영상 분석 (#2542): a frame being read, not a magnifier (that is the 찾기 창's). */
export const AnalysisIcon = named(LuScanLine);
export const DownloadIcon = named(LuDownload);
/** Opening a project folder that exists (기존 폴더 열기). */
export const FolderOpenIcon = named(LuFolderOpen);
export const SearchIcon = named(LuSearch, false, 14);
export const PlusIcon = named(LuPlus);
export const LoaderIcon = named(LuLoaderCircle);
export const RefreshIcon = named(LuRefreshCw);
export const ScissorsIcon = named(LuScissors);
export const SplitModeIcon = named(LuScissorsLineDashed);
export const SelectModeIcon = named(LuMousePointer2);
export const SnapIcon = named(LuAlignStartVertical);
export const TrimLeftIcon = named(LuArrowLeftToLine);
export const TrimRightIcon = named(LuArrowRightToLine);
export const UploadIcon = named(LuUpload);
export const TrashIcon = named(LuTrash2);
export const TextIcon = named(LuType);
export const CaptionIcon = named(LuCaptions);
export const ClipboardIcon = named(LuClipboard);
export const MediaIcon = named(LuImage);
export const InfoIcon = named(LuInfo);
export const AudioIcon = named(LuMusic);
export const LayersIcon = named(LuLayers);
export const MainTrackIcon = named(LuFilm);
export const MagnetIcon = named(LuMagnet);
export const SparklesIcon = named(LuSparkles);
export const ThinkingIcon = named(LuBrain);
export const HistoryIcon = named(LuHistory);
export const NewChatIcon = named(LuSquarePen);
export const EyeIcon = named(LuEye, false, 14);
/** A saved 레퍼런스 후보 (glossary 저장한 후보): the outline is the save control, the solid one marks a saved card. */
export const BookmarkIcon = named(LuBookmark, false, 14);
export const BookmarkSolidIcon = named(LuBookmark, true, 14);
export const EyeOffIcon = named(LuEyeOff, false, 14);
export const LockIcon = named(LuLock, false, 14);
export const VolumeIcon = named(LuVolume2, false, 14);
export const VolumeOffIcon = named(LuVolumeX, false, 14);
export const MoreIcon = named(LuEllipsis, false, 14);
export const TrackRowsIcon = named(LuRows3);
export const ArrowUpIcon = named(LuArrowUp, false, 12);
export const ArrowDownIcon = named(LuArrowDown, false, 12);
export const ArrowLeftIcon = named(LuArrowLeft);
export const ArrowRightIcon = named(LuArrowRight);
export const WarningIcon = named(LuTriangleAlert, false, 14);
export const AlertIcon = named(LuCircleAlert);
export const LinkIcon = named(LuLink, false, 13);
/** The 휴대폰 연결 section of the settings screen. */
export const PhoneIcon = named(LuSmartphone);
export const UnlinkIcon = named(LuUnlink, false, 13);
export const CloseIcon = named(LuX);
export const DisplayIcon = named(LuMonitor);
export const KeyIcon = named(LuKeyRound);
/** The 모델과 연결 section of the settings dialog (provider connections). */
export const PlugIcon = named(LuPlug);
export const SkillIcon = named(LuBookOpen);
export const KeyboardIcon = named(LuKeyboard);
export const ResetIcon = named(LuRotateCcw);
export const RotateIcon = named(LuRotateCw);
export const GrowIcon = named(LuMaximize2);
export const ShrinkIcon = named(LuMinimize2);
export const FullscreenIcon = named(LuMaximize);
export const ExitFullscreenIcon = named(LuMinimize);
export const ContrastIcon = named(LuContrast);
export const NoneIcon = named(LuBan);
/** A voice that reads. */
export const VoiceIcon = named(LuMic);
// the 애니메이션 cards (#1738): one picture each where the move alone does not tell two presets apart
export const TypewriterIcon = named(LuTextCursorInput);
export const PopIcon = named(LuZap);
export const ShakeIcon = named(LuVibrate);
export const HeartbeatIcon = named(LuHeartPulse);
export const FloatIcon = named(LuCloud);
export const PipetteIcon = named(LuPipette);
export const FilmIcon = named(LuFilm);
export const AlignLeftIcon = named(LuAlignStartVertical);
export const AlignCenterIcon = named(LuAlignCenterVertical);
export const AlignRightIcon = named(LuAlignEndVertical);
export const AlignTopIcon = named(LuAlignStartHorizontal);
export const AlignMiddleIcon = named(LuAlignCenterHorizontal);
export const AlignBottomIcon = named(LuAlignEndHorizontal);
export const TextLeftIcon = named(LuAlignLeft);
export const TextCenterIcon = named(LuAlignCenter);
export const TextRightIcon = named(LuAlignRight);
export const TextTopIcon = named(LuAlignVerticalJustifyStart);
export const TextMiddleIcon = named(LuAlignVerticalJustifyCenter);
export const TextBottomIcon = named(LuAlignVerticalJustifyEnd);
export const MaskSplitIcon = named(LuPanelBottom);
export const MaskBandIcon = named(LuStretchHorizontal);
export const MaskCircleIcon = named(LuCircle);
export const MaskRectangleIcon = named(LuRectangleHorizontal);
export const MaskStarIcon = named(LuStar);
export const MaskHeartIcon = named(LuHeart);
export const MaskTextIcon = named(LuType);
export const MaskBrushIcon = named(LuBrush);
export const MaskPenIcon = named(LuPenTool);
/** The 외부 에이전트 연결 section, and an agent whose logo no icon set has. */
export const TerminalIcon = named(LuSquareTerminal);
/**
 * Logos of agents and AI services, for identification only. Simple Icons has no OpenAI mark: Tabler's stands in.
 * Claude's and Anthropic's are left out: Anthropic gives no permission for them without asking (#2826).
 */
export const OpenAiIcon = named(TbBrandOpenai);
export const CursorIcon = named(SiCursor);
export const GeminiIcon = named(SiGooglegemini);
export const CopilotIcon = named(SiGithubcopilot);
export const OpenCodeIcon = named(SiOpencode);
export const OpenRouterIcon = named(SiOpenrouter);
export const DeepSeekIcon = named(SiDeepseek);
export const MistralIcon = named(SiMistralai);
export const OllamaIcon = named(SiOllama);
export const LmStudioIcon = named(SiLmstudio);
export const MetaIcon = named(SiMeta);
/** Moonshot AI makes Kimi, whose own mark no set has. */
export const KimiIcon = named(SiMoonshotai);
/** A model server of the person's own, and a model service whose logo is not here. */
export const ServerIcon = named(LuServer);
export const YoutubeIcon = named(SiYoutube);
export const InstagramIcon = named(SiInstagram);
export const TiktokIcon = named(SiTiktok);
export const ShortsIcon = named(SiYoutubeshorts);
export const XIcon = named(SiX);
export const RedditIcon = named(SiReddit);
export const FacebookIcon = named(SiFacebook);
/** Simple Icons has no LinkedIn mark: Tabler's stands in. */
export const LinkedInIcon = named(TbBrandLinkedin);
// the 플랫폼 화면 (#2283): the solid buttons the short-video apps draw over a video (Tabler has the filled ones)
export const AppLikeIcon = named(TbHeartFilled);
export const AppCommentIcon = named(TbMessageCircleFilled);
export const AppSaveIcon = named(TbBookmarkFilled);
export const AppShareIcon = named(TbShare3);
export const AppSendIcon = named(TbSend);
export const AppRepostIcon = named(TbRepeat);
export const AppSoundIcon = named(TbMusic);
export const AppProfileIcon = named(TbUserFilled);
export const AppCameraIcon = named(LuCamera);
/** 여백: the safe zone of the 플랫폼 화면. */
export const SafeZoneIcon = named(LuScan);
/** 미리보기 머리의 「보기」 (#2499). */
export const PreviewViewIcon = named(LuScanEye);
/** The publishing metrics page (its sidebar row): a line chart, as its first tab 추이 is. */
export const MetricsIcon = named(LuChartLine);
/** Every channel at once, in a channel list. */
export const AllChannelsIcon = named(LuLayoutGrid);
/** The keyframe mark (◆ in CapCut): a solid diamond. */
export const KeyframeIcon = named(LuDiamond, true);
/** The 도형 tool tab. */
export const ShapeIcon = named(LuShapes);
/** A 사각형 도형 card. */
export const RectangleIcon = named(LuRectangleHorizontal);

export const StarIcon = ({
	filled = false,
	size = 16,
}: IconProps & { filled?: boolean }) => (
	<LuStar
		className="icon"
		size={size}
		aria-hidden="true"
		{...(filled ? { fill: "currentColor" } : {})}
	/>
);
