// A candidate's sheet on a phone (#2717): what is known of it, the memo, 저장, 계정 팔로우 and 가져가 분석. The same sheet then
// asks which video, and shows the download it started (`model/phone-takes.tsx` runs it, so closing the sheet stops
// nothing).
import type { DiscoveryCandidateView as Candidate } from "@fishcut/core/discovery";
import { candidateAccount } from "@fishcut/core/discovery/follow";
import { REFERENCE_RIGHTS_NOTICE } from "@fishcut/core/document";
import { useEffect, useState } from "react";
import { sortProjects } from "@/entities/project";
import { compactCount } from "@/shared/lib";
import {
	BookmarkIcon,
	BookmarkSolidIcon,
	PhoneButton,
	PhoneRow,
	PhoneSheet,
	PlusIcon,
	usePhoneNotice,
} from "@/shared/ui";
import { downloadable, httpUrl } from "../lib/discovery-views.ts";
import { commaWords, dayWords } from "../lib/phone-references.ts";
import type { PhoneVideo } from "../lib/phone-videos.ts";
import { MAC_UNREACHABLE, usePhoneTakes } from "../model/phone-takes.tsx";
import type { useDiscovery } from "../model/use-discovery.ts";
import type { usePhonePictures } from "../model/use-phone-pictures.ts";
import { numbersFrom, sourceLabel } from "./FollowedAccounts.tsx";
import s from "./PhoneCandidateSheet.module.css";
import { PhoneThumb } from "./PhoneThumb.tsx";
import { PhonePoster } from "./PhoneVideoParts.tsx";

const UNKNOWN = "확인 안 됨";

export function PhoneCandidateSheet({
	discovery: d,
	pictures,
	candidate: c,
	videos,
	onClose,
}: {
	discovery: ReturnType<typeof useDiscovery>;
	pictures: ReturnType<typeof usePhonePictures>;
	candidate: Candidate;
	videos: readonly PhoneVideo[];
	onClose(): void;
}) {
	const takes = usePhoneTakes();
	const [picking, setPicking] = useState(false);
	const [takeKey, setTakeKey] = useState<string>();
	const take = takeKey === undefined ? undefined : takes.take(takeKey);
	const { watch } = takes;
	// while this sheet shows the take, its end goes to the video
	useEffect(
		() => (takeKey === undefined ? undefined : watch(takeKey)),
		[takeKey, watch],
	);

	const into = (video?: PhoneVideo) => {
		setPicking(false);
		setTakeKey(
			takes.start({
				candidate: c,
				notes: d.unsavedNotes,
				onSaved: () => void d.look(),
				video: video && { projectId: video.open.id, name: video.title },
			}),
		);
	};

	return (
		<PhoneSheet
			title={
				take
					? take.error
						? "레퍼런스를 넣지 못했습니다"
						: "내려받는 중"
					: picking
						? "어느 영상에 넣을까요?"
						: c.title
			}
			onClose={onClose}
			step={
				take ? (take.error ? "failed" : "take") : picking ? "pick" : "detail"
			}
			data-testid="phone-candidate"
		>
			{take && takeKey !== undefined ? (
				<div className={s.form}>
					{take.error ? (
						<>
							<p role="alert">{take.error}</p>
							<PhoneButton
								variant="primary"
								onClick={() => takes.retry(takeKey)}
							>
								다시 시도
							</PhoneButton>
						</>
					) : (
						<>
							<p role="status">
								{take.lost
									? MAC_UNREACHABLE
									: "Mac이 영상을 내려받고 있습니다. 이 화면을 닫아도 계속합니다."}
							</p>
							<Progress value={take.progress} />
						</>
					)}
				</div>
			) : picking ? (
				<Videos videos={videos} onPick={into} />
			) : (
				<Detail
					discovery={d}
					pictures={pictures}
					candidate={c}
					onTake={() => setPicking(true)}
				/>
			)}
		</PhoneSheet>
	);
}

function Progress({ value }: { value: number | null }) {
	const percent = value === null ? undefined : Math.round(value * 100);
	return (
		<div
			role="progressbar"
			aria-label="내려받기"
			aria-valuemin={0}
			aria-valuemax={100}
			aria-valuenow={percent}
			className={s.progress}
			data-indeterminate={percent === undefined || undefined}
		>
			<i style={percent === undefined ? undefined : { width: `${percent}%` }} />
		</div>
	);
}

