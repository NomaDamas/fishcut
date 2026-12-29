// The desktop shell's preload (apps/desktop/preload.cjs) as the page sees it, and the plain-browser fallbacks.
// In a browser tab none of it exists: the page keeps a typed folder path and copies paths to the clipboard.
import type { PiAgentCatalog, PiAgentProvider } from "@fishcut/core/agent";
import type { ExternalAgentState } from "@fishcut/core/external-agents";
import type { TikTokBusinessMode } from "@fishcut/core/publishing";
import { editorSeconds } from "./editor-at.ts";

export type DashboardView = "home" | "videos" | "assistant" | "analysis";

/** What main answers to a key change: ok, or a short reason (never the value). */
export interface KeyAnswer {
	ok: boolean;
	error?: string;
	code?: "revoked_local_cleanup_failed";
}

/**
 * What main answers to a Pi provider change (#2464): the CLI's own JSON, or a short reason (never the key). `revoked`
 * says whether OpenAI confirmed the end of a ChatGPT sign-in that the change took away (#2590).
 */
export type ProviderAnswer =
	| {
			ok: true;
			providers: PiAgentProvider[];
			catalog: PiAgentCatalog;
			revoked?: boolean;
	  }
	| { ok: false; error?: string };

type DesktopSkillAction =
	| "install"
	| "enable"
	| "disable"
	| "remove"
	| "restore"
	| "open";
/** What main answers to 외부 에이전트 연결 (#2591): ok, with the links that went, or the CLI's reason with its code. */
export interface ExternalAgentAnswer {
	ok: boolean;
	removed?: readonly string[];
	error?: string;
	code?: string;
}
/** `replace` takes the place of a link to another Fishcut. */
export type ExternalAgentAction = "connect" | "replace" | "disconnect";

interface DesktopSkillAnswer {
	ok: boolean;
	name?: string;
	canceled?: boolean;
	error?: string;
	archived_path?: string;
}

declare global {
	interface Window {
		fishcutDesktop?: {
			platform?: string;
			openEditor?(projectId: string, atSeconds?: number): Promise<boolean>;
			onReopenEditor?(listener: (atSeconds?: number) => void): () => void;
			onRevealAssistant?(listener: (projectId: string) => void): () => void;
			showDashboard?(
				view?: DashboardView,
				projectId?: string,
			): Promise<boolean>;
			setTheme?(preference: "light" | "dark" | "system"): void;
			pickFolder?(purpose?: "project" | "model"): Promise<string | null>;
			pickExportFolder?(): Promise<PickedExportFolder | null>;
			showFile?(path: string): Promise<boolean>;
			showAsset?(projectId: string, assetId: string): Promise<boolean>;
			saveKey?(name: string, value: string): Promise<KeyAnswer>;
			removeKey?(name: string): Promise<KeyAnswer>;
			providerSave?(body: Record<string, unknown>): Promise<ProviderAnswer>;
			providerRemove?(id: string): Promise<ProviderAnswer>;
			skillAction?(
				action: DesktopSkillAction,
				name?: string,
			): Promise<DesktopSkillAnswer>;
			externalAgents?(): Promise<
				| { ok: true; agents: ExternalAgentState[] }
				| { ok: false; error?: string }
			>;
			externalAgent?(
				action: ExternalAgentAction,
				id: string,
			): Promise<ExternalAgentAnswer>;
			disconnectChannel?(id: string): Promise<KeyAnswer>;
			disconnectTikTokBusiness?(
				mode: TikTokBusinessMode,
				channelId?: string,
				localOnly?: boolean,
			): Promise<KeyAnswer>;
			/** The app menu's "설정…" (Cmd+,); returns the function that stops listening. */
			onOpenSettings?(listener: () => void): () => void;
			/** Tells main whether the settings screen is open, so its Cmd+W closes the screen and not the window (#2110). */
			setSettingsOpen?(open: boolean): void;
			/** Cmd+W while the settings screen is open (#2110); returns the function that stops listening. */
			onCloseSettings?(listener: () => void): () => void;
		};
	}
}

const bridge = () =>
	typeof window === "undefined" ? undefined : window.fishcutDesktop;

/** Only the desktop window host can keep the dashboard and each project in independent windows. */
export const desktopWindows = () => {
	const host = bridge();
	return host?.openEditor && host.showDashboard
		? { openEditor: host.openEditor, showDashboard: host.showDashboard }
		: null;
};

