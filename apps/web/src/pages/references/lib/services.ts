// The services 레퍼런스 찾기 shows, with their marks, and the profile link a creator's name gives.

import type { ShelfPlatform } from "@fishcut/core/discovery/shelf";
import { SHELF_PLATFORM_NAMES } from "@fishcut/core/discovery/shelf";

export const serviceTitle = (platform: ShelfPlatform | null): string =>
	platform ? SHELF_PLATFORM_NAMES[platform] : "링크";

/**
 * The profile a creator's name stands for, where the name is the account's: an Instagram or TikTok username. A YouTube
 * channel is told by its id, which a post does not carry.
 */
export function profileLink(
	platform: ShelfPlatform | null,
	creator: string,
): string | undefined {
	const name = creator.replace(/^@/, "");
	if (!/^[A-Za-z0-9._]{1,30}$/.test(name)) return undefined;
	if (platform === "instagram") return `https://www.instagram.com/${name}/`;
	if (platform === "tiktok") return `https://www.tiktok.com/@${name}`;
	return undefined;
}
