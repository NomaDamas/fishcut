// A phone's home (#2520): the prompt in the thumb's reach, and over it the videos to go on with, each with what Pi does in it.
// The words are for a new video, or for one chosen under the field; sending goes to the page where the answer comes. On a
// paired phone's port a new video cannot start, so the prompt is for the first video of the home there.
import { agentName } from "@fishcut/core/agent";
import { type ReactNode, useRef, useState } from "react";
import type { ProjectList } from "@/entities/project";
import type { ProjectSummary } from "@/shared/api";
import {
	ChevronDownIcon,
	LoaderIcon,
	PhoneBar,
	PhoneButton,
	type PhoneEnter,
	PhoneIconButton,
	PhoneNote,
	PhoneScreen,
	PhoneSheet,
	PhoneSidebarIcon,
	PlusIcon,
	SearchIcon,
	Skeleton,
	SkeletonRows,
	underGlass,
	useKeptScroll,
	usePhoneKeyboard,
} from "@/shared/ui";
import {
	filesOnTheirWay,
	HOME_STARTERS,
	inputKeyOf,
	PhoneAddSheet,
	type PhoneAi,
	PhoneChips,
	PhoneComposer,
	PhoneFiles,
	PhoneFoot,
	PhonePromptNotes,
	type StartedVideo,
	startedKeyOf,
	useHomePrompt,
	VIDEO_SUGGESTIONS,
	type VideoStatus,
	withAdded,
	withoutFile,
} from "@/widgets/ai-dock";
import {
	type HomeTarget,
	homeTarget,
	homeVideos,
	type PhoneVideo,
} from "../lib/phone-videos.ts";
import s from "./PhoneHome.module.css";
import { PhonePoster, PhoneVideoStatus } from "./PhoneVideoParts.tsx";

/** The home's rows; a video that needs the person is always among them. */
const ROWS = 6;
/** The videos 어디에 시킬까요? offers; the others are in 모든 영상. */
const TARGETS = 20;

export interface PhoneHomeProps {
	ai: PhoneAi;
	/** The daemon's list; `videos` are its cards. */
	list: Pick<ProjectList, "rows" | "error" | "read">;
	videos: readonly PhoneVideo[];
	/** Videos that are still a conversation. */
	started: readonly StartedVideo[];
	/** A new video can start here (the Tailscale address). */
	startsVideo: boolean;
	/** In the prompt's place while this phone may not use the AI 작업실. */
	locked: ReactNode;
	/** What to do about a list that cannot be read. */
	errorHint?: string;
	enter: PhoneEnter;
	onSidebar?: (() => void) | undefined;
	onVideos(): void;
	onFind(): void;
	onOpen(project: ProjectSummary): void;
	onStarted?(conversationId: string): void;
	/** The words went to this video. */
	onVideo(projectId: string): void;
	/** The words began a new video, in this conversation. */
	onNew?(conversationId: string): void;
}

