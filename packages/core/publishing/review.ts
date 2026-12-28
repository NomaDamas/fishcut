// What a publish sends, written out for the person to read, and the hash that says "this exact thing" (glossary 게시: the
// person approves a review, and only the same review's hash starts the upload). The hash covers the channel and its
// account, the file's name, size and sha256, and every word and setting that goes out, so a changed word, file or
// setting needs a new approval.
import { createHash } from "node:crypto";
import { canonicalJson, type Json } from "../kernel/index.ts";
import { withCredits } from "./credits.ts";
import { DRIVE_FOLDER_NAME } from "./drive.ts";
import { INSTAGRAM_DIRECT_MAX_SECONDS } from "./instagram.ts";
import {
	type InstagramReelOptions,
	instagramReviewLines,
} from "./instagram-options.ts";
import { type PinnedResolved, pinnedLines, resolvePinned } from "./pinned.ts";
import { youtubePublishAt } from "./schedule.ts";
import {
	type TikTokCreatorInfo,
	type TikTokPostOptions,
	tikTokProblems,
	tikTokReviewLines,
} from "./tiktok.ts";
import {
	type Channel,
	type PinnedTemplate,
	type Platform,
	PRIVACY,
	type Privacy,
	type PublishCopy,
} from "./types.ts";

export const TITLE_MAX = 100;
export const CAPTION_MAX = 2200;
/** Instagram's caption limits besides its length (Meta's IG User Media reference, `caption`: 30 hashtags, 20 @ tags). */
export const INSTAGRAM_HASHTAG_MAX = 30;
export const INSTAGRAM_MENTION_MAX = 20;

/** The hashtags (`#word`) and @ tags (`@name`) in a caption. A tag starts the text or follows a non-word character, so an
 *  email address or `a#b` is not counted. */
