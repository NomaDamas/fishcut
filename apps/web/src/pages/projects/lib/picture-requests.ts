// Asking the daemon for the pictures of cards that have none (glossary 후보 썸네일, #2229). The daemon fetches them
// (yt-dlp names the address, the daemon downloads the one picture and keeps it as a file); the page only says which
// cards are on screen without one, and then shows the same-origin file when it exists. The page never loads a picture
// server's address, so the app's image policy is unchanged.
//
// What is asked: a TikTok or Instagram card that is on screen and has no picture, once. What is not: anything on the
// read-only page of the remote address (the daemon answers an allowed phone alone there, `model/use-phone-pictures.ts`), a
// card the daemon already said it will not fetch (failed lately, no link), and a card of a platform the daemon is leaving
// alone (asked again after its `until`).

import type { DiscoveryCandidateView } from "@fishcut/core/discovery";
import {
	THUMBNAIL_PLATFORM_NAMES,
	THUMBNAIL_REASONS,
} from "@fishcut/core/discovery/thumbnail-fetch";
import { clockText } from "@/shared/lib";
import { cardPicture } from "./discovery-views.ts";

/** The daemon's account of its picture queue (`ThumbnailStatus`, apps/server/src/thumbnail-fetcher.ts). */
export interface ThumbnailsState {
	available: boolean;
	pending: number;
	paused: { platform: "tiktok" | "instagram"; reason: string; until: string }[];
}

/** One card's answer (`ThumbnailItem`). */
export interface PictureItem {
	id: string;
	state: string;
	reason?: string;
	until?: string;
	/** For a card whose picture is a file of the daemon's: the same-origin address of that file. */
	picture?: string;
}
export interface PictureAnswer {
	items: PictureItem[];
	thumbnails?: ThumbnailsState | null;
}

const PLATFORMS: readonly string[] = ["tiktok", "instagram"];

/** A candidate card that is a TikTok or Instagram post, has a link and no picture of any kind. */
export function wantsCandidatePicture(
	c: Pick<
		DiscoveryCandidateView,
		"platform" | "url" | "thumbnail_url" | "preview"
	>,
): boolean {
	return PLATFORMS.includes(c.platform) && !!c.url && cardPicture(c) === null;
}

/** A dataset row card of the same kind: a TikTok or Instagram row whose link names its own post (`saveable`). */
export function wantsRowPicture(row: {
	platform: string;
	picture: string | null;
	saveable: boolean;
}): boolean {
	return (
		PLATFORMS.includes(row.platform) && row.picture === null && row.saveable
	);
}

/** The one line the page says when the daemon is leaving a platform alone, or null when nothing is paused. */
export function pauseLine(
	state: ThumbnailsState | null | undefined,
): string | null {
	const paused = state?.paused ?? [];
	if (paused.length === 0) return null;
	return paused
		.map((p) => {
			const name = THUMBNAIL_PLATFORM_NAMES[p.platform] ?? p.platform;
			const why =
				(THUMBNAIL_REASONS as Record<string, string>)[p.reason] ??
				"거절당했습니다";
			return `${name} 그림 받기를 ${clockText(p.until)}까지 쉽니다. ${why}. 그동안 카드는 미리보기 없음으로 보입니다.`;
		})
		.join(" ");
}

export interface Requester {
	/** A card with no picture is on screen. Asking again for the same card is a no-op. */
	ask(id: string): void;
	stop(): void;
}

/**
 * Batches the cards that came on screen into one request, and while some answered "queued" asks about them again every
 * few seconds (the request is safe to repeat) until the daemon says stored or gives up. The answers go to `onAnswer`.
 */
export function createRequester(options: {
	send(ids: string[]): Promise<PictureAnswer>;
	onAnswer(answer: PictureAnswer): void;
	/** Wait that gathers cards of one scroll into one request (default 400 ms). */
	delayMs?: number;
	/** How often cards that are still queued are asked about (default 3 s). */
	pollMs?: number;
	/** The most cards in one request (default 20). */
	batch?: number;
	now?: () => number;
}): Requester {
	const delayMs = options.delayMs ?? 400;
	const pollMs = options.pollMs ?? 3000;
	const batch = options.batch ?? 20;
	const now = options.now ?? Date.now;
	/** Card -> epoch ms before which it is not asked again (Infinity: not in this visit). */
	const settled = new Map<string, number>();
	const waiting = new Set<string>();
	const buffer: string[] = [];
	let askTimer: ReturnType<typeof setTimeout> | undefined;
	let pollTimer: ReturnType<typeof setInterval> | undefined;
	let stopped = false;

	const take = (items: PictureItem[]) => {
		for (const item of items) {
			if (item.state === "queued") {
				// behind the others that wait: when they are more than a batch, each has its turn
				waiting.delete(item.id);
				waiting.add(item.id);
				settled.set(item.id, Number.POSITIVE_INFINITY);
				continue;
			}
			waiting.delete(item.id);
			if (item.state === "paused")
				settled.set(item.id, Date.parse(item.until ?? "") || now() + 3_600_000);
			else if (item.state === "queue_full")
				settled.set(item.id, now() + 30_000);
			else settled.set(item.id, Number.POSITIVE_INFINITY);
		}
		if (waiting.size === 0 && pollTimer) {
			clearInterval(pollTimer);
			pollTimer = undefined;
		}
	};
	const send = (ids: string[]) =>
		options
			.send(ids)
			.then((answer) => {
				if (stopped) return;
				take(answer.items);
				options.onAnswer(answer);
				if (waiting.size > 0 && !pollTimer)
					pollTimer = setInterval(() => {
						const again = [...waiting].slice(0, batch);
						if (again.length > 0) void send(again);
					}, pollMs);
			})
			.catch(() => {
				// the daemon did not answer: these cards may be asked again, and nothing is shown
				for (const id of ids) {
					settled.delete(id);
					waiting.delete(id);
				}
			});
	const flush = () => {
		askTimer = undefined;
		const ids = buffer.splice(0, batch);
		if (ids.length > 0) void send(ids);
		if (buffer.length > 0) askTimer = setTimeout(flush, delayMs);
	};
	return {
		ask(id) {
			if (stopped) return;
			if ((settled.get(id) ?? 0) > now()) return;
			settled.set(id, Number.POSITIVE_INFINITY);
			buffer.push(id);
			if (!askTimer) askTimer = setTimeout(flush, delayMs);
		},
		stop() {
			stopped = true;
			if (askTimer) clearTimeout(askTimer);
			if (pollTimer) clearInterval(pollTimer);
		},
	};
}
