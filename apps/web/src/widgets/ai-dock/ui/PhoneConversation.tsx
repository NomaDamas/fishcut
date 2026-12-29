// A conversation with Pi as a phone's page shows it (#2520): the person's words to the right, Pi's answers as plain text,
// one line for the work between them, and the prompt at the foot, or the paid step Pi waits with in the prompt's place.
// The page asks the daemon (`useConversation`) and hands the conversation in, so its head's buttons read the same one.
// The list is laid out from its end (column-reverse): the keyboard moves nothing a person is reading, and the newest line
// needs no scrolling to. A picture may lie over its first lines (`--room`, set by the page) and fold away.
import {
	agentName,
	isPaidApproval,
	type PiAgentAction,
	type PiAgentState,
	type PiLanguageVersion,
	piAgentActionLabel,
	splitRequest,
	withRequestFiles,
	withRequestReference,
} from "@fishcut/core/agent";
import {
	type ReactNode,
	type RefObject,
	useEffect,
	useId,
	useRef,
	useState,
} from "react";
import { minuteText, US_PER_SECOND } from "@/shared/lib";
import {
	CheckIcon,
	ChevronDownIcon,
	ChevronRightIcon,
	CloseIcon,
	glass,
	LoaderIcon,
	PhoneIconButton,
	PlusIcon,
	underGlass,
	usePhoneKeyboard,
} from "@/shared/ui";
import { versionLabel, versionsUnder } from "../lib/language-versions.ts";
import { placeLabel, splitPlace, withPlace } from "../lib/place-text.ts";
import type { Starter } from "../lib/starters.ts";
import {
	filesOnTheirWay,
	type SaidFile,
	saidWith,
	withAdded,
	withoutFile,
} from "../model/prompt-files.ts";
import { type Conversation, useReadAgain } from "../model/use-conversation.ts";
import { AssistantReply } from "./AssistantReply.tsx";
import { PhoneAddSheet } from "./PhoneAddSheet.tsx";
import { PhoneApproval } from "./PhoneApproval.tsx";
import {
	PhoneChips,
	PhoneComposer,
	PhoneFoot,
	PhonePromptNotes,
} from "./PhoneComposer.tsx";
import s from "./PhoneConversation.module.css";
import { PhoneFiles, SaidFiles } from "./PhoneFiles.tsx";
import { SkeletonTalk } from "./SkeletonTalk.tsx";
import { TemplateProposal } from "./TemplateProposal.tsx";

/** The place in the video a prompt is about, as the page's player keeps it. */
export interface PhonePlace {
	/** Set by the person: it goes with the next prompt. */
	pinned: number | null;
	/** Where the player stands now, µs. */
	current(): number;
	pin(us: number): void;
	unpin(): void;
}

/** The reference the next prompt is about, just brought into the video (#2717). */
export interface PhoneReference {
	id: string;
	title: string | undefined;
	/** Its length; null when the document does not say. */
	seconds: number | null;
	/** The address of its media, whose first frame is its picture. */
	picture?: string | undefined;
}

export interface PhoneConversationProps {
	talk: Conversation;
	/** Undefined is a conversation that has not made its video yet. */
	projectId: string | undefined;
	conversationId: string | undefined;
	/**
	 * The project is a 분석 프로젝트 (#2542), opened by its address: it takes no picture or video, and its 구성 제안 is read
	 * here and answered on the Mac.
	 */
	analysis?: boolean;
	/** What a conversation asks before its first word. */
	question: string;
	/** What a person may begin with; it fills the prompt. */
	starters?: readonly Starter[];
	/** Whole requests; a tap sends one as it is. */
	suggestions?: readonly string[];
	/** After the last answer: the AI's last edit. */
	after?: ReactNode;
	place?: PhonePlace | undefined;
	reference?: PhoneReference | undefined;
	/** Makes the next prompt about this asset, or about none. */
	onReference?: ((assetId: string | undefined) => void) | undefined;
	/** The name of an asset of the video, for a request that names one by its ID; undefined when it is gone. */
	assetName?: ((assetId: string) => string | undefined) | undefined;
	/** For a page whose picture folds away while a person reads what was said before. */
	onReading?: ((reading: boolean) => void) | undefined;
	/** Opens another video: the language versions a request made are cards under its answer. */
	onVideo?: ((projectId: string) => void) | undefined;
}

/** A person who has moved this far up is reading. */
const READS_FROM = 60;
/** A finger's scroll is still going when the last step of it is this young. */
const SCROLLING_MS = 150;

