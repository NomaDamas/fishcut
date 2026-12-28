import {
	BUNDLED_TEMPLATES,
	type Frame,
	findFrame,
} from "@fishcut/core/templates";
import { useSyncExternalStore } from "react";
import { canManageDesktopSkills, desktopSkillAction } from "../lib/desktop.ts";
import { errorMessage } from "../lib/error-message.ts";
import { onThisMac } from "../lib/settings-nav.ts";
import { daemon, type SkillManagement, type SkillSummary } from "./daemon.ts";

export type { SkillDetail, SkillManagement, SkillSummary } from "./daemon.ts";
export { canManageDesktopSkills };
export const canViewSkills = () =>
	typeof location !== "undefined" &&
	location.pathname === "/" &&
	onThisMac(location);

/**
 * The frame a skill brings. A skill that is turned off is not in the template catalog (#2491), so a default skill's frame
 * comes from the app's own copy: its row keeps its name, summary and poster (#2500).
 */
export function skillFrame(
	skill: Pick<SkillSummary, "frame" | "bundled">,
): Frame | undefined {
	if (!skill.frame) return undefined;
	return (
		findFrame(skill.frame) ??
		(skill.bundled
			? BUNDLED_TEMPLATES.frames.find((frame) => frame.id === skill.frame)
			: undefined)
	);
}

export function skillLabel(skill: SkillSummary) {
	return skillFrame(skill)?.label || skill.name;
}

// The generated description introduces the template to the model in English.
// Show its localized summary in the app and keep custom instructions intact.
export function skillDescription(skill: SkillSummary) {
	const summary = skill.bundled && skillFrame(skill)?.summary;
	return summary && skill.description.endsWith(summary)
		? summary
		: skill.description;
}

export const getSkillManagement = daemon.skillManagement;
export const getSkillDetail = daemon.skillDetail;
export const SKILLS_CHANGED = "fishcut:skills-changed";
/** The installed skills are not the ones this window read: the skill list and the templates are both read again. */
export const skillsChanged = () =>
	window.dispatchEvent(new Event(SKILLS_CHANGED));

export async function manageSkill(
	...args: Parameters<typeof desktopSkillAction>
) {
	if (!canViewSkills() || !canManageDesktopSkills())
		return { ok: false, error: "이 Mac의 Fishcut 앱에서 스킬을 관리하세요." };
	const result = await desktopSkillAction(...args);
	if (result.ok && !result.canceled && args[0] !== "open") skillsChanged();
	return result;
}

// The start screen and both prompt composers share one catalog per window.
// Only subscribe while a local skill surface is mounted.
type Catalog = SkillManagement & {
	loading: boolean;
	/** The daemon's list was read on this window and is the one shown: false before the first read and after a failed one. */
	loaded: boolean;
	error?: string;
	refresh: () => void;
};
const empty: Catalog = {
	skills: [],
	diagnostics: [],
	loading: false,
	loaded: false,
	refresh,
};
let current = empty;
let pending: AbortController | undefined;
const listeners = new Set<() => void>();
function publish(next: Catalog) {
	current = next;
	for (const notify of listeners) notify();
}
function refresh() {
	if (!canViewSkills() || !listeners.size) return;
	pending?.abort();
	pending = new AbortController();
	const { signal } = pending;
	publish({ ...current, loading: true });
	void getSkillManagement(signal).then(
		(data) => {
			if (signal.aborted) return;
			if (!Array.isArray(data?.skills) || !Array.isArray(data.diagnostics)) {
				publish({ ...empty, error: "스킬 목록을 읽지 못했습니다." });
				return;
			}
			publish({ ...data, loading: false, loaded: true, refresh });
		},
		(reason) => {
			if (!signal.aborted) publish({ ...empty, error: errorMessage(reason) });
		},
	);
}
function visible() {
	if (!document.hidden) refresh();
}
function subscribe(notify: () => void) {
	if (!canViewSkills()) return () => {};
	listeners.add(notify);
	if (listeners.size === 1) {
		window.addEventListener("focus", visible);
		window.addEventListener(SKILLS_CHANGED, refresh);
		document.addEventListener("visibilitychange", visible);
		refresh();
	}
	return () => {
		listeners.delete(notify);
		if (!listeners.size) {
			pending?.abort();
			current = empty;
			window.removeEventListener("focus", visible);
			window.removeEventListener(SKILLS_CHANGED, refresh);
			document.removeEventListener("visibilitychange", visible);
		}
	};
}
export function useSkillCatalog(): Catalog {
	return useSyncExternalStore(
		subscribe,
		() => current,
		() => empty,
	);
}
