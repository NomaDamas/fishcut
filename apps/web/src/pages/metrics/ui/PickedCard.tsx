// The card of the video picked on 지표 (#2658), at the top of the AI 작업실: its picture and name, its numbers beside
// 평소, the posts of it, all the numbers when asked for, and the two buttons on its project. It only draws; what a press
// does is the page's (MetricsPage.tsx), and what came of it is kept by lib/card-states.ts.
import type { UsualValues } from "@fishcut/core/publishing/metrics-report";
import { useRef, useState } from "react";
import type { ChannelMetricsRead } from "@/shared/api";
import { dayClockText, serviceName, VISIBILITY_LABEL } from "@/shared/lib";
import { Button, ExternalLinkIcon, LoaderIcon } from "@/shared/ui";
import type { CardState } from "../lib/card-states.ts";
import { count, dateLabel, UNREAD } from "../lib/numbers.ts";
import { cardNumbers, type PickedVideo, postLines } from "../lib/picked.ts";
import { videoName } from "../lib/words.ts";
import s from "./PickedCard.module.css";
import { PostDetail } from "./PostDetail.tsx";
import { SERVICE_ICON } from "./service-icons.tsx";
import { Thumb } from "./Thumb.tsx";

export interface CardButtons {
	/** The video has a project that published it; without one there are no buttons. */
	any: boolean;
	/** One of them has its folder; without one the buttons are off. */
	there: boolean;
	state: CardState;
	/** The 새 판 made of this video in this window, when its conversation is not the one shown. */
	made?: { name: string; show(): void } | undefined;
	onEdition(withoutDraftChanges: boolean): void;
	onOpen(): void;
	/** The person leaves the question about the newer draft. */
	onLeave(): void;
}

export function PickedCard({
	video: { row },
	channels,
	usual,
	usualWord,
	buttons,
}: {
	video: PickedVideo;
	channels: readonly ChannelMetricsRead[];
	usual: UsualValues;
	/** 전체 평소 or 채널 평소. */
	usualWord: string;
	/** Absent where nothing is made or opened (a window on the remote address). */
	buttons?: CardButtons | undefined;
}) {
	const [full, setFull] = useState(false);
	const { video, judged } = row;
	const name = videoName(video);
	const channelOf = (id: string) => channels.find((c) => c.id === id);
	const several = video.posts.length > 1;
	const first = video.posts[0];
	const numbers = cardNumbers(row, usual);
	// a single post stands in the card's head; its line is drawn when the numbers above have no views to say
	const lines = several || !numbers.some((n) => n.id === "views");
	const visibility = !judged ? first?.visibility : undefined;
	const channel = first && channelOf(first.channelId);
	return (
		<section
			className={s.card}
			data-testid="metrics-card"
			aria-label={`고른 영상 ${name}`}
		>
			<div className={s.top}>
				<Thumb className={s.picture} picture={video.picture} />
				<div className={s.about}>
					<h3 className={s.name} data-testid="metrics-card-name">
						{name}
					</h3>
					<p className={s.where}>
						{several
							? `게시물 ${video.posts.length}개를 더한 숫자`
							: channel
								? `${serviceName(channel.platform)} ${channel.name}`
								: ""}
						{visibility ? `, ${VISIBILITY_LABEL[visibility]}` : ""}
						<br />
						{dayClockText(video.publishedAt)}에 올림
						{!several && first?.url ? (
							<>
								{", "}
								<a href={first.url} target="_blank" rel="noreferrer">
									원본 열기
								</a>
							</>
						) : null}
					</p>
				</div>
			</div>
			{numbers.length ? (
				<table className={s.numbers} data-testid="metrics-card-numbers">
					<caption className={s.unseen}>고른 영상의 숫자</caption>
					<thead>
						<tr>
							<th scope="col">숫자</th>
							<th scope="col">이 영상</th>
							<th scope="col">{usualWord}</th>
						</tr>
					</thead>
					<tbody>
						{numbers.map((n) => (
							<tr key={n.id} data-testid={`metrics-card-${n.id}`}>
								<th scope="row">{n.label}</th>
								<td title={n.note || undefined}>
									<span data-weak={n.weak || undefined}>{n.mine}</span>
									{n.weak ? (
										<span className={s.unseen}>, 아래쪽 4분의 1</span>
									) : null}
								</td>
								<td>{n.usual}</td>
							</tr>
						))}
					</tbody>
				</table>
			) : null}
			<div className={s.posts} data-several={lines || undefined}>
				{postLines(video.posts).map(({ post, views, part, edition }) => {
					const own = channelOf(post.channelId);
					if (!own) return null;
					const service = serviceName(own.platform);
					return (
						<div key={post.id}>
							{lines ? (
								<div
									className={s.post}
									data-testid={`metrics-card-post-${post.videoId}`}
								>
									<span
										className={s.service}
										role="img"
										aria-label={service}
										title={service}
									>
										{SERVICE_ICON[own.platform]}
									</span>
									<span className={s.channel}>{own.name}</span>
									<strong>{views === undefined ? UNREAD : count(views)}</strong>
									<span className={s.when}>
										{edition ? `${edition}판 ` : ""}
										{dateLabel(post.publishedAt)}
									</span>
									<span className={s.bar} aria-hidden="true">
										{views === undefined ? null : (
											<span style={{ width: `${Math.max(1, part * 100)}%` }} />
										)}
									</span>
									{post.url ? (
										<a
											href={post.url}
											target="_blank"
											rel="noreferrer"
											title="원본 열기"
											aria-label={`${service} ${own.name} 원본 열기`}
										>
											<ExternalLinkIcon size={13} />
										</a>
									) : null}
								</div>
							) : null}
							{full ? <PostDetail video={post} inCard={{ name }} /> : null}
						</div>
					);
				})}
				<button
					type="button"
					className={s.more}
					aria-expanded={full}
					data-testid="metrics-card-more"
					onClick={() => setFull((now) => !now)}
				>
					{full ? "숫자 접기" : "숫자 더 보기"}
				</button>
			</div>
			{buttons?.any ? <Buttons {...buttons} /> : null}
		</section>
	);
}