/** 새 영상, then the videos in progress, the last opened first. */
function Videos({
	videos,
	onPick,
}: {
	videos: readonly PhoneVideo[];
	onPick(video?: PhoneVideo): void;
}) {
	const active = videos.filter((video) => !video.done);
	const newest = sortProjects(
		active.map((video) => video.project),
		"recent",
	).flatMap((project) => active.filter((video) => video.project === project));
	return (
		<>
			<PhoneRow icon={<PlusIcon />} onClick={() => onPick()}>
				새 영상
			</PhoneRow>
			{newest.map((video) => (
				<PhoneRow
					key={video.project.id}
					data-project-id={video.open.id}
					icon={<PhonePoster project={video.project} size="pick" />}
					onClick={() => onPick(video)}
				>
					{video.title}
				</PhoneRow>
			))}
		</>
	);
}

function Detail({
	discovery: d,
	pictures,
	candidate: c,
	onTake,
}: {
	discovery: ReturnType<typeof useDiscovery>;
	pictures: ReturnType<typeof usePhonePictures>;
	candidate: Candidate;
	onTake(): void;
}) {
	const notify = usePhoneNotice();
	const say = (words: string | null) => {
		if (words) notify({ text: commaWords(words) });
	};
	const account = candidateAccount(c);
	const followed = account && d.accounts.find((a) => a.id === account.id);
	/** A saved candidate with words that are not saved: the button saves them, it does not let the candidate go. */
	const memo = c.saved && d.memoUnsaved;
	const kept = c.saved && !memo;
	const link = httpUrl(c.url);
	const read = dayWords(c.evidence.observed_at);
	const facts: [string, string | null][] = [
		["채널", c.creator],
		["조회수", c.metrics.views === null ? null : compactCount(c.metrics.views)],
		["게시일", dayWords(c.published_at)],
	];
	return (
		<>
			<div className={s.facts}>
				<PhoneThumb className={s.picture} candidate={c} pictures={pictures} />
				<dl>
					{facts.map(([name, value]) => (
						<div key={name}>
							<dt>{name}</dt>
							<dd>{value ?? UNKNOWN}</dd>
						</div>
					))}
				</dl>
			</div>
			<div className={s.source}>
				<span>
					{sourceLabel(c)}
					{read && `, ${read} 확인`}
					{c.metrics.views !== null &&
						numbersFrom(c) === "외부 관측" &&
						", 조회수는 외부 관측"}
				</span>
				{link && (
					<a href={link} target="_blank" rel="noopener noreferrer">
						원본 열기
					</a>
				)}
			</div>
			<div className={s.form}>
				<textarea
					aria-label="후보 메모"
					placeholder="후보 메모"
					rows={2}
					value={d.notes}
					onChange={(e) => d.writeNotes(c, e.currentTarget.value)}
				/>
				{d.error && <p role="alert">{d.error}</p>}
				<div className={s.pair} data-one={!account || undefined}>
					<PhoneButton
						aria-pressed={kept}
						disabled={d.busy}
						icon={
							kept ? (
								<BookmarkSolidIcon size={18} />
							) : (
								<BookmarkIcon size={18} />
							)
						}
						onClick={() =>
							void (memo ? d.saveMemo(c) : d.toggleSave(c)).then(say)
						}
					>
						{memo ? "메모 저장" : c.saved ? "저장함" : "저장"}
					</PhoneButton>
					{account && (
						<PhoneButton
							aria-pressed={!!followed}
							disabled={d.busy}
							onClick={() =>
								void (
									followed
										? d.unfollowAccount(followed)
										: d.follow(account.url, { show: false })
								).then(say)
							}
						>
							{followed ? "팔로우함" : "계정 팔로우"}
						</PhoneButton>
					)}
				</div>
				{downloadable(c) ? (
					<>
						<p className={s.rights}>{REFERENCE_RIGHTS_NOTICE}</p>
						<PhoneButton variant="primary" disabled={d.busy} onClick={onTake}>
							가져가 분석
						</PhoneButton>
					</>
				) : (
					<p>이 후보는 링크가 없어 내려받지 않습니다.</p>
				)}
			</div>
		</>
	);
}
