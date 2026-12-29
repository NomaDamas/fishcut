// 레퍼런스 보관함: what was kept and what the person's videos were made from, each with those videos. The daemon joins
// them; this draws the entries it answers, filtered by core's own rules.
import {
	type DiscoveryPreview,
	discoveryIdOfUrl,
} from "@fishcut/core/discovery";
import type { MadeVideo, ShelfEntry } from "@fishcut/core/discovery/shelf";
import { useRenderedPoster } from "@/entities/project";
import { wantsCandidatePicture } from "@/entities/reference";
import { shortCount } from "@/shared/lib";
import { Button, SkeletonPoster } from "@/shared/ui";
import { dayText, isWriting } from "../lib/card.ts";
import { type Maker, shelfTitle } from "../lib/shelf.ts";
import { type KeepButton, Poster } from "./Poster.tsx";
import s from "./references.module.css";
import { ServiceMark } from "./ServiceMark.tsx";
import { Wall } from "./Wall.tsx";

export interface ShelfTools {
	pictures: Readonly<Record<string, DiscoveryPreview>>;
	askPicture(entry: ShelfEntry): void;
	keepOf(entry: ShelfEntry): KeepButton | undefined;
	/** 영상 분석 opens the link of a video page. */
	analyse(entry: ShelfEntry): void;
	onCreator(maker: Maker): void;
	/** 지표 with that video picked. */
	onPosted(post: string): void;
	onProject(projectId: string): void;
	/** The 프로젝트 포스터 of an open project. */
	posterOf(projectId: string): string | undefined;
}

/** How many cards the shelf starts with. */
export const SHELF_SHOWN = 24;

export function ShelfWall({
	entries,
	tools,
	all,
	onAll,
}: {
	entries: readonly ShelfEntry[];
	tools: ShelfTools;
	all: boolean;
	onAll(): void;
}) {
	const shown = all ? entries : entries.slice(0, SHELF_SHOWN);
	return (
		<>
			<Wall>
				{shown.map((entry, i) => (
					<ShelfCard
						key={entry.id}
						entry={entry}
						lead={i === 0}
						tools={tools}
					/>
				))}
			</Wall>
			{shown.length < entries.length && (
				<Button
					className={s.more}
					data-testid="shelf-all"
					// the press takes the button away: the focus goes to the first card it brought
					data-then='[data-testid="shelf-card"]'
					data-then-at={shown.length}
					onClick={onAll}
				>
					{entries.length.toLocaleString("ko-KR")}개 모두 보기
				</Button>
			)}
		</>
	);
}

function ShelfCard({
	entry,
	lead,
	tools,
}: {
	entry: ShelfEntry;
	lead: boolean;
	tools: ShelfTools;
}) {
	const writing = isWriting(entry);
	const preview = entry.preview ?? tools.pictures[entry.id];
	const wants =
		!!entry.candidate &&
		wantsCandidatePicture({
			platform: entry.platform as "tiktok" | "instagram",
			url: entry.url,
			thumbnail_url: entry.candidate.thumbnail_url,
			preview,
		});
	const day = dayText(entry.added_at);
	const title = writing ? null : shelfTitle(entry);
	const memo = entry.candidate?.user_notes.trim();
	return (
		<article
			className={lead ? `${s.card} ${s.lead}` : s.card}
			data-testid="shelf-card"
			data-id={entry.id}
		>
			<Poster
				id={entry.id}
				url={entry.url}
				creator={entry.creator}
				title={entry.title}
				preview={preview}
				writing={writing}
				keep={tools.keepOf(entry)}
				action={
					discoveryIdOfUrl(entry.url)
						? {
								label: "영상 분석에서 열기",
								onPress: () => tools.analyse(entry),
							}
						: undefined
				}
				onSeen={wants ? () => tools.askPicture(entry) : null}
			/>
			<p className={s.numbers}>
				<ServiceMark platform={entry.platform} />
				{entry.creator ? (
					<button
						type="button"
						className={s.who}
						title={`${entry.creator}의 레퍼런스만 보기`}
						onClick={() =>
							tools.onCreator({
								name: entry.creator ?? "",
								platform: entry.platform,
							})
						}
					>
						{entry.creator}
					</button>
				) : (
					<span className={s.who}>계정 모름</span>
				)}
				{day && <time dateTime={entry.added_at ?? undefined}>{day}</time>}
			</p>
			{title && <p className={s.name}>{title}</p>}
			{memo && (
				<p className={s.memo} data-testid="shelf-memo" title={memo}>
					내 메모: {memo}
				</p>
			)}
			{entry.made.length > 0 && (
				<ul className={s.made}>
					{entry.made.map((video, i) => (
						<Made
							key={`${video.key} ${video.post ?? ""}`}
							video={video}
							head={i === 0}
							tools={tools}
						/>
					))}
				</ul>
			)}
		</article>
	);
}

const TONE_WORDS: Partial<Record<NonNullable<MadeVideo["tone"]>, string>> = {
	low: "평소보다 낮음",
	middle: "평소 수준",
	high: "평소보다 높음",
};

/** One video made from the reference: a posted one opens in 지표, one not posted in the editor. */
function Made({
	video,
	head,
	tools,
}: {
	video: MadeVideo;
	head: boolean;
	tools: ShelfTools;
}) {
	const { posted, post, project_id, views, tone, title } = video;
	const open = posted
		? post
			? () => tools.onPosted(post)
			: undefined
		: project_id
			? () => tools.onProject(project_id)
			: undefined;
	const number = !posted
		? "아직 안 올림"
		: views === undefined
			? "올림"
			: `${shortCount(views)}회`;
	const toneWord = tone && TONE_WORDS[tone];
	// the post's picture, or the project's poster for a video that has none, whose place is held while it can still
	// come; with neither the row is its words alone, since an empty box reads as one still loading
	const url =
		!video.picture && project_id ? tools.posterOf(project_id) : undefined;
	const poster = useRenderedPoster(url);
	const picture = video.picture ?? (url ? poster.src : null);
	const hint = !open
		? posted
			? "지표에서 셀 수 없는 영상입니다"
			: "이 영상의 프로젝트가 열려 있지 않습니다"
		: posted
			? "지표에서 보기"
			: "편집기에서 열기";
	return (
		<li>
			<button
				ref={poster.ref}
				type="button"
				data-testid="shelf-made"
				data-posted={posted || undefined}
				title={[title, toneWord, hint].filter(Boolean).join("\n")}
				aria-disabled={!open}
				onClick={open}
			>
				{picture ? (
					<img src={picture} alt="" loading="lazy" />
				) : (
					poster.waiting && <SkeletonPoster width="30px" />
				)}
				<span>
					{head && <small>이걸로 만든 영상</small>}
					<strong>
						{toneWord && (
							<span className={s.tone} data-tone={tone}>
								<span className={s.hidden}>{toneWord}</span>
							</span>
						)}
						{number}
					</strong>
					<span className={s.madeTitle}>{title}</span>
				</span>
			</button>
		</li>
	);
}