/** Longer than the list shows under a folded picture: only then may the picture fold, and nothing need be left free for it. */
const isLong = (box: HTMLElement, thread: HTMLElement) =>
	thread.offsetHeight > box.clientHeight + READS_FROM;

/**
 * Holds the list where the person left it while its words and its height change: at its end, or at the words further up. A
 * place in it is counted from the end, so a line that comes in there, or something over the prompt, would push those up.
 * Under a finger's scroll its place is not set, for that would stop the scroll: what comes in is kept out below the end by a
 * margin, and is let in when the scroll is over (#2926).
 * Not every browser does it (scroll anchoring; PhoneConversation.module.css turns it off). It also marks a long list.
 */
function useHeldPlace(
	list: RefObject<HTMLDivElement | null>,
	onReading: ((reading: boolean) => void) | undefined,
) {
	useEffect(() => {
		const box = list.current;
		const thread = box?.firstElementChild;
		const talk = box?.parentElement;
		if (!box || !talk || !(thread instanceof HTMLElement)) return;
		const measure = () => ({
			width: thread.offsetWidth,
			// the words and the room for what floats over their end, and what stands under the list
			below: thread.offsetHeight + talk.clientHeight - box.clientHeight,
		});
		let was = measure();
		let moved = 0;
		// where this put the list itself: that is no finger's scroll, and the next change may come right after it
		let put = 0;
		let atEnd = box.scrollTop > -1;
		let finger = false;
		let keptOut = 0;
		let timer: ReturnType<typeof setTimeout> | undefined;
		const scrolling = () => finger || performance.now() - moved <= SCROLLING_MS;
		const keepOut = (px: number) => {
			keptOut = px;
			thread.style.marginBottom = px === 0 ? "" : `${-px}px`;
		};
		const letIn = () => {
			clearTimeout(timer);
			if (keptOut === 0) return;
			if (scrolling()) {
				timer = setTimeout(letIn, SCROLLING_MS);
				return;
			}
			const to = atEnd ? 0 : box.scrollTop - keptOut;
			keepOut(0);
			box.scrollTop = to;
			put = box.scrollTop;
		};
		const scrolled = () => {
			if (box.scrollTop !== put) moved = performance.now();
			atEnd = box.scrollTop > -1;
		};
		// the end of a touch goes to what it began on, and the answer may have taken that out of the page by then
		const lifted = (event: Event) => {
			if (event instanceof TouchEvent && event.touches.length > 0) return;
			finger = false;
			event.target?.removeEventListener("touchend", lifted);
			event.target?.removeEventListener("touchcancel", lifted);
		};
		const touched = (event: TouchEvent) => {
			finger = true;
			event.target?.addEventListener("touchend", lifted, { passive: true });
			event.target?.addEventListener("touchcancel", lifted, { passive: true });
		};
		box.addEventListener("scroll", scrolled, { passive: true });
		box.addEventListener("touchstart", touched, { passive: true });
		const watch = new ResizeObserver(() => {
			const long = isLong(box, thread);
			box.toggleAttribute("data-long", long);
			if (!long) onReading?.(false);
			const now = measure();
			const more = now.width === was.width ? now.below - was.below : 0;
			was = now;
			if (atEnd) box.scrollTop = 0;
			else if (scrolling() || keptOut !== 0) {
				keepOut(keptOut + more);
				letIn();
			} else if (box.scrollTop < -READS_FROM) {
				box.scrollTop -= more;
				put = box.scrollTop;
			}
		});
		// the room for what floats over the end is the thread's padding, which is no part of its content box
		watch.observe(thread, { box: "border-box" });
		watch.observe(box);
		return () => {
			box.removeEventListener("scroll", scrolled);
			box.removeEventListener("touchstart", touched);
			watch.disconnect();
			clearTimeout(timer);
			keepOut(0);
		};
	}, [list, onReading]);
}