export const REOPEN_EDITOR_EVENT = "fishcut-reopen-editor";
export const REVEAL_ASSISTANT_EVENT = "fishcut-reveal-assistant";

/**
 * Browser children use same-origin events; Electron forwards requests through its preload. `atSeconds` is where the
 * opener asked the editor to go (#2865), when it asked.
 */
export function onEditorReopened(
	callback: (atSeconds: number | undefined) => void,
): () => void {
	const off = bridge()?.onReopenEditor?.((at) => callback(editorSeconds(at)));
	// `detail`, not `instanceof CustomEvent`: the event is made in the dashboard's window
	const receive = (e: Event) =>
		callback(editorSeconds((e as CustomEvent<unknown>).detail));
	window.addEventListener(REOPEN_EDITOR_EVENT, receive);
	return () => {
		off?.();
		window.removeEventListener(REOPEN_EDITOR_EVENT, receive);
	};
}
export function onAssistantRequested(
	callback: (id: string) => void,
): () => void {
	const off = bridge()?.onRevealAssistant?.(callback);
	const receive = (e: Event) => {
		const id = (e as CustomEvent<unknown>).detail;
		if (typeof id === "string") callback(id);
	};
	window.addEventListener(REVEAL_ASSISTANT_EVENT, receive);
	return () => {
		off?.();
		window.removeEventListener(REVEAL_ASSISTANT_EVENT, receive);
	};
}

/** True in the desktop app, where the native folder picker exists. */
export const canPickFolder = (): boolean =>
	typeof bridge()?.pickFolder === "function";

/** The folder the person picks in the native dialog; null when they cancel or there is no desktop shell. */
export async function pickFolder(
	purpose: "project" | "model" = "project",
): Promise<string | null> {
	const pick = bridge()?.pickFolder;
	return pick ? ((await pick(purpose)) ?? null) : null;
}

/** The export dialog's 저장 위치: the folder (canonical) and the one-time grant the export job takes for it. */
export interface PickedExportFolder {
	folder: string;
	grant: string;
}

/** True in the desktop app, where 저장 위치 can be a picked folder (#1164). */
export const canPickExportFolder = (): boolean =>
	typeof bridge()?.pickExportFolder === "function";

/** The picked export folder and its grant; null when they cancel, the daemon refused it, or there is no desktop app. */
export async function pickExportFolder(): Promise<PickedExportFolder | null> {
	const pick = bridge()?.pickExportFolder;
	return pick ? ((await pick()) ?? null) : null;
}

/** A Mac (the desktop shell's platform, else the browser's): shortcuts show as ⌘ ⇧ ⌥ ⌃ symbols. */
export function isMac(): boolean {
	const platform = bridge()?.platform;
	if (platform) return platform === "darwin";
	return (
		typeof navigator !== "undefined" && /^mac/i.test(navigator.platform ?? "")
	);
}

/** True in the desktop app, where an exported file can be shown in Finder. */
export const canShowFile = (): boolean =>
	typeof bridge()?.showFile === "function";

export async function showFile(path: string): Promise<boolean> {
	const show = bridge()?.showFile;
	return show ? show(path) : false;
}

/** The timeline reveals an asset by ID so the native app can resolve its file in the open project. */
export const canShowAsset = (): boolean =>
	typeof bridge()?.showAsset === "function";

export async function showAsset(
	projectId: string,
	assetId: string,
): Promise<boolean> {
	const show = bridge()?.showAsset;
	return show ? show(projectId, assetId) : false;
}

/**
 * True in the desktop app, where a key can be saved and removed: the daemon takes key changes on its socket only, so the
 * window asks the app's main process, which runs the CLI with the value on stdin (apps/desktop/main.cjs).
 */
export const canManageKeys = (): boolean =>
	typeof bridge()?.saveKey === "function" &&
	typeof bridge()?.removeKey === "function";

export async function saveKey(name: string, value: string): Promise<KeyAnswer> {
	const save = bridge()?.saveKey;
	return save ? save(name, value) : { ok: false, error: "no desktop app" };
}

export async function removeKey(name: string): Promise<KeyAnswer> {
	const remove = bridge()?.removeKey;
	return remove ? remove(name) : { ok: false, error: "no desktop app" };
}

