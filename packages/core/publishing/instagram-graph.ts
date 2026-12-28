/** Graph codes that mean "too many calls" (Graph API error handling: 4, 17, 32, 341, 613; Instagram: 80002). */
export const BUSINESS_DISCOVERY_RATE = new Set([4, 17, 32, 341, 613, 80002]);
/** Graph code 10 indicates permission denied, and 200 to 299 mean a permission error of one permission. */
export const isPermissionCode = (g: number | undefined): g is number =>
	g !== undefined && (g === 10 || (g >= 200 && g <= 299));

export const INSTAGRAM_ID = /^\d{1,30}$/;
export const COMMENT_MAX_CHARS = 2200;
export type InstagramRequest = (
	path: string,
	params: Record<string, string>,
	method?: "GET" | "POST" | "DELETE",
) => Promise<Record<string, unknown>>;
