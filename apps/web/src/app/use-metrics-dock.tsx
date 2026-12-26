// The AI 작업실 beside 지표 (#2658). A video picked on the page stands as a card at the top of the dock, over a
// conversation of its own that names the video to Pi; 「새 판 만들기」 takes the dock to the new project's conversation.
// The page knows videos and the dock knows conversations: what joins them is here. Each video's conversation is kept for
// the life of the window, under the post of it that was first when the person first wrote there.
import {
	type Dispatch,
	type SetStateAction,
	useCallback,
	useEffect,
	useRef,
	useState,
} from "react";
import {
	type DockVideo,
	MadeEdition,
	type MetricsDock,
	type MetricsPick,
	useCardStates,
	type VideoActions,
} from "@/pages/metrics";
import { daemon } from "@/shared/api";
import { MODAL_LAYER, useSettingsSection } from "@/shared/lib";
import {
	AI_DOCK_ID,
	AiDockColumn,
	type AiDockController,
	type AiDockNote,
	type AiDockSubject,
	AiDockToggle,
	handoffInput,
	isPickedKey,
	moveInput,
	pickedKeyOf,
	useTurnWatch,
} from "@/widgets/ai-dock";

/** Said on the remote address, where a picked video has no conversation. */
const ELSEWHERE = "이 영상에 대해서는 Mac의 Fishcut에서 말할 수 있습니다.";
// words said meanwhile would be left behind by the move to the 새 판
const MAKING = "새 판을 만드는 중";
const LEFT_BEHIND =
	"새 판을 만드는 동안 이 영상의 대화가 바뀌어, 쓰던 글은 원래 영상에 남겼습니다.";

/** A 새 판 made in this window: what the screen says in its conversation and on the card of the video it is of. */
interface Made {
	/** The posts of that video. */
	of: DockVideo["posts"];
	name: string;
	picture: string | undefined;
	reason: string | undefined;
	/** After the words that came along from the original. */
	at: number;
}

type DockProps = Omit<
	Parameters<typeof AiDockColumn>[0],
	"dock" | "subject" | "note" | "busyThreads" | "onTurn"
>;