export function PhoneConversation({
	talk,
	projectId,
	conversationId,
	analysis = false,
	question,
	starters = [],
	suggestions = [],
	after,
	place,
	reference,
	onReference,
	assetName,
	onReading,
	onVideo,
}: PhoneConversationProps) {
	const { agent, input, running, sending, otherRunning, patchInput } = talk;
	const keyboard = usePhoneKeyboard();
	const list = useRef<HTMLDivElement>(null);
	const field = useRef<HTMLTextAreaElement>(null);
	const talkRef = useRef<HTMLElement>(null);
	const more = useRef<HTMLButtonElement>(null);
	const [away, setAway] = useState(false);
	const [adding, setAdding] = useState(false);
	useReadAgain(talk);
	useHeldPlace(list, onReading);
	const messages = agent?.messages ?? [];
	// the daemon tells a phone of paid steps only; a permission request is answered on the Mac (#2572)
	const asks = projectId ? agent?.pending_approval : undefined;
	const approval = asks && isPaidApproval(asks) ? asks : undefined;
	const busy = running || talk.pending || otherRunning;
	const ready =
		input.draft.trim() !== "" && !!talk.modelId && !talk.tooLong && !busy;
	const lastAsked = messages.findLastIndex((m) => m.role === "user");
	const sent = input.sent?.trim();
	const going = sending ? filesOnTheirWay(input) : undefined;
	// the words are on their way, or the daemon's own copy of them has not been read yet
	const waiting =
		sent !== undefined &&
		(sending || !agent) &&
		(going || messages[lastAsked]?.text !== withFilesOf(input, sent))
			? sent
			: undefined;
	const add = (files: readonly File[]) => patchInput(withAdded(input, files));

	// a request that did not go comes back as it was sent: what it was about is the card again, not a line in the field
	const { reference: back, text: words } = splitRequest(input.draft);
	useEffect(() => {
		if (!back || !onReference) return;
		onReference(back);
		patchInput({ draft: words });
	}, [back, words, onReference, patchInput]);

	// another conversation starts at its end
	// biome-ignore lint/correctness/useExhaustiveDependencies: the conversation is the signal
	useEffect(() => {
		setAway(false);
		if (list.current) list.current.scrollTop = 0;
	}, [projectId, conversationId]);
	// nobody reads a list that is gone (the Mac turned the AI off): the picture is whole again
	useEffect(() => () => onReading?.(false), [onReading]);

	function toEnd() {
		const box = list.current;
		if (!box) return;
		box.scrollTo({
			top: 0,
			behavior: matchMedia("(prefers-reduced-motion: reduce)").matches
				? "auto"
				: "smooth",
		});
	}
	function onScroll() {
		const box = list.current;
		if (!box) return;
		const up = -box.scrollTop;
		setAway(up > READS_FROM);
		if (up < 1) onReading?.(false);
		else if (up > READS_FROM && box.hasAttribute("data-long"))
			onReading?.(true);
	}
	function send(text = input.draft) {
		const pinned = place?.pinned;
		const placed =
			pinned === null || pinned === undefined || text !== input.draft
				? text
				: withPlace(text.trim(), pinned);
		// whatever is sent is about the reference, a suggestion too
		const whole = reference
			? withRequestReference(placed.trim(), reference.id)
			: placed;
		if (!talk.send(whole)) return;
		if (text === input.draft) place?.unpin();
		if (reference) onReference?.(undefined);
		if (list.current) list.current.scrollTop = 0;
	}

	const idle = messages.length === 0 && waiting === undefined && !running;
	const quiet =
		!busy &&
		!approval &&
		!keyboard &&
		!input.draft &&
		!input.files?.length &&
		agent;
	const chips = !quiet
		? []
		: idle && starters.length > 0
			? starters
			: talk.modelId
				? suggestions.map((text) => ({ label: text, prompt: text }))
				: [];

	return (
		<section
			ref={talkRef}
			tabIndex={-1}
			className={s.talk}
			id="ai-dock"
			aria-label="AI 작업실"
			data-context="editor"
			data-testid="ai-dock"
		>
			<div ref={list} className={`${s.list} ${underGlass}`} onScroll={onScroll}>
				<div className={`${s.thread} selectable`}>
					{idle ? (
						(projectId || conversationId) && !agent && !talk.agentError ? (
							<SkeletonTalk />
						) : (
							<h2 className={s.question}>{question}</h2>
						)
					) : (
						<div role="log" aria-label="대화">
							<ol className={s.messages}>
								{messages.map((message, index) => (
									<li
										// biome-ignore lint/suspicious/noArrayIndexKey: the agent protocol returns an ordered transcript without message IDs.
										key={`${message.role}-${index}`}
										data-role={message.role}
									>
										{message.role === "assistant" ? (
											<>
												<strong className={s.hidden}>
													{agentName(message.by)}
												</strong>
												<AssistantReply text={message.text} />
											</>
										) : (
											<>
												<Said text={message.text} assetName={assetName} />
												{index === lastAsked ? (
													running ? null : (
														<Work agent={agent} steps={message.steps} />
													)
												) : (
													message.steps && (
														<p className={s.steps}>작업 {message.steps}단계</p>
													)
												)}
											</>
										)}
										{/* Pi may still say something under the last request while it works */}
										{onVideo &&
											!(running && index >= lastAsked) &&
											versionsUnder(messages, index).map((version) => (
												<Version
													key={version.project_id}
													version={version}
													onOpen={onVideo}
												/>
											))}
									</li>
								))}
								{waiting !== undefined && (
									<li data-role="user">
										<Said
											text={waiting}
											assetName={assetName}
											files={input.sentFiles?.map(({ file }) => ({
												name: file.name,
												file,
											}))}
										/>
									</li>
								)}
							</ol>
						</div>
					)}
					{agent?.template_proposal && (
						<TemplateProposal proposal={agent.template_proposal} />
					)}
					{going && (
						<p className={s.steps} role="status">
							<span className={s.live}>{going}</span>
						</p>
					)}
					{running && (
						<Work agent={agent} steps={messages[lastAsked]?.steps} live />
					)}
					{otherRunning && (
						<p className={s.quiet} role="status">
							<LoaderIcon spinning inline size={12} /> 이 영상의 다른 대화에서
							응답 중
						</p>
					)}
					{!idle && !busy && after}
					{reference && (
						<ReferenceCard
							title={reference.title}
							line={
								reference.seconds === null
									? "레퍼런스"
									: `레퍼런스, ${minuteText(reference.seconds * US_PER_SECOND)}`
							}
							picture={reference.picture}
						>
							<PhoneIconButton
								label="레퍼런스 빼기"
								onClick={() => {
									onReference?.(undefined);
									// the button goes with its card
									talkRef.current?.focus({ preventScroll: true });
								}}
							>
								<CloseIcon size={18} />
							</PhoneIconButton>
						</ReferenceCard>
					)}
				</div>
				<div className={s.room} />
			</div>
			<PhoneFoot>
				{away && (
					<div className={s.latest}>
						<button
							type="button"
							className={`${s.jump} ${glass}`}
							onClick={toEnd}
						>
							최근 메시지
						</button>
					</div>
				)}
				<PhonePromptNotes
					talk={talk}
					wait={
						talk.filesAhead && (
							<>
								<LoaderIcon spinning inline size={12} />{" "}
								{projectId ? "이 영상의 다른 대화에" : "다른 새 영상에"} 첨부를
								보내는 중입니다. 끝나면 보낼 수 있습니다.
							</>
						)
					}
				/>
				{approval && projectId ? (
					<PhoneApproval
						key={approval.id}
						projectId={projectId}
						conversationId={conversationId}
						approval={approval}
						onResolved={talk.refresh}
					/>
				) : (
					<>
						<PhoneChips
							items={chips}
							onPick={(prompt) => {
								if (chips !== starters) return send(prompt);
								patchInput({ draft: prompt });
								field.current?.focus();
							}}
						/>
						<PhoneComposer
							look="line"
							field={field}
							value={input.draft}
							onChange={(draft) => patchInput({ draft })}
							placeholder={
								reference
									? "이 레퍼런스로 무엇을 할까요?"
									: running
										? "다음에 시킬 것"
										: projectId
											? "바꿀 것을 말하세요"
											: "이어서 말하세요"
							}
							ready={ready}
							// the files of a request may take long, and can be stopped as Pi can
							sending={sending && !going}
							onSend={() => send()}
							onStop={running || going ? () => void talk.cancel() : undefined}
							onFiles={analysis ? undefined : add}
							lead={
								<PhoneIconButton
									ref={more}
									label="더 넣기"
									aria-haspopup="dialog"
									onClick={() => setAdding(true)}
								>
									<PlusIcon />
								</PhoneIconButton>
							}
							over={
								<>
									<PhoneFiles
										files={input.files}
										more={more}
										onRemove={(file) => patchInput(withoutFile(input, file))}
									/>
									{place && place.pinned !== null && (
										<div className={s.place}>
											<span>{placeLabel(place.pinned)}</span>
											<button
												type="button"
												className={s.unpin}
												aria-label="시각 빼기"
												onClick={place.unpin}
											>
												<CloseIcon size={14} />
											</button>
										</div>
									)}
								</>
							}
						/>
					</>
				)}
			</PhoneFoot>
			{adding && (
				<PhoneAddSheet
					talk={talk}
					onClose={() => setAdding(false)}
					onFiles={analysis ? undefined : add}
					place={place}
				/>
			)}
		</section>
	);
}

