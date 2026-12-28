// The settings screen covers the window over the work route (#2110). The settings parameter after the page's hash
// remembers its section.
import { useSyncExternalStore } from "react";

/** The groups of the section list, in the sidebar's order. */
export const SETTINGS_GROUPS = [
	{ id: "general", label: "기본" },
	{ id: "ai", label: "AI" },
	{ id: "media", label: "미디어와 게시" },
	{ id: "app", label: "앱" },
] as const;

/** The sections in the list's order; the first one is where the settings open. `words` are what else 설정 찾기 finds it by. */
export const SETTINGS_SECTIONS = [
	{
		id: "appearance",
		label: "화면",
		group: "general",
		words: "테마 밝은 화면 어두운 화면 다크 모드 라이트 모드",
	},
	{
		id: "shortcuts",
		label: "단축키",
		group: "general",
		words: "키보드 자르기 실행 취소 재생",
	},
	{
		id: "phone",
		label: "휴대폰 연결",
		group: "general",
		words: "QR 코드 Wi-Fi Tailscale tailnet 기기 원격 모바일",
	},
	{
		id: "providers",
		label: "모델과 연결",
		group: "ai",
		words:
			"AI 작업실 기본 모델 추론 강도 서비스 연결 구독 요금제 공급자 Pi Claude Code Anthropic OpenAI ChatGPT Codex GitHub Copilot Grok xAI Kimi Meta Muse Gemini OpenRouter DeepSeek Mistral Ollama LM Studio 로컬 모델 서버",
	},
	{
		id: "agents",
		label: "외부 에이전트 연결",
		group: "ai",
		words:
			"Claude Code Codex Cursor Gemini CLI Antigravity Grok Copilot OpenCode 터미널 프롬프트",
	},
	{
		id: "keys",
		label: "API 키",
		group: "ai",
		words:
			"Typecast ElevenLabs Inworld OpenRouter Gemini GIPHY 나레이션 이미지 키체인 연결 확인",
	},
	{
		id: "skills",
		label: "스킬",
		group: "ai",
		words: "화면 틀 대본 스타일 템플릿 설치",
	},
	{
		id: "sounds",
		label: "무료 소리",
		group: "media",
		words: "음악 효과음 Openverse Freesound Coverr Mixkit",
	},
	{
		id: "pictures",
		label: "무료 사진, 영상",
		group: "media",
		words: "이미지 Pexels Pixabay NASA Wikimedia Openverse Coverr",
	},
	{
		id: "publishing",
		label: "게시",
		group: "media",
		words:
			"채널 계정 YouTube Instagram TikTok 유튜브 인스타그램 틱톡 앱 클라이언트 게시 기록",
	},
	{
		id: "about",
		label: "정보와 개인정보",
		group: "app",
		words: "개인정보 처리방침 이용약관 문의",
	},
] as const;

export type SettingsSection = (typeof SETTINGS_SECTIONS)[number]["id"];

/** One line to compare: no spaces, one case, composed Hangul (a Mac file name or a paste can hold loose jamo). */
const plain = (text: string) =>
	text.normalize("NFC").toLowerCase().replace(/\s+/g, "");

/** The sections 설정 찾기 leaves in the list: the section's name, its group's or one of its words holds what was typed. */
export function findSettings<
	T extends { label: string; group: string; words: string },
>(sections: readonly T[], query: string): T[] {
	const term = plain(query);
	return sections.filter((s) => {
		const group = SETTINGS_GROUPS.find((g) => g.id === s.group)?.label ?? "";
		return plain(`${s.label} ${group} ${s.words}`).includes(term);
	});
}

/** The page came from this Mac's loopback port, not the remote address (Tailscale) or a phone port. */
export function onThisMac(location: Pick<Location, "hostname">) {
	return ["127.0.0.1", "localhost", "[::1]"].includes(location.hostname);
}

/**
 * The page came to the remote address (Tailscale, #2135). The daemon serves the workspace page only on its loopback port
 * and on that address (its Host check); a phone has its own pages (`/mobile/`, `/phone/`), which also have a
 * non-loopback address, so a caller that must tell them apart looks at the page (`pairedWorkspace`). Funnel is not told
 * apart here: the AI 작업실 asks the daemon whether this device may use it (`GET /api/tailnet/device`, #2155) and shows
 * the answer.
 */
export function onRemoteAddress(location: Pick<Location, "hostname">) {
	return !onThisMac(location);
}

export function canManagePhones(
	location: Pick<Location, "hostname" | "pathname">,
) {
	return location.pathname === "/" && onThisMac(location);
}

const PARAM = "settings";
const OLD_PAGE = /^#\/settings(?:\/([a-z]+))?$/;

const sectionOf = (id: string | null | undefined): SettingsSection =>
	SETTINGS_SECTIONS.find((s) => s.id === id)?.id ?? SETTINGS_SECTIONS[0].id;