/**
 * True in the desktop app, where a Pi provider can be registered and removed: the daemon takes those changes on its
 * socket only (#2464), so the window asks the app's main process, which runs the CLI's `agent providers` commands.
 */
export const canManageProviders = (): boolean =>
	typeof bridge()?.providerSave === "function" &&
	typeof bridge()?.providerRemove === "function";

export async function saveProvider(
	body: Record<string, unknown>,
): Promise<ProviderAnswer> {
	const save = bridge()?.providerSave;
	return save ? save(body) : { ok: false, error: "no desktop app" };
}

export async function removeProvider(id: string): Promise<ProviderAnswer> {
	const remove = bridge()?.providerRemove;
	return remove ? remove(id) : { ok: false, error: "no desktop app" };
}

export const canManageDesktopSkills = (): boolean =>
	typeof bridge()?.skillAction === "function";

export async function desktopSkillAction(
	action: DesktopSkillAction,
	name?: string,
): Promise<DesktopSkillAnswer> {
	const run = bridge()?.skillAction;
	return run ? run(action, name) : { ok: false, error: "no desktop app" };
}

/** True in the desktop app, whose main process runs the bundled CLI's `external-agents` (#2591). */
export const canConnectExternalAgents = (): boolean =>
	typeof bridge()?.externalAgent === "function";

/** The agents as the app's own CLI sees them; undefined where there is no app to ask. */
export async function desktopExternalAgents() {
	const answer = await bridge()?.externalAgents?.();
	if (answer && !answer.ok)
		throw new Error(answer.error ?? "연결 상태를 읽지 못했습니다");
	return answer;
}

export async function changeExternalAgent(
	action: ExternalAgentAction,
	id: string,
): Promise<ExternalAgentAnswer> {
	const run = bridge()?.externalAgent;
	return run ? run(action, id) : { ok: false, error: "no desktop app" };
}

/**
 * True in the desktop app, where a publishing channel can be disconnected from the page: the daemon takes a disconnect on
 * its socket only, so the window asks the app's main process, which runs the CLI's `publish disconnect`.
 */
export const canDisconnect = (): boolean =>
	typeof bridge()?.disconnectChannel === "function";

export async function disconnectChannel(id: string): Promise<KeyAnswer> {
	const run = bridge()?.disconnectChannel;
	return run ? run(id) : { ok: false, error: "no desktop app" };
}

export const canDisconnectTikTokBusiness = () =>
	typeof bridge()?.disconnectTikTokBusiness === "function";

export async function disconnectTikTokBusiness(
	mode: TikTokBusinessMode,
	channelId: string | undefined,
	localOnly: boolean,
): Promise<KeyAnswer> {
	const run = bridge()?.disconnectTikTokBusiness;
	return run
		? run(mode, channelId, localOnly)
		: { ok: false, error: "no desktop app" };
}

/** Runs `listener` when the desktop app menu's "설정…" is chosen; a browser tab has no such menu. Returns the stop. */
export function onDesktopOpenSettings(listener: () => void): () => void {
	const on = bridge()?.onOpenSettings;
	return on ? on(listener) : () => {};
}

/**
 * Tells the desktop app whether this window's settings screen is open (#2110): its File menu takes Cmd+W before the page
 * sees the key, and main asks the page to close the screen instead of the window while this says open. A browser tab has
 * no such menu.
 */
export function reportDesktopSettingsOpen(open: boolean): void {
	bridge()?.setSettingsOpen?.(open);
}

/** Runs `listener` when the desktop app's Cmd+W asks to close the settings screen (#2110). Returns the stop. */
export function onDesktopCloseSettings(listener: () => void): () => void {
	const on = bridge()?.onCloseSettings;
	return on ? on(listener) : () => {};
}

/** Puts text on the clipboard: the async API, else a selected text field and the copy command. */
export async function copyText(text: string): Promise<boolean> {
	try {
		await navigator.clipboard.writeText(text);
		return true;
	} catch {
		const field = document.createElement("textarea");
		field.value = text;
		field.setAttribute("readonly", "");
		field.style.position = "fixed";
		field.style.opacity = "0";
		document.body.append(field);
		field.select();
		try {
			// the clipboard API is refused without focus or permission; the old copy command still works there
			return document.execCommand("copy");
		} catch {
			return false;
		} finally {
			field.remove();
		}
	}
}
