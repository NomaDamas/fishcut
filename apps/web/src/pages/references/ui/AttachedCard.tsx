// The post of 둘러보기 that is attached to the AI 작업실 (#2660), as it stands at the top of its conversation: who wrote
// it, the start of its words, and its one number as the card of the wall says it.
import type { BrowseRow } from "@fishcut/core/discovery/browse";
import { dayText, reactionHint, reactionText } from "../lib/card.ts";
import s from "./AttachedCard.module.css";
import { ServiceMark } from "./ServiceMark.tsx";

export function AttachedCard({ row }: { row: BrowseRow }) {
	const { reaction } = row;
	const day = dayText(row.published_at);
	return (
		<article className={s.card} data-testid="attached-post">
			<p className={s.by}>
				<ServiceMark platform={row.platform} />
				<strong>{row.creator ?? "계정 모름"}</strong>
			</p>
			<p className={s.words}>{row.title}</p>
			<p className={s.numbers}>
				{reaction && (
					<span title={reactionHint(reaction)}>{reactionText(reaction)}</span>
				)}
				{reaction?.external && (
					<small title={reactionHint(reaction)}>외부 관측</small>
				)}
				{day && <time dateTime={row.published_at ?? undefined}>{day}</time>}
				{row.url && (
					<a href={row.url} target="_blank" rel="noopener noreferrer">
						원본 열기
					</a>
				)}
			</p>
		</article>
	);
}
