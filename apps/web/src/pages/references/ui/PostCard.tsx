// One card of 둘러보기: the face, then the service and its one number, the day, the title and who made it. Nothing of it
// is a verdict: the numbers are what was seen, and an outside observation says so on the card.
import type { DiscoveryPreview } from "@fishcut/core/discovery";
import type { BrowseRow } from "@fishcut/core/discovery/browse";
import { wantsCandidatePicture } from "@/entities/reference";
import { dayText, isWriting, reactionHint, reactionText } from "../lib/card.ts";
import { type KeepButton, Poster, type PosterProps } from "./Poster.tsx";
import s from "./references.module.css";
import { ServiceMark } from "./ServiceMark.tsx";

export function PostCard({
	row,
	picture,
	lead,
	keep,
	action,
	onWantPicture,
	onCreator,
}: {
	row: BrowseRow;
	/** A picture that came after the list was read. */
	picture?: DiscoveryPreview | undefined;
	/** The first card of the page keeps its button in sight, so it is known to be there. */
	lead: boolean;
	keep?: KeepButton | undefined;
	action?: PosterProps["action"];
	onWantPicture(row: Pick<BrowseRow, "id" | "dataset">): void;
	onCreator?: ((row: BrowseRow) => void) | undefined;
}) {
	const writing = isWriting(row);
	const preview = row.preview ?? picture;
	const wants =
		row.video &&
		wantsCandidatePicture({
			platform: row.platform as "tiktok" | "instagram",
			url: row.url ?? "",
			thumbnail_url: null,
			preview,
		});
	const day = dayText(row.published_at);
	const { reaction } = row;
	return (
		<article
			className={lead ? `${s.card} ${s.lead}` : s.card}
			data-testid="post-card"
			data-id={row.id}
			data-platform={row.platform}
		>
			<Poster
				id={row.id}
				url={row.url}
				creator={row.creator}
				title={row.title}
				preview={preview}
				writing={writing}
				keep={keep}
				action={action}
				onSeen={wants ? () => onWantPicture(row) : null}
			/>
			<p className={s.numbers}>
				<ServiceMark platform={row.platform} />
				{reaction && (
					<>
						<strong title={reactionHint(reaction)}>
							{reactionText(reaction)}
						</strong>
						{reaction.external && (
							<small title={reactionHint(reaction)}>외부 관측</small>
						)}
					</>
				)}
				{day && <time dateTime={row.published_at ?? undefined}>{day}</time>}
			</p>
			{!writing && <p className={s.name}>{row.title}</p>}
			{row.creator &&
				(onCreator ? (
					<button
						type="button"
						className={s.creator}
						title={`${row.creator}의 게시물만 보기`}
						onClick={() => onCreator(row)}
					>
						{row.creator}
					</button>
				) : (
					<p className={s.creator}>{row.creator}</p>
				))}
		</article>
	);
}