/** The sent words as the daemon has them once the files are there. */
const withFilesOf = (
	{ sentFiles = [] }: Conversation["input"],
	sent: string,
): string =>
	withRequestFiles(
		sent,
		sentFiles.map(({ file, assetId = "" }) => ({
			name: file.name,
			asset_id: assetId,
		})),
	);

/** What the person said; the place and the reference it is about, and the files that went with it, stand apart from the words. */
function Said({
	text,
	files,
	assetName,
}: {
	text: string;
	/** While they are on their way the words do not name them yet. */
	files?: readonly SaidFile[] | undefined;
	assetName: PhoneConversationProps["assetName"];
}) {
	const said = saidWith(text);
	const { place, text: words } = splitPlace(said.text);
	return (
		<>
			<SaidFiles files={files ?? said.files} />
			<div className={s.said}>
				<strong className={s.hidden}>나</strong>
				{place && <small>{place} </small>}
				<p>{words}</p>
			</div>
			{said.reference && (
				<ReferenceCard title={assetName?.(said.reference)} line="레퍼런스" />
			)}
		</>
	);
}

/** A reference a prompt is about: its picture where there is one, its title, and what may be done with it. */
function ReferenceCard({
	title,
	line,
	picture,
	children,
}: {
	/** Undefined for one that is no longer in the video. */
	title: string | undefined;
	line: string;
	picture?: string | undefined;
	children?: ReactNode;
}) {
	// the address that failed, so another picture is tried
	const [failed, setFailed] = useState<string>();
	return (
		<div className={s.reference} data-testid="phone-reference">
			{picture && failed !== picture && (
				// the first frame of the downloaded video, paused (CandidateThumb shows a downloaded reference so)
				<video
					src={`${picture}#t=0.1`}
					preload="metadata"
					muted
					playsInline
					tabIndex={-1}
					aria-hidden="true"
					onError={() => setFailed(picture)}
				/>
			)}
			<span>
				{title && <strong>{title}</strong>}
				<small>{line}</small>
			</span>
			{children}
		</div>
	);
}

