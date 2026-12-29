export {
	HOME_STARTERS,
	hasFootage,
	referenceSuggestions,
	VIDEO_SUGGESTIONS,
	videoStarters,
} from "./lib/starters.ts";
export {
	urgentFirst,
	type VideoStatus,
	videoStatus,
} from "./lib/video-status.ts";
export {
	type AgentActivity,
	useAgentActivity,
} from "./model/agent-activity.ts";
export {
	filesOnTheirWay,
	withAdded,
	withoutFile,
} from "./model/prompt-files.ts";
export { type StartWords, sendFirstWords } from "./model/start-words.ts";
export {
	AI_DOCK_DEFAULT_OPEN,
	AI_DOCK_DRAWER_QUERY,
	AI_DOCK_KEY,
	type AiDockController,
	METRICS_AI_DOCK_KEY,
	storedDockOpen,
	useAiDock,
	useForgetRemovedProject,
	usePageDock,
} from "./model/use-ai-dock.ts";
export { useConversation, useUpdateInput } from "./model/use-conversation.ts";
export { useHomePrompt } from "./model/use-home-prompt.ts";
export { type PhoneAi, usePhoneAi } from "./model/use-phone-ai.ts";
export type { PiOverview } from "./model/use-pi-overview.ts";
export {
	type RemoteAiAccess,
	remoteAiGated,
	useRemoteAiAccess,
	useRemoteDeviceSeen,
} from "./model/use-remote-ai-access.ts";
export {
	forgetStarted,
	type StartedVideo,
	useStartedVideos,
} from "./model/use-started-videos.ts";
export { useTalkOf } from "./model/use-talks.ts";
export { useTurnWatch, type WatchedTurn } from "./model/use-turn-watch.ts";
export {
	attachedKeyOf,
	handoffInput,
	handoffStarted,
	hasDraft,
	type Inputs,
	inputKeyOf,
	isAttachedKey,
	isPickedKey,
	moveInput,
	pickedKeyOf,
	startedKeyOf,
	withoutConversation,
	withStartSkill,
} from "./model/workspace-input.ts";
export {
	type AgentWorkspaceInput,
	AI_DOCK_ID,
	AiDock,
	type AiDockNote,
	type AiDockProjects,
	type AiDockSubject,
	type AiDockView,
} from "./ui/AiDock.tsx";
export { AiDockColumn } from "./ui/AiDockColumn.tsx";
export { AiDockToggle } from "./ui/AiDockToggle.tsx";
export { PhoneAddSheet } from "./ui/PhoneAddSheet.tsx";
export {
	PhoneChips,
	PhoneComposer,
	PhoneFoot,
	PhonePromptNotes,
} from "./ui/PhoneComposer.tsx";
export {
	PhoneConversation,
	type PhonePlace,
	type PhoneReference,
} from "./ui/PhoneConversation.tsx";
export { PhoneFiles } from "./ui/PhoneFiles.tsx";
export { PhoneAiOff, PhoneLocked } from "./ui/PhoneLocked.tsx";
export { PhoneTalkTools } from "./ui/PhoneTalkTools.tsx";
export { SkeletonTalk } from "./ui/SkeletonTalk.tsx";
