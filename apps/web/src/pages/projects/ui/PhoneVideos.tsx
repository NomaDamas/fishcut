// 모든 영상 on a phone (#2520): the posters three in a row, found by title or name, in the two tabs the Mac has (#2083). The
// app keeps what was typed and which tab was open, so a visit to a video comes back to the same wall.
import { useEffect, useRef } from "react";
import type { ProjectList } from "@/entities/project";
import type { ProjectSummary } from "@/shared/api";
import {
	BackIcon,
	CloseIcon,
	PhoneBar,
	PhoneButton,
	type PhoneEnter,
	PhoneIconButton,
	PhoneNote,
	PhoneScreen,
	SearchIcon,
	Skeleton,
	SkeletonCards,
	Tabs,
	useKeptScroll,
} from "@/shared/ui";
import type { PhoneVideo } from "../lib/phone-videos.ts";
import { PhonePoster, PhoneVideoStatus } from "./PhoneVideoParts.tsx";
import s from "./PhoneVideos.module.css";

export interface PhoneWall {
	find: string;
	tab: "active" | "done";
	/** The person asked to find a video: the field takes the focus once. */
	focus?: boolean;
}

/** The videos whose title or name holds the words. */
export const findVideos = (
	videos: readonly PhoneVideo[],
	words: string,
): PhoneVideo[] => {
	const wanted = words.trim().toLowerCase();
	return videos.filter((video) =>
		`${video.title} ${video.project.name}`.toLowerCase().includes(wanted),
	);
};

export function PhoneVideos({
	list,
	videos,
	wall,
	onWall,
	errorHint,
	enter,
	onBack,
	onOpen,
}: {
	list: Pick<ProjectList, "rows" | "error" | "read">;
	videos: readonly PhoneVideo[];
	wall: PhoneWall;
	onWall(wall: PhoneWall): void;
	errorHint?: string;
	enter: PhoneEnter;
	onBack(): void;
	onOpen(project: ProjectSummary): void;
}) {
	const scroll = useKeptScroll("videos");
	const field = useRef<HTMLInputElement>(null);
	// biome-ignore lint/correctness/useExhaustiveDependencies: taken once, when the page appears
	useEffect(() => {
		if (!wall.focus) return;
		field.current?.focus();
		onWall({ find: wall.find, tab: wall.tab });
	}, []);
	const found = findVideos(videos, wall.find);
	const active = found.filter((video) => !video.done);
	const done = found.filter((video) => video.done);
	const shown = wall.tab === "done" ? done : active;
	// an unread list is not an empty one: its tabs say no number
	const counted = (word: string, rows: readonly PhoneVideo[]) =>
		list.rows === null ? word : `${word} ${rows.length}`;
	return (
		<PhoneScreen enter={enter} data-testid="projects-page">
			<PhoneBar
				lead={
					<PhoneIconButton label="뒤로" onClick={onBack}>
						<BackIcon />
					</PhoneIconButton>
				}
				title="모든 영상"
			/>
			<div className={s.find}>
				<label>
					<SearchIcon size={18} />
					<input
						ref={field}
						type="search"
						enterKeyHint="search"
						aria-label="영상 찾기"
						// (an iPhone offers a contact to a field that says 이름)
						placeholder="영상 찾기"
						value={wall.find}
						onChange={(event) =>
							onWall({ ...wall, find: event.currentTarget.value })
						}
						onKeyDown={(event) => {
							// the list is already found; the key only puts the keyboard away
							if (event.key === "Enter" && !event.nativeEvent.isComposing)
								event.currentTarget.blur();
						}}
					/>
				</label>
				{wall.find && (
					<PhoneIconButton
						label="지우기"
						onClick={() => {
							onWall({ ...wall, find: "" });
							field.current?.focus();
						}}
					>
						<CloseIcon size={18} />
					</PhoneIconButton>
				)}
			</div>
			<Tabs
				look="page"
				ariaLabel="영상 상태"
				testId="videos-tabs"
				value={wall.tab}
				onValueChange={(tab) => onWall({ ...wall, tab })}
				items={[
					{
						id: "active",
						label: counted("진행 중", active),
						testId: "videos-tab-active",
					},
					{
						id: "done",
						label: counted("완료", done),
						testId: "videos-tab-done",
					},
				]}
			/>
			<div ref={scroll} className={s.scroll}>
				{list.error && (
					<PhoneNote role="alert" data-testid="list-error">
						<p>{list.error}</p>
						{errorHint && <p>{errorHint}</p>}
						<PhoneButton onClick={() => void list.read()}>
							다시 읽기
						</PhoneButton>
					</PhoneNote>
				)}
				{shown.length > 0 ? (
					<ul className={s.grid}>
						{shown.map((video) => (
							<li key={video.project.id}>
								<button
									type="button"
									data-project-id={video.open.id}
									data-kind={video.status.kind}
									onClick={() => onOpen(video.open)}
								>
									<PhonePoster project={video.project} size="cell" />
									<strong>{video.title}</strong>
									<PhoneVideoStatus status={video.status} />
								</button>
							</li>
						))}
					</ul>
				) : list.rows === null ? (
					list.error ? null : (
						<Skeleton label="영상 불러오는 중" className={s.waiting}>
							<SkeletonCards min={100} />
						</Skeleton>
					)
				) : (
					<PhoneNote role="status">
						<p>
							{wall.find.trim()
								? `"${wall.find.trim()}"에 맞는 영상이 없습니다.`
								: wall.tab === "done"
									? "끝난 영상이 없습니다."
									: "진행 중인 영상이 없습니다."}
						</p>
					</PhoneNote>
				)}
			</div>
		</PhoneScreen>
	);
}