export function useMetricsDock({
	here,
	dock,
	pick,
	setPick,
	props,
	openWorkedOn,
}: {
	/** The 지표 page is on screen. */
	here: boolean;
	/** The page's dock (`usePageDock`), held open while a video is picked. */
	dock: AiDockController;
	pick: MetricsPick | undefined;
	setPick: Dispatch<SetStateAction<MetricsPick | undefined>>;
	/** What the dock takes on every view of the start window. */
	props: DockProps;
	openWorkedOn(projectId: string): void;
}) {
	const { inputs, setInputs, remote, onReload } = props;
	const [moved, setMoved] = useState<{ pick: string; project: string }>();
	const [made, setMade] = useState<ReadonlyMap<string, Made>>(new Map());
	// the posts of the videos a 새 판 is being made of
	const [making, setMaking] = useState<ReadonlySet<string>>(new Set());
	const [reads, setReads] = useState(0);
	const cards = useCardStates(pick?.key);
	const takeFocus = useRef(false);
	// read by what ends later: the pick and the words as they are by then
	const latest = useRef({ pick: pick?.key, inputs });
	latest.current = { pick: pick?.key, inputs };
	// the conversation of the picked video that the dock shows now
	const shownThread = useRef<string | undefined>(undefined);
	// a move to a new project lasts as long as its pick
	if (moved && moved.pick !== pick?.key) setMoved(undefined);

	const goTo = (projectId: string) => {
		const key = latest.current.pick;
		if (key === undefined) return;
		setMoved({ pick: key, project: projectId });
		dock.setProjectId(projectId);
	};

	const { watch, busyThreads } = useTurnWatch((turn, agent) => {
		setReads((n) => n + 1);
		const created = agent?.created_project_id;
		if (turn.projectId || !created) return;
		// a video's conversation made a project of its own (#2725) while its panel may be on another video; the
		// window's other conversations are followed by the dock that shows them
		const key = [...latest.current.inputs].find(
			([, input]) => input.workspaceConversation === turn.conversationId,
		)?.[0];
		if (!key || !isPickedKey(key)) return;
		if (turn.conversationId === shownThread.current) goTo(created);
		setInputs((current) => handoffInput(current, turn.conversationId, created));
		onReload?.();
	});

	/** The input of the video's conversation: the one of any of its posts that has one, else of its first. */
	const talkKey = (posts: readonly string[]) =>
		pickedKeyOf(
			posts.find((post) => latest.current.inputs.has(pickedKeyOf(post))) ??
				(posts[0] as string),
		);

	/** Lets go of the pick and leaves the dock: what the focus was on (the close button, the prompt) goes with the card. */
	const release = useCallback(() => {
		if (document.getElementById(AI_DOCK_ID)?.contains(document.activeElement))
			// it waits on the toolbar's button
			document
				.querySelector<HTMLElement>(`[aria-controls="${AI_DOCK_ID}"]`)
				?.focus({ preventScroll: true });
		setPick(undefined);
	}, [setPick]);

	// Escape lets go of the pick beside a column; a drawer's own Escape closes it, which lets go too
	const hasSettings = useSettingsSection() !== null;
	const escapes = here && pick !== undefined && !dock.drawer && !hasSettings;
	useEffect(() => {
		if (!escapes) return;
		const onKey = (event: KeyboardEvent) => {
			if (
				event.key !== "Escape" ||
				event.defaultPrevented ||
				event.isComposing ||
				event.keyCode === 229 ||
				// an open list or dialog takes the key first
				(event.target instanceof Element &&
					event.target.closest(
						"select, [data-agent-model-picker], [data-agent-skill-picker]",
					)) ||
				document.querySelector(`${MODAL_LAYER}, :popover-open`)
			)
				return;
			event.preventDefault();
			release();
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [escapes, release]);

	// The toolbar's button and the key hide the dock: the pick goes, as a card has no other place to stand, and that
	// the dock is shut is kept
	const toggled: AiDockController = {
		...dock,
		setOpen: (open) => {
			if (!open) setPick(undefined);
			dock.setOpen(open);
		},
	};
	// The dock's own close button (and a drawer's Escape) lets go of the card: the dock is again as it was before the
	// pick, open with the usual conversation or shut
	const inside: AiDockController = {
		...dock,
		setOpen: (open) => {
			if (open || pick === undefined) return dock.setOpen(open);
			release();
		},
	};

	const noteOf = (projectId: string | undefined): AiDockNote | undefined => {
		const edition = projectId === undefined ? undefined : made.get(projectId);
		if (projectId === undefined || !edition) return undefined;
		return {
			at: edition.at,
			node: (
				<MadeEdition
					name={edition.name}
					picture={edition.picture}
					reason={edition.reason}
					onOpen={() => openWorkedOn(projectId)}
				/>
			),
		};
	};

	/** What the dock draws for the picked video, or for none. */
	const drawing = (video: DockVideo | undefined) => {
		if (!video || pick === undefined) {
			shownThread.current = undefined;
			return {
				dock: inside,
				subject: undefined,
				note:
					dock.conversationId === undefined
						? noteOf(dock.projectId)
						: undefined,
			};
		}
		const key = talkKey(video.posts);
		const project = moved?.pick === pick.key ? moved.project : undefined;
		shownThread.current = project
			? undefined
			: inputs.get(key)?.workspaceConversation;
		const subject: AiDockSubject = {
			lead: video.card,
			inputKey: project ? undefined : key,
			about: project || remote ? undefined : video.about,
			unavailable: remote ? ELSEWHERE : undefined,
			hold:
				!project && video.posts.some((post) => making.has(post))
					? MAKING
					: undefined,
			takeFocus: () => {
				const asked = takeFocus.current && project !== undefined;
				if (asked) takeFocus.current = false;
				return asked;
			},
		};
		const own: AiDockController = {
			...inside,
			projectId: project,
			conversationId: undefined,
			adopt: goTo,
			// a pick leaves the focus where it was pressed
			takeFocusRequest: () => false,
		};
		return { dock: own, subject, note: noteOf(project) };
	};

	// a column that slides shut keeps what it showed
	const drawn = useRef<ReturnType<typeof drawing>>(undefined);
	const panel: MetricsDock["panel"] = (video) => {
		const next = drawing(video);
		if (dock.open) drawn.current = next;
		const shown = !dock.open && drawn.current ? drawn.current : next;
		return (
			<AiDockColumn
				{...props}
				dock={{ ...shown.dock, open: dock.open }}
				subject={shown.subject}
				note={shown.note}
				busyThreads={busyThreads}
				onTurn={watch}
			/>
		);
	};

	const actions: VideoActions | undefined = remote
		? undefined
		: {
				async makeEdition({ video, post, picture, withoutDraftChanges }) {
					const key = talkKey(video);
					const input = latest.current.inputs.get(key);
					const conversation = input?.workspaceConversation;
					// words on their way or being answered: the first ones have no conversation yet for the daemon to
					// refuse by, so the card says that refusal here (a conversation that runs the daemon refuses too)
					if (input?.sent !== undefined)
						throw Object.assign(new Error(), { code: "pi_agent_busy" });
					const held = (now: ReadonlySet<string>, on: boolean) => {
						const next = new Set(now);
						for (const id of video) on ? next.add(id) : next.delete(id);
						return next;
					};
					setMaking((now) => held(now, true));
					try {
						const answer = await daemon.createEdition({
							post,
							...(conversation ? { conversation } : {}),
							...(withoutDraftChanges
								? { without_draft_changes: true as const }
								: {}),
						});
						const { id, name } = answer.project;
						const at = await daemon.getAgent(id).then(
							({ agent }) => agent.messages.length,
							() => 0,
						);
						// words that could not be carried stay with the video they were said about, and so does the input
						// of a conversation that is not the one the 새 판 was made with
						const changed =
							latest.current.inputs.get(key)?.workspaceConversation !==
							conversation;
						const reason =
							answer.conversation?.reason ??
							(changed ? LEFT_BEHIND : undefined);
						setMade((now) =>
							new Map(now).set(id, { of: video, name, picture, reason, at }),
						);
						if (!reason) setInputs((current) => moveInput(current, key, id));
						onReload?.();
						// a person who went on to another video meanwhile is left there
						if (video.includes(latest.current.pick ?? "")) {
							takeFocus.current = true;
							goTo(id);
						}
					} finally {
						setMaking((now) => held(now, false));
					}
				},
				async openProject(post) {
					const open = post.project?.id;
					if (open) return openWorkedOn(open);
					const { project } = await daemon.openPostProject(post.id);
					openWorkedOn(project.id);
					// the answer now has this project's id
					setReads((n) => n + 1);
				},
				made(video) {
					const last = [...made].findLast(([, edition]) =>
						edition.of.some((post) => video.includes(post)),
					);
					if (!last) return undefined;
					const [id, { name }] = last;
					if (moved?.pick === pick?.key && moved?.project === id)
						return undefined;
					return {
						name,
						show() {
							takeFocus.current = true;
							goTo(id);
						},
					};
				},
			};

	return {
		page: {
			pick: { value: pick, set: setPick },
			dock: {
				toggle: <AiDockToggle dock={toggled} />,
				panel,
			},
			actions,
			cards,
			reads,
		},
		noteOf,
	};
}