/** A video the request made: the whole card opens it. */
function Version({
	version: { project_id, name, language },
	onOpen,
}: {
	version: PiLanguageVersion;
	onOpen(projectId: string): void;
}) {
	return (
		<button
			type="button"
			className={s.version}
			data-project-id={project_id}
			onClick={() => onOpen(project_id)}
		>
			<span>
				<strong>{name}</strong>
				<small>{versionLabel(language)}</small>
			</span>
			열기
			<ChevronRightIcon size={16} />
		</button>
	);
}

/** The work of the last request: one line, and what Pi ran under it. `actions` keeps the newest few alone. */
function Work({
	agent,
	steps = 0,
	live = false,
}: {
	agent: PiAgentState | undefined;
	steps?: number | undefined;
	live?: boolean;
}) {
	const id = useId();
	const [open, setOpen] = useState(false);
	const all = agent?.actions ?? [];
	const actions = steps > 0 ? all.slice(-Math.min(steps, all.length)) : [];
	const now = actions.at(-1);
	const doing =
		live && now?.status === "running" ? piAgentActionLabel(now) : undefined;
	const works = `${agentName(agent?.by)} 작업 중`;
	if (!live && actions.length === 0)
		return steps > 0 ? <p className={s.steps}>작업 {steps}단계</p> : null;
	return (
		<div className={s.work}>
			{live && (
				<p role="status" className={s.hidden}>
					{doing ? `${works}, ${doing}` : works}
				</p>
			)}
			{actions.length === 0 ? (
				<p className={s.steps} aria-hidden="true">
					<span className={s.live}>{works}</span>
				</p>
			) : (
				<button
					type="button"
					className={s.fold}
					aria-expanded={open}
					aria-controls={open ? id : undefined}
					onClick={() => setOpen(!open)}
				>
					{live ? (
						<>
							<span className={s.live}>{doing ?? works}</span>
							<span>{steps}단계째</span>
						</>
					) : (
						<span>작업 {steps}단계</span>
					)}
					<ChevronDownIcon />
				</button>
			)}
			{open && (
				<ol id={id} className={s.did}>
					{steps > actions.length && (
						<li className={s.step}>앞의 작업 {steps - actions.length}단계</li>
					)}
					{actions.map((action) => (
						<Step key={action.id} action={action} />
					))}
				</ol>
			)}
		</div>
	);
}

const STATUS: { readonly [status in PiAgentAction["status"]]: string } = {
	running: "진행 중",
	done: "완료",
	failed: "실패",
};

function Step({ action }: { action: PiAgentAction }) {
	return (
		<li className={s.step} data-status={action.status}>
			{action.status === "done" ? (
				<CheckIcon />
			) : action.status === "failed" ? (
				<CloseIcon />
			) : (
				<LoaderIcon spinning />
			)}
			{piAgentActionLabel(action)}
			<span className={action.status === "failed" ? undefined : s.hidden}>
				{STATUS[action.status]}
			</span>
		</li>
	);
}