export function captionTags(caption: string): {
	readonly hashtags: number;
	readonly mentions: number;
} {
	const count = (re: RegExp) => [...caption.matchAll(re)].length;
	return {
		hashtags: count(/(?<![\p{L}\p{N}_])#[\p{L}\p{N}_]+/gu),
		mentions: count(/(?<![\p{L}\p{N}_.])@[\p{L}\p{N}_.]+/gu),
	};
}

export interface PublishRequest {
	readonly channel: Channel;
	readonly copy: PublishCopy;
	readonly privacy: Privacy;
	/** YouTube's declarations: shown in the review, never assumed silently. */
	readonly madeForKids: boolean;
	readonly containsSyntheticMedia: boolean;
	readonly publishAt?: string;
	/** TikTok: an inbox draft, or a Direct Post with settings the person picked. */
	readonly tiktok?: TikTokPostOptions;
	readonly instagram?: InstagramReelOptions;
	/** Instagram's and TikTok's AI label. */
	readonly isAiGenerated?: boolean;
	/** 출처 표기 the description must carry (CC BY files the video uses, credits.ts); appended when missing. */
	readonly credits?: readonly string[];
	/**
	 * The video document's language (`languageOfDocument`: its `language`, else its script style's, else Korean; #1726):
	 * the header of a new 출처 list follows it (credits.ts `creditWords`). Unset: Korean. It is not a separate input of the
	 * approval hash; the words it changes are.
	 */
	readonly language?: string;
	/**
	 * The saved pinned comment templates (glossary 고정 댓글 템플릿), for the channel's pinned comment (`pinnedOf`). Unset:
	 * none, so a copy that names a template has a problem. Neither the templates nor the resolved words are an input of the
	 * approval hash: a pinned comment is never sent (the services cannot pin a comment through their APIs; the person posts
	 * and pins it by hand), the same as the copy's own `pinnedComment`, which was never in the hash either.
	 */
	readonly pinnedTemplates?: readonly PinnedTemplate[];
}

export interface FileInfo {
	readonly name: string;
	readonly bytes: number;
	readonly sha256: string;
	/** The video's length in seconds (the pinned ffprobe, publisher.ts); undefined when it could not be read. */
	readonly durationSeconds?: number;
}

/**
 * How an Instagram reel reaches Instagram (#1591): `drive` puts the file in the person's Google Drive 게시 폴더, shares it
 * by link and gives Instagram its address (`video_url`); `direct` sends the bytes to Instagram's upload endpoint. Other
 * services have none (null).
 */
export type Delivery = "drive" | "direct";

export interface ReviewOptions {
	/** Google Drive is connected: an Instagram reel goes by `drive`. */
	readonly drive?: boolean;
	readonly now?: number;
	readonly creator?: TikTokCreatorInfo;
}

export const deliveryOf = (
	platform: Platform,
	options: ReviewOptions = {},
): Delivery | null =>
	platform === "instagram" ? (options.drive ? "drive" : "direct") : null;

const seconds = (n: number) => `${Math.round(n * 10) / 10} s`;

/** How many characters of the title, description and caption the review writes out; the hash covers all of them. */
const SHOWN_CHARS = 200;
/** What a line of a block is indented by (the panel keeps the spaces of the lines that start with one). */
const BLOCK_INDENT = "  ";

const cut = (text: string): string => {
	const chars = [...text];
	return chars.length > SHOWN_CHARS
		? `${chars.slice(0, SHOWN_CHARS).join("")}...`
		: text;
};

/**
 * `name: text` as review lines. Text with a line break is a block: `name:`, then each of its lines indented, one review
 * line each. The person reads the line breaks the service gets, and a line of the words (`approval: ...`, `privacy:
 * public`) can never pass for a line of the review.
 */
function field(name: string, text: string): string[] {
	const rows = text.split(/\r\n|\r|\n/);
	return rows.length === 1
		? [`${name}: ${text}`]
		: [`${name}:`, ...rows.map((row) => `${BLOCK_INDENT}${row}`)];
}

/** TikTok: an inbox draft unless the person asked for a Direct Post. */
const tiktokOf = (request: PublishRequest) =>
	request.tiktok ?? { mode: "inbox" as const };

/** The words that go out, after the service's own overrides. */
export interface Composed {
	readonly platform: Platform;
	readonly title: string;
	readonly description: string;
	readonly tags: readonly string[];
	/** Instagram and TikTok take one caption made of the title and description. */
	readonly caption: string;
}

export function compose(request: PublishRequest): Composed {
	const { channel, copy } = request;
	const own = copy.overrides?.[channel.platform] ?? {};
	const title = (own.title || copy.title).trim();
	const description = [
		withCredits(
			own.description || copy.description,
			request.credits ?? [],
			request.language,
		),
		channel.defaults?.description,
	]
		.filter((s): s is string => Boolean(s?.trim()))
		.join("\n\n");
	const tags = [
		...new Set([...(own.tags ?? copy.tags), ...(channel.defaults?.tags ?? [])]),
	];
	return {
		platform: channel.platform,
		title,
		description,
		tags,
		caption: [title, description].filter(Boolean).join("\n\n"),
	};
}

/** The pinned comment the person posts for this channel (#1867): from the video's own words, the channel's, or a template. */
export function pinnedOf(request: PublishRequest): PinnedResolved {
	return resolvePinned({
		copy: request.copy,
		channel: request.channel,
		templates: request.pinnedTemplates ?? [],
	});
}

/** What is wrong with the request, in words; an empty list means it may be reviewed. */
export function problems(
	request: PublishRequest,
	file: FileInfo,
	options: ReviewOptions = {},
): string[] {
	const out: string[] = [];
	const c = compose(request);
	const p = request.channel.platform;
	if (!c.title) out.push("the title is empty");
	if (!PRIVACY.includes(request.privacy))
		out.push(`privacy must be one of ${PRIVACY.join(", ")}`);
	if (file.bytes <= 0) out.push("the file is empty");
	if (p === "youtube") {
		if ([...c.title].length > TITLE_MAX)
			out.push(`the YouTube title is over ${TITLE_MAX} characters`);
		if (/[<>]/.test(c.title + c.description + c.tags.join("")))
			out.push(
				"YouTube does not take < or > in the title, description or tags",
			);
		if (new TextEncoder().encode(c.description).byteLength > 5000)
			out.push("the YouTube description is over 5000 bytes");
		if (c.tags.join(",").length > 500)
			out.push("the YouTube tags are over 500 characters");
		if (request.publishAt !== undefined) {
			try {
				youtubePublishAt(request.publishAt, options.now);
			} catch (error) {
				out.push((error as Error).message);
			}
		}
		if (request.publishAt && request.privacy !== "private")
			out.push("a scheduled YouTube video must be private until it goes out");
	} else {
		if ([...c.caption].length > CAPTION_MAX)
			out.push(`the caption is over ${CAPTION_MAX} characters`);
		if (p === "instagram") {
			const { hashtags, mentions } = captionTags(c.caption);
			if (hashtags > INSTAGRAM_HASHTAG_MAX)
				out.push(
					`the Instagram caption has ${hashtags} hashtags; Instagram takes ${INSTAGRAM_HASHTAG_MAX} at most`,
				);
			if (mentions > INSTAGRAM_MENTION_MAX)
				out.push(
					`the Instagram caption has ${mentions} @ tags; Instagram takes ${INSTAGRAM_MENTION_MAX} at most`,
				);
		}
		if (request.publishAt !== undefined)
			out.push(`${p} takes no schedule here`);
	}
	// An unknown length (no ffprobe, an unreadable file) is not a problem: the service still decides.
	if (
		deliveryOf(p, options) === "direct" &&
		file.durationSeconds !== undefined &&
		file.durationSeconds > INSTAGRAM_DIRECT_MAX_SECONDS
	)
		out.push(
			`the video is ${seconds(file.durationSeconds)} long: Instagram's API refuses reels over about ${INSTAGRAM_DIRECT_MAX_SECONDS} s on direct upload; connect Google Drive (\`publish connect drive\`) and it is sent as a link instead (#1591)`,
		);
	if (p === "tiktok")
		out.push(
			...tikTokProblems(
				tiktokOf(request),
				file.durationSeconds,
				options.creator,
			),
		);
	if (request.instagram && p !== "instagram")
		out.push("Instagram settings require an Instagram channel");
	if (
		request.instagram?.thumb_offset !== undefined &&
		file.durationSeconds !== undefined &&
		request.instagram.thumb_offset >= file.durationSeconds * 1000
	)
		out.push("thumb_offset must be inside the video");
	// a pinned comment is not sent, but a template that cannot be resolved stays a problem: it is never silently dropped
	out.push(...pinnedOf(request).problems);
	return out;
}

/** The category a YouTube upload gets when the channel's settings name none (22 is "People & Blogs"). */
export const YOUTUBE_DEFAULT_CATEGORY = "22";

/** The category that is sent for a YouTube upload: the channel's own (`publish defaults`), else the default one. */
export function youtubeCategory(channel: Pick<Channel, "defaults">): string {
	return channel.defaults?.categoryId ?? YOUTUBE_DEFAULT_CATEGORY;
}

export interface Review {
	/** Instagram: how the reel would be sent (null for the other services). */
	readonly delivery: Delivery | null;
	readonly lines: readonly string[];
	/** The approval: pass it to the upload. */
	readonly hash: string;
	readonly problems: readonly string[];
	/** The comment the person posts and pins by hand for this channel (#1867); not part of what is sent or of `hash`. */
	readonly pinned: PinnedResolved;
}

/**
 * The privacy line says what the service gets, not the request's `privacy` where the service does not take it: Instagram
 * reels are always public (no private or scheduled reels), a TikTok Direct Post sends its own level and an inbox draft
 * sends none (the person picks it in the TikTok app).
 */
function privacyLine(request: PublishRequest): string {
	const platform = request.channel.platform;
	if (platform === "instagram")
		return request.instagram?.trial_params
			? "privacy: public (Instagram trial, initially shown to non-followers)"
			: "privacy: public (Instagram has no private or scheduled reels)";
	if (platform === "tiktok") {
		const t = tiktokOf(request);
		return t.mode === "direct"
			? `privacy: ${t.settings.privacyLevel ?? "(none picked)"}`
			: "privacy: not set here (an inbox draft is posted from the TikTok app, where the person picks it)";
	}
	return `privacy: ${request.privacy}`;
}

/**
 * The privacy a publish record keeps (`PublishRecord.privacy`, #1695): what the service got, not the request's `privacy`
 * where the service does not take it. The metrics totals count only public posts, so a record that says `private` for a
 * reel that went out public would drop it from them. An inbox draft is not public until the person posts it from the
 * TikTok app, so its record says `private`; a Direct Post is `public` only at `PUBLIC_TO_EVERYONE`.
 */
export function sentPrivacy(request: PublishRequest): Privacy {
	const platform = request.channel.platform;
	if (platform === "instagram") return "public";
	if (platform === "tiktok") {
		const t = tiktokOf(request);
		return t.mode === "direct" &&
			t.settings.privacyLevel === "PUBLIC_TO_EVERYONE"
			? "public"
			: "private";
	}
	return request.privacy;
}

/**
 * The AI label (`isAiGenerated`, an input of the approval hash) where it is sent: Instagram's `is_ai_generated` and a
 * TikTok Direct Post's `is_aigc`. An inbox draft and YouTube take no such field, so the line says it is not sent and what
 * to do instead (YouTube has its own `containsSyntheticMedia`, a line of its own); YouTube shows the line only when the
 * label was asked for.
 */
function aiLines(request: PublishRequest): string[] {
	const asked = request.isAiGenerated === true;
	const platform = request.channel.platform;
	if (
		platform === "instagram" ||
		(platform === "tiktok" && tiktokOf(request).mode === "direct")
	)
		return [`ai generated: ${asked ? "yes" : "no"}`];
	const because = asked ? "asked yes, but " : "";
	if (platform === "tiktok")
		return [
			`ai generated: not sent (${because}an inbox draft has no such field; set it in the TikTok app)`,
		];
	return asked
		? [
				`ai generated: not sent (${because}YouTube has no such field; contains synthetic media is its own setting)`,
			]
		: [];
}

/** TikTok: the mode, and what a Direct Post sends besides its privacy level and AI label. */
function tiktokLine(request: PublishRequest): string {
	const t = tiktokOf(request);
	if (t.mode !== "direct") return "TikTok: draft in the account's inbox";
	const yes = (on: boolean) => (on ? "yes" : "no");
	return `TikTok: Direct Post, allow comment ${yes(t.settings.allowComment)}, allow duet ${yes(t.settings.allowDuet)}, allow stitch ${yes(t.settings.allowStitch)}`;
}

export function review(
	request: PublishRequest,
	file: FileInfo,
	options: ReviewOptions = {},
): Review {
	const c = compose(request);
	const ch = request.channel;
	const delivery = deliveryOf(ch.platform, options);
	const pinned = pinnedOf(request);
	const sent = {
		channel: ch.id,
		platform: ch.platform,
		account: ch.account?.id ?? null,
		file: { name: file.name, bytes: file.bytes, sha256: file.sha256 },
		title: c.title,
		description: c.description,
		tags: c.tags,
		caption: c.caption,
		privacy: request.privacy,
		madeForKids: request.madeForKids,
		containsSyntheticMedia: request.containsSyntheticMedia,
		publishAt: request.publishAt ?? null,
		...(request.instagram ? { instagram: request.instagram } : {}),
		tiktok: ch.platform === "tiktok" ? tiktokOf(request) : null,
		isAiGenerated: request.isAiGenerated === true,
		// The category is a channel setting that is sent but is not in the words. It is part of the approval, so a change of it
		// (`publish defaults`, #1867) between the review and the upload needs a new approval. The default category leaves the
		// key out: the approval of a review or a schedule made before this key existed stays the same for what it sent.
		...(ch.platform === "youtube" &&
		youtubeCategory(ch) !== YOUTUBE_DEFAULT_CATEGORY
			? { category: youtubeCategory(ch) }
			: {}),
		// the path is part of the approval: through Drive the file is shared by link, so connecting or disconnecting Drive
		// between the review and the upload needs a new approval
		delivery,
	};
	const hash = createHash("sha256")
		.update(canonicalJson(sent as unknown as Json))
		.digest("hex");
	const lines = [
		`to: ${ch.name} (${ch.platform}${ch.account ? `, ${ch.account.title}` : ""})`,
		`file: ${file.name} (${file.bytes} bytes, sha256 ${file.sha256.slice(0, 16)}...)`,
		...(ch.platform === "instagram"
			? [
					`length: ${file.durationSeconds === undefined ? "unknown" : seconds(file.durationSeconds)} (direct upload takes up to ${INSTAGRAM_DIRECT_MAX_SECONDS} s)`,
					delivery === "drive"
						? `upload: through Google Drive (the file is put in the Drive folder "${DRIVE_FOLDER_NAME}" and shared as anyone with the link so Instagram can fetch it; the copy stays there as a backup)`
						: "upload: direct to Instagram (Google Drive is not connected)",
				]
			: []),
		...field("title", c.title),
		...(ch.platform === "youtube"
			? [
					...field("description", cut(c.description)),
					...field("tags", c.tags.join(", ") || "(none)"),
					`category: ${youtubeCategory(ch)}`,
					`made for kids: ${request.madeForKids ? "yes" : "no"}`,
					`contains synthetic media: ${request.containsSyntheticMedia ? "yes" : "no"}`,
				]
			: field("caption", cut(c.caption))),
		...(request.credits?.length
			? [`credits: ${request.credits.length} CC BY line(s) in the description`]
			: []),
		privacyLine(request),
		...aiLines(request),
		...(request.publishAt ? [`publish at: ${request.publishAt}`] : []),
		...pinnedLines(pinned),
		...(ch.platform === "instagram"
			? instagramReviewLines(request.instagram)
			: []),
		...(ch.platform === "tiktok"
			? [
					tiktokLine(request),
					...tikTokReviewLines(tiktokOf(request), options.creator),
				]
			: []),
		`approval: ${hash}`,
	];
	return {
		delivery,
		lines,
		hash,
		problems: problems(request, file, options),
		pinned,
	};
}