export function PhoneHome({
	ai,
	list,
	videos,
	started,
	startsVideo,
	locked,
	errorHint,
	enter,
	onSidebar,
	onVideos,
	onFind,
	onOpen,
	onStarted,
	onVideo,
	onNew,
}: PhoneHomeProps) {
	const scroll = useKeptScroll("home");
	const shown = homeVideos(videos);
	const urgent = shown.filter((v) => v.status.kind !== "quiet").length;
	const rows = shown.slice(0, Math.max(ROWS, urgent));
	const target = homeTarget(ai.target, videos, startsVideo);
	/**
	 * Words that did not arrive wait in that conversation's prompt: the row says so before anything else. The daemon knows as
	 * little of files that are still on their way.
	 */
	const statusOf = (
		inputKey: string | undefined,
		status: VideoStatus,
	): VideoStatus => {
		const input = ai.inputs.get(inputKey);
		if (input?.error && input.draft)
			return { kind: "ask", text: "보내지 못했습니다" };
		const going = input && filesOnTheirWay(input);
		return going ? { kind: "work", text: going } : status;
	};
	return (
		<PhoneScreen enter={enter} data-testid="phone-home">
			<PhoneBar
				over
				title={ai.allowed ? undefined : "홈"}
				lead={
					onSidebar && (
						<PhoneIconButton
							floats
							label="사이드바"
							aria-haspopup="dialog"
							data-testid="phone-sidebar"
							onClick={onSidebar}
						>
							<PhoneSidebarIcon />
						</PhoneIconButton>
					)
				}
			>
				<PhoneIconButton floats label="영상 찾기" onClick={onFind}>
					<SearchIcon size={20} />
				</PhoneIconButton>
			</PhoneBar>
			<div ref={scroll} className={`${s.scroll} ${underGlass}`}>
				{ai.allowed && (
					<h1 className={s.hello}>
						{startsVideo ? "어떤 영상을 만들까요?" : "무엇을 바꿀까요?"}
					</h1>
				)}
				<section aria-labelledby="phone-continue">
					<div className={s.head}>
						<h2 id="phone-continue">이어서 만들기</h2>
						{videos.length > 0 && (
							<button type="button" onClick={onVideos}>
								모두 보기
							</button>
						)}
					</div>
					{list.error && (
						<PhoneNote role="alert" data-testid="list-error">
							<p>{list.error}</p>
							{errorHint && <p>{errorHint}</p>}
							<PhoneButton onClick={() => void list.read()}>
								다시 읽기
							</PhoneButton>
						</PhoneNote>
					)}
					{list.rows === null ? (
						list.error ? null : (
							<Skeleton label="영상 불러오는 중" className={s.waiting}>
								<SkeletonRows picture />
							</Skeleton>
						)
					) : rows.length + started.length > 0 ? (
						<ul className={s.rows} data-testid="continue-row">
							{started.map((video) => {
								const inputKey = startedKeyOf(video.id);
								const { draft, sent } = ai.inputs.get(inputKey) ?? {};
								return (
									<li key={video.id}>
										<button
											type="button"
											className={s.row}
											data-conversation-id={video.id}
											onClick={() => onStarted?.(video.id)}
										>
											<span className={s.begun} aria-hidden="true">
												<PlusIcon />
											</span>
											<span className={s.words}>
												<strong>
													{video.title ?? (sent || draft || "새 영상")}
												</strong>
												<PhoneVideoStatus
													status={statusOf(inputKey, video.status)}
												/>
											</span>
										</button>
									</li>
								);
							})}
							{rows.map((video) => {
								const { id } = video.open;
								const status = statusOf(
									inputKeyOf(id, ai.talkOf(id)?.id),
									video.status,
								);
								return (
									<li key={video.project.id}>
										<button
											type="button"
											className={s.row}
											data-project-id={id}
											data-kind={status.kind}
											onClick={() => onOpen(video.open)}
										>
											<PhonePoster project={video.project} size="row" />
											<span className={s.words}>
												<strong>{video.title}</strong>
												<PhoneVideoStatus status={status} />
											</span>
											{status.kind === "answer" && (
												<i className={s.dot} aria-hidden="true" />
											)}
										</button>
									</li>
								);
							})}
						</ul>
					) : (
						<PhoneNote data-testid="phone-no-videos">
							<p>
								{videos.length > 0
									? "진행 중인 영상이 없습니다. 끝난 영상은 모두 보기에 있습니다."
									: ai.allowed && startsVideo
										? "아직 영상이 없습니다. 만들 영상을 아래에 적으면 Pi가 구성부터 잡습니다."
										: "아직 영상이 없습니다. Mac의 Fishcut에서 영상을 만드세요."}
							</p>
						</PhoneNote>
					)}
				</section>
			</div>
			{!ai.allowed ? (
				<PhoneFoot>{locked}</PhoneFoot>
			) : startsVideo || target.id ? (
				<HomePrompt
					ai={ai}
					targets={shown.slice(0, TARGETS)}
					target={target}
					// Pi plans one new video at a time
					planning={started.some((video) => video.status.kind === "work")}
					startsVideo={startsVideo}
					onVideo={onVideo}
					onNew={onNew}
				/>
			) : null}
		</PhoneScreen>
	);
}

/** Why the words cannot go now. `passes` is what ends without the person: the line turns an icon until then. */
function waitOf({
	target: { id, video },
	planning,
	working,
	filesAhead,
}: {
	target: HomeTarget;
	planning: boolean;
} & Pick<ReturnType<typeof useHomePrompt>, "working" | "filesAhead">):
	| { why: string; passes: boolean }
	| undefined {
	if (id !== undefined && !video)
		return {
			why: "고른 영상이 목록에 없습니다. 시킬 곳을 다시 고르세요.",
			passes: false,
		};
	if (working?.pending_approval)
		return {
			why: "이 영상은 승인을 기다립니다. 영상을 열어 먼저 답하세요.",
			passes: false,
		};
	const busy =
		id === undefined && planning
			? "Pi가 앞의 새 영상을 구상하고 있습니다."
			: working
				? `${agentName(working.by)}가 이 영상에서 작업 중입니다.`
				: filesAhead &&
					`${id === undefined ? "앞의 새 영상에" : "이 영상에"} 첨부를 보내는 중입니다.`;
	return busy
		? { why: `${busy} 끝나면 보낼 수 있습니다.`, passes: true }
		: undefined;
}

