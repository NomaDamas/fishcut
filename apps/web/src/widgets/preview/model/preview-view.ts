// 보기 (#2499): the 플랫폼 화면 the Mac editor lays over its preview, with its 여백, and the view's keys. One state for
// the head's 보기 menu, the keys and the picture. It is this device's (view-settings), apart from the phone's own
// choice (PlatformView), and never part of the document, the history or an export. The lines on the picture are the
// document's, and how this device shows them is features/guides' (#2595).
import type { SafeZonePlatform } from "@fishcut/core/templates/safe-zones";
import { readViewSetting, Store, writeViewSetting } from "@/shared/lib";

export const PREVIEW_VIEW_KEY = "fishcut.preview-view";

const APP_IDS = [
	"tiktok",
	"instagram",
	"youtube",
] as const satisfies readonly SafeZonePlatform[];

export interface PreviewView {
	/** The 플랫폼 화면 over the picture; null is 영상만. */
	readonly app: SafeZonePlatform | null;
	/** What the key brings back: the last app picked. */
	readonly lastApp: SafeZonePlatform;
	/** 여백 was asked for; it shows only with an app over a 9:16 picture. */
	readonly zone: boolean;
}

/** The saved text read back; anything missing or unknown is the first choice (영상만). */
export function parsePreviewView(saved: string | null): PreviewView {
	let value: { [key in keyof PreviewView]?: unknown } = {};
	try {
		const read: unknown = JSON.parse(saved ?? "");
		if (read && typeof read === "object") value = read;
	} catch {
		// nothing saved, or not ours
	}
	const app = (x: unknown) => APP_IDS.find((id) => id === x);
	return {
		app: app(value.app) ?? null,
		lastApp: app(value.lastApp) ?? "tiktok",
		zone: value.zone === true,
	};
}

export const previewView = new Store<PreviewView>(
	parsePreviewView(readViewSetting(PREVIEW_VIEW_KEY)),
);

function change(next: Partial<PreviewView>): void {
	previewView.set((now) => ({ ...now, ...next }));
	writeViewSetting(PREVIEW_VIEW_KEY, JSON.stringify(previewView.get()));
}

export function choosePreviewApp(app: SafeZonePlatform | null): void {
	change(app ? { app, lastApp: app } : { app });
}

export function togglePreviewZone(): void {
	change({ zone: !previewView.get().zone });
}

/** ⌘;: the app off, then back to the last one picked. */
export function togglePreviewApp(): void {
	const now = previewView.get();
	choosePreviewApp(now.app ? null : now.lastApp);
}

export interface PreviewKeyEvent {
	readonly code: string;
	readonly metaKey: boolean;
	readonly ctrlKey: boolean;
	readonly altKey: boolean;
	readonly shiftKey: boolean;
}

/** The view key this press is, by the physical key (`code`), so it works while a Korean layout is on. */
export function previewKeyOf(
	e: PreviewKeyEvent,
): "app" | "grid" | "ruler" | null {
	const mod = e.metaKey || e.ctrlKey;
	if (e.code === "KeyR" && e.shiftKey && !mod && !e.altKey) return "ruler";
	if (!mod || e.altKey || e.shiftKey) return null;
	if (e.code === "Semicolon") return "app";
	return e.code === "Quote" ? "grid" : null;
}