function Buttons({
	there,
	state,
	made,
	onEdition,
	onOpen,
	onLeave,
}: CardButtons) {
	const { busy, error, askDraft } = state;
	const off = !there || !!busy;
	const pair = useRef<HTMLDivElement>(null);
	// the question's buttons go with the press: the focus moves to the button that asked before they do
	const answered = (then: () => void) => () => {
		pair.current?.querySelector("button")?.focus();
		then();
	};
	return (
		<div className={s.actions}>
			<div className={s.pair} ref={pair}>
				<Button
					data-testid="metrics-card-edition"
					icon={busy === "edition" ? <LoaderIcon spinning /> : undefined}
					disabled={off}
					// the focus stays on the pressed button while its request is on the way
					focusableWhenDisabled={there}
					onClick={() => onEdition(false)}
				>
					새 판 만들기
				</Button>
				<Button
					data-testid="metrics-card-open"
					icon={busy === "open" ? <LoaderIcon spinning /> : undefined}
					disabled={off}
					focusableWhenDisabled={there}
					onClick={onOpen}
				>
					편집기에서 열기
				</Button>
			</div>
			{there ? null : (
				<p className={s.why} data-testid="metrics-card-why">
					프로젝트 폴더가 없습니다.
				</p>
			)}
			{made ? (
				<div className={s.made} data-testid="metrics-card-made">
					<p>새 판 「{made.name}」을 만들었습니다.</p>
					<Button onClick={made.show}>새 판의 대화 보기</Button>
				</div>
			) : null}
			{askDraft ? (
				<div className={s.ask} role="alert" data-testid="metrics-card-draft">
					<p>
						연결한 CapCut 초안이 더 새것입니다. Fishcut에 있는 내용으로
						만들까요?
					</p>
					<div className={s.pair}>
						<Button onClick={answered(() => onEdition(true))}>만들기</Button>
						<Button onClick={answered(onLeave)}>취소</Button>
					</div>
				</div>
			) : null}
			{error ? (
				<p className={s.error} role="alert" data-testid="metrics-card-error">
					{error}
				</p>
			) : null}
		</div>
	);
}