/** The page part of a hash, without the settings parameter (the older settings page address is the start screen). */
export function pageHash(hash: string): string {
	if (OLD_PAGE.test(hash)) return "#/";
	const q = hash.indexOf("?");
	return q === -1 ? hash : hash.slice(0, q);
}

/** The open section of the settings screen in a hash, or null when it is closed. An unknown id opens the first. */
export function settingsOf(hash: string): SettingsSection | null {
	const old = OLD_PAGE.exec(hash);
	if (old) return sectionOf(old[1]);
	const q = hash.indexOf("?");
	if (q === -1) return null;
	const params = new URLSearchParams(hash.slice(q + 1));
	return params.has(PARAM) ? sectionOf(params.get(PARAM)) : null;
}

/** The hash with the settings screen open on `section` over the page of `hash`. */
export function settingsHash(hash: string, section: SettingsSection): string {
	return `${pageHash(hash) || "#/"}?${PARAM}=${section}`;
}

const subscribe = (cb: () => void) => {
	window.addEventListener("hashchange", cb);
	return () => window.removeEventListener("hashchange", cb);
};

export function useWorkspaceHash(): string {
	return useSyncExternalStore(subscribe, () => location.hash);
}

export function useSettingsSection(): SettingsSection | null {
	return settingsOf(useWorkspaceHash());
}

let last: SettingsSection = SETTINGS_SECTIONS[0].id;
function writeSettingsHash(hash: string, push = false) {
	const oldURL = location.href;
	const state = push
		? { ...history.state, fishcutSettingsBase: pageHash(location.hash) || "#/" }
		: history.state;
	if (push) history.pushState(state, "", hash);
	else history.replaceState(state, "", hash);
	window.dispatchEvent(
		new HashChangeEvent("hashchange", { oldURL, newURL: location.href }),
	);
}

/** The one thing of a section the settings can open on: a skill of 스킬, a key of API 키. */
const SECTION_ITEM: { readonly [section in SettingsSection]?: string } = {
	skills: "skill",
	keys: "key",
};

/** Open the settings screen, retaining its current section unless a specific one was requested. */
export function openSettings(section?: SettingsSection, item?: string): void {
	const open = settingsOf(location.hash);
	last = section ?? open ?? last;
	const param = SECTION_ITEM[last];
	const target =
		settingsHash(location.hash, last) +
		(param && item ? `&${new URLSearchParams({ [param]: item })}` : "");
	if (location.hash !== target) writeSettingsHash(target, !open);
}

export function openSkillSettings(name: string): void {
	openSettings("skills", name);
}

/** What the open settings were asked to show inside `section`, or undefined. */
export function settingsItem(
	hash: string,
	section: SettingsSection,
): string | undefined {
	const param = SECTION_ITEM[section];
	if (!param || settingsOf(hash) !== section) return undefined;
	return (
		new URLSearchParams(hash.slice(hash.indexOf("?") + 1)).get(param) ||
		undefined
	);
}

export function useSettingsItem(section: SettingsSection): string | undefined {
	return settingsItem(useWorkspaceHash(), section);
}

export function showSettingsSection(section: SettingsSection): void {
	openSettings(section);
}

export function closeSettings(): void {
	const section = settingsOf(location.hash);
	if (!section) return;
	last = section;
	const work = pageHash(location.hash) || "#/";
	if (history.state?.fishcutSettingsBase === work) history.back();
	else writeSettingsHash(work);
}

/**
 * A dialog layer that is open: the shared Dialog's native <dialog> once shown, a dialog that says it is modal, an open
 * Base UI popup (the shared Popover and the model picker render `role="dialog"` with `data-open`, not modal), or the
 * menu of a row (ContextMenu; it is in the page only while it is open).
 */
export const OPEN_DIALOG =
	'dialog[open], [role="dialog"][aria-modal="true"], [role="alertdialog"][aria-modal="true"], [role="dialog"][data-open], [role="menu"]';

/**
 * The desktop app's Cmd+W while the settings screen is open (#2110). Esc leaves a dialog's own Escape to the dialog;
 * Cmd+W keeps that guard: if a dialog is open, the top one gets an Escape (the same close its owner runs for the key)
 * and the screen under it stays, even when the dialog ignores the key. Only with no dialog open does the screen close.
 * A field with the focus does not stop it: typing in a field may still close the screen.
 */
export function closeSettingsOrDialog(): void {
	// only a dialog that is on screen counts: the work pane is hidden under the screen, and a layer left in it is not
	const open = [...document.querySelectorAll<HTMLElement>(OPEN_DIALOG)].filter(
		(dialog) => dialog.getClientRects().length > 0,
	);
	const top = open.at(-1);
	if (!top) {
		closeSettings();
		return;
	}
	top.dispatchEvent(
		new KeyboardEvent("keydown", {
			key: "Escape",
			code: "Escape",
			bubbles: true,
			cancelable: true,
		}),
	);
}

/** Cmd+, (Ctrl+, elsewhere) opens the settings, the way a Mac app's settings open. */
export function isSettingsShortcut(e: KeyboardEvent): boolean {
	return (e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key === ",";
}
