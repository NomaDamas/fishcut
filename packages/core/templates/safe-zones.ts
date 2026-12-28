// The platform safe zones of safe-zones.json for a screen that draws them (the 플랫폼 화면 on a phone, #2283, and in the
// Mac editor's preview, #2499). The same rule as safe_area.py: the community margins, and only a 9:16 picture has a
// zone. No number is written here.
import zones from "./safe-zones.json" with { type: "json" };

export type SafeZonePlatform = keyof typeof zones.community.platforms;

/** The parts of the picture's width (left, right) and height (top, bottom) an app's controls may cover, each 0..1. */
export interface SafeZoneInsets {
	readonly top: number;
	readonly right: number;
	readonly bottom: number;
	readonly left: number;
}

export function safeZoneInsets(platform: SafeZonePlatform): SafeZoneInsets {
	const { margins } = zones.community.platforms[platform];
	const { width, height } = zones.canvas;
	return {
		top: margins.top / height,
		right: margins.right / width,
		bottom: margins.bottom / height,
		left: margins.left / width,
	};
}

/** Whether a picture of this size has a safe zone: 9:16 within the file's tolerance. */
export function hasSafeZone(width: number, height: number): boolean {
	if (width <= 0 || height <= 0) return false;
	const expected = zones.canvas.height / zones.canvas.width;
	return (
		Math.abs(height / width - expected) <=
		expected * zones.canvas.aspectTolerance
	);
}

/** Where the numbers come from; a screen that shows a zone shows this with it (CC BY 4.0). */
export function safeZoneSource(platform: SafeZonePlatform) {
	const { sourceTitle, licenseUrl, notice, publishedAt } = zones.community;
	return {
		title: sourceTitle,
		url: zones.community.platforms[platform].sourceUrl,
		licenseUrl,
		notice,
		publishedAt,
	};
}
