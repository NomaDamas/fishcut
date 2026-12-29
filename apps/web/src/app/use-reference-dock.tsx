// The AI 작업실 beside 레퍼런스 찾기 (#2660). A post attached from 둘러보기 stands as a card at the top of the dock, over a
// conversation of its own that names the post to Pi. The daemon keeps "this post" in a conversation until another one
// is named, so letting go has to leave that conversation: the usual one never hears of the post.
import type { BrowseRow } from "@fishcut/core/discovery/browse";
import {
	type Dispatch,
	type SetStateAction,
	useCallback,
	useEffect,
	useRef,
	useState,
} from "react";
import { AttachedCard } from "@/pages/references";
import {
	AI_DOCK_ID,
	AiDockColumn,
	type AiDockController,
	type AiDockNote,
	type AiDockSubject,
	AiDockToggle,
	attachedKeyOf,
	handoffInput,
	isAttachedKey,
	useTurnWatch,
} from "@/widgets/ai-dock";
import { madeProject } from "./turn-handoff.ts";
import { useHeldDock } from "./use-held-dock.ts";

type DockProps = Omit<
	Parameters<typeof AiDockColumn>[0],
	"dock" | "subject" | "note" | "busyThreads" | "onTurn"
>;

/** The focus is with the dock: in it (or in its drawer), or already lost with what it held. */
function focusIsWithTheDock(): boolean {
	const active = document.activeElement;
	const dock = document.getElementById(AI_DOCK_ID);
	return (
		!active ||
		active === document.body ||
		!!(dock?.closest("dialog") ?? dock)?.contains(active)
	);
}

export function useReferenceDock({
	here,
	dock,
	attached,
	setAttached,
	props,
	noteOf,
}: {
	/** 레퍼런스 찾기 of this computer is on screen. */
	here: boolean;
	/** The start window's dock. */
	dock: AiDockController;
	/** The post as it was when it was attached: the list reads again and filters, and the row may leave it. */
	attached: BrowseRow | undefined;
	setAttached: Dispatch<SetStateAction<BrowseRow | undefined>>;
	/** What the dock takes on every view of the start window. */
	props: DockProps;
	/** What the screen says in a project's conversation, whichever view is beside it. */
	noteOf(projectId: string | undefined): AiDockNote | undefined;
}) {
	const [moved, setMoved] = useState<{ post: string; project: string }>();
	const [answered, setAnswered] = useState(0);
	const { inputs, setInputs, onReload } = props;
	const { watch, busyThreads } = useTurnWatch((turn, agent) => {
		setAnswered((n) => n + 1);
		// the post may be let go of, or another attached, before its conversation has made its project
		const made = madeProject(turn, agent, inputs, isAttachedKey);
		if (!made) return;
		if (attached && made.key === attachedKeyOf(attached.id)) {
			setMoved({ post: attached.id, project: made.project });
			dock.setProjectId(made.project);
		}
		setInputs((current) =>
			handoffInput(current, turn.conversationId, made.project),
		);
		onReload?.();
	});
	// attaching puts the cursor in the prompt: there is nothing else to do next
	const wantsPrompt = useRef(false);
	// where the focus goes once the post is let go of: the button it was attached with, else the toolbar's
	const back = useRef<{ post: string; toolbar: HTMLElement | null }>(undefined);
	const letGo = useCallback(() => {
		if (attached && focusIsWithTheDock())
			back.current = {
				post: attached.id,
				// it says it controls the dock only while the dock is open
				toolbar: document.querySelector(`[aria-controls="${AI_DOCK_ID}"]`),
			};
		setAttached(undefined);
	}, [attached, setAttached]);
	// after the card is gone and a drawer has closed: a modal drawer keeps the focus inside until then
	useEffect(() => {
		const to = back.current;
		if (attached || !to) return;
		back.current = undefined;
		const button = document.querySelector<HTMLElement>(
			`[data-id="${CSS.escape(to.post)}"] [data-testid="card-action"]`,
		);
		(button ?? to.toolbar)?.focus({ preventScroll: true });
	}, [attached]);
	// a move to a new project lasts as long as its post is attached
	if (moved && moved.post !== attached?.id) setMoved(undefined);
	const { toggled, inside, whileShutting } = useHeldDock({
		dock: attached ? { ...dock, open: true } : dock,
		holding: attached !== undefined,
		here,
		letGo,
		returnsFocus: true,
	});

	/** What the dock draws for the attached post, or for none. */
	const drawing = () => {
		if (!attached)
			return {
				dock: inside,
				subject: undefined,
				note:
					dock.conversationId === undefined
						? noteOf(dock.projectId)
						: undefined,
			};
		const post = attached.id;
		const project = moved?.post === post ? moved.project : undefined;
		const subject: AiDockSubject = {
			lead: <AttachedCard row={attached} />,
			inputKey: project ? undefined : attachedKeyOf(post),
			placeholder: "이 글에 대해 말하기",
			about: project ? undefined : { reference: post },
			takeFocus: () => {
				const asked = wantsPrompt.current;
				wantsPrompt.current = false;
				return asked;
			},
		};
		const own: AiDockController = {
			...inside,
			projectId: project,
			conversationId: undefined,
			// the conversation made a project of its own: the dock goes on there with the card
			adopt: (id) => {
				setMoved({ post, project: id });
				dock.setProjectId(id);
			},
			// the prompt takes the focus when a post is attached (`takeFocus`), not when the dock is opened
			takeFocusRequest: () => false,
		};
		return { dock: own, subject, note: undefined };
	};
	const shown = whileShutting(drawing());

	/** A copy, so that attaching the post that is attached already is a change too and reaches the prompt. */
	const attach = (row: BrowseRow) => {
		wantsPrompt.current = true;
		setAttached({ ...row });
	};

	return {
		attach,
		/** Counts the answers that ended: the page reads again at each. */
		answered,
		toggle: <AiDockToggle dock={toggled} />,
		panel: (
			<AiDockColumn
				{...props}
				dock={{ ...shown.dock, open: toggled.open }}
				subject={shown.subject}
				note={shown.note}
				busyThreads={busyThreads}
				onTurn={watch}
			/>
		),
	};
}