function HomePrompt({
	ai,
	targets,
	target,
	planning,
	startsVideo,
	onVideo,
	onNew,
}: {
	ai: PhoneAi;
	targets: readonly PhoneVideo[];
	target: HomeTarget;
	/** Pi has not finished another new video's plan. */
	planning: boolean;
	startsVideo: boolean;
	onVideo(projectId: string): void;
	onNew: ((conversationId: string) => void) | undefined;
}) {
	const { id, video } = target;
	const title = video?.title ?? (id === undefined ? "새 영상" : "영상 고르기");
	const keyboard = usePhoneKeyboard();
	const field = useRef<HTMLTextAreaElement>(null);
	const more = useRef<HTMLButtonElement>(null);
	const [sheet, setSheet] = useState<"add" | "target">();
	const close = () => setSheet(undefined);
	const prompt = useHomePrompt(ai, {
		target: id,
		phonePort: !startsVideo,
		onVideo,
		onNew,
	});
	const { talk, working, filesAhead } = prompt;
	const { draft, files } = talk.input;
	const write = (text: string) => {
		// from the first word on they are for the video that is named under them, whatever the Mac opens meanwhile
		if (text) ai.aim(id);
		talk.patchInput({ draft: text });
	};
	const add = (added: readonly File[]) => {
		ai.aim(id);
		talk.patchInput(withAdded(talk.input, added));
	};
	const wait = waitOf({ target, planning, working, filesAhead });
	return (
		<PhoneFoot>
			<PhonePromptNotes
				talk={talk}
				wait={
					wait && (
						<>
							{wait.passes && (
								<>
									<LoaderIcon spinning inline size={12} />{" "}
								</>
							)}
							{wait.why}
						</>
					)
				}
			/>
			{!keyboard && !draft && !files?.length && (
				<PhoneChips
					items={
						id === undefined
							? HOME_STARTERS
							: VIDEO_SUGGESTIONS.map((text) => ({ label: text, prompt: text }))
					}
					onPick={(text) => {
						write(text);
						field.current?.focus();
					}}
				/>
			)}
			<PhoneComposer
				look="tall"
				field={field}
				value={draft}
				onChange={write}
				placeholder={
					id === undefined ? "만들 영상을 설명하세요" : "이 영상에서 바꿀 것"
				}
				ready={prompt.ready && !wait}
				// files may take long: the line over the prompt says what it waits for
				sending={ai.activity.busy(id) && !filesAhead}
				onSend={prompt.send}
				onFiles={add}
				over={
					<PhoneFiles
						files={files}
						more={more}
						onRemove={(file) => talk.patchInput(withoutFile(talk.input, file))}
					/>
				}
				lead={
					<PhoneIconButton
						ref={more}
						label="더 넣기"
						aria-haspopup="dialog"
						onClick={() => setSheet("add")}
					>
						<PlusIcon />
					</PhoneIconButton>
				}
				tools={
					<button
						type="button"
						className={s.target}
						aria-label={`${title}, 시킬 곳 고르기`}
						aria-haspopup="dialog"
						data-testid="phone-target"
						onClick={() => setSheet("target")}
					>
						{video && <PhonePoster project={video.project} size="chip" />}
						<span>{title}</span>
						<ChevronDownIcon />
					</button>
				}
			/>
			{sheet === "add" && (
				<PhoneAddSheet talk={talk} onClose={close} onFiles={add} />
			)}
			{sheet === "target" && (
				<PhoneSheet
					title="어디에 시킬까요?"
					onClose={close}
					data-testid="phone-targets"
				>
					<ul className={s.targets}>
						{startsVideo && (
							<li>
								<button
									type="button"
									aria-pressed={id === undefined}
									onClick={() => {
										ai.aim(undefined);
										close();
									}}
								>
									<span className={s.blank} aria-hidden="true">
										<PlusIcon />
									</span>
									<span>새 영상</span>
								</button>
							</li>
						)}
						{targets.map((one) => (
							<li key={one.project.id}>
								<button
									type="button"
									aria-pressed={one === video}
									data-project-id={one.open.id}
									onClick={() => {
										ai.aim(one.open.id);
										close();
									}}
								>
									<PhonePoster project={one.project} size="card" />
									<span>{one.title}</span>
								</button>
							</li>
						))}
					</ul>
				</PhoneSheet>
			)}
		</PhoneFoot>
	);
}
