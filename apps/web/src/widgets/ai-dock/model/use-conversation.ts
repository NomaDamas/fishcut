// One conversation with Pi as a screen reads and drives it: the state the daemon answers, polled while a turn runs, and
// what a person does with it (send, stop, attach). It draws nothing: the dock (ui/AiDock.tsx) and a phone's page
// (ui/PhoneConversation.tsx) lay it out. The typed text and the requests in flight are the app's (`inputs`, `activity`),
// so they outlive the screen. A screen may go to another conversation without mounting again: what was read is kept with
// the conversation it was read of (`inputKey`).
import {
	PI_AGENT_MAX_PROMPT_LENGTH,
	type PiAgentCatalog,
	type PiAgentState,
	type PiPermissionMode,
} from "@fishcut/core/agent";
import {
	type ClipboardEvent,
	type Dispatch,
	type SetStateAction,
	useCallback,
	useEffect,
	useRef,
	useState,
} from "react";
import { attachableFiles } from "@/features/edit";
import { DaemonError, daemon, type PromptAbout } from "@/shared/api";
import { errorMessage } from "@/shared/lib";
import { onAgentModelsChanged } from "@/shared/lib/agent-models.ts";
import { whileLive } from "@/shared/lib/while-live.ts";
import type { AgentActivity } from "./agent-activity.ts";
import { attachMedia } from "./attach-media.ts";
import { filesOnTheirWay, stopFiles } from "./prompt-files.ts";
import { sendPrompt } from "./send-prompt.ts";
import {
	type AgentWorkspaceInput,
	afterSent,
	draftAfterStop,
	draftAfterTurn,
	EMPTY_INPUT,
	filesGoTo,
	handoffInput,
	type Inputs,
	type UpdateInput,
	withSentBack,
} from "./workspace-input.ts";

const POLL_MS = 800;

/** What the daemon said, and the conversation (`inputKey`) it said it of. */
interface Snapshot {
	of: string | undefined;
	agent: PiAgentState;
}

interface AgentIssue {
	of: string | undefined;
	message: string;
}

/** `update` for the app's inputs: one conversation's input changed from what it is at that moment. */
export function useUpdateInput(
	setInputs: Dispatch<SetStateAction<Inputs>>,
): UpdateInput {
	return useCallback(
		(key, update) =>
			setInputs((current) =>
				new Map(current).set(key, update(current.get(key) ?? EMPTY_INPUT)),
			),
		[setInputs],
	);
}

export interface ConversationOptions {
	/**
	 * The project the conversation is about. Undefined is a conversation that has none yet, or, where none may start
	 * (`startsVideo`), nothing to read: a phone's page that does not know its conversation or whether it may ask.
	 */
	projectId: string | undefined;
	/**
	 * Which conversation of the project; undefined is its first one. Without a project it is the one a phone began a
	 * video with; the dock's is in its input (`workspaceConversation`).
	 */
	conversationId: string | undefined;
	/** The key of what the person types here (`inputKeyOf`, or `slot`). */
	inputKey: string | undefined;
	/** The name the conversation without a project is kept under (`AiDockProps.slot`); unset is the one the home shares. */
	slot?: string | undefined;
	/** A conversation without a project may go on here: not in an editor, nor where the caller asks for a video first. */
	startsVideo: boolean;
	/** A paired phone's port: its upload registers the file by itself. */
	workspacePhone: boolean;
	inputs: Inputs;
	setInputs: Dispatch<SetStateAction<Inputs>>;
	activity: AgentActivity;
	/** The window was looked at again: the lists beside the conversation may be out of date. */
	onReload?: (() => void) | undefined;
	/** Pi made this project and the conversation goes on in it. */
	onCreated?: ((id: string) => void) | undefined;
	/** What a conversation without a project is about, sent with each prompt (#2658, #2660). */
	about?: PromptAbout | undefined;
	/** The start window's conversations known to be answering: while one other than this answers, this one cannot send. */
	busyThreads?: readonly string[] | undefined;
	/** A turn of this conversation was started or seen running. */
	onTurn?:
		| ((projectId: string | undefined, conversationId: string) => void)
		| undefined;
}

export function useConversation({
	projectId,
	conversationId,
	inputKey,
	slot,
	startsVideo,
	workspacePhone,
	inputs,
	setInputs,
	activity,
	onReload,
	onCreated,
	about,
	busyThreads,
	onTurn,
}: ConversationOptions) {
	const [snapshot, setSnapshot] = useState<Snapshot>();
	const [catalog, setCatalog] = useState<PiAgentCatalog>();
	const [readError, setReadError] = useState<AgentIssue>();
	const [refreshed, setRefreshed] = useState(0);
	const refresh = useCallback(() => setRefreshed((n) => n + 1), []);
	const active = useRef(true);
	const shown = useRef(inputKey);
	const aboutPicked = about !== undefined;
	// a request is in flight, even one sent before this panel was closed and opened again: of any conversation of the project,
	// which takes no other prompt meanwhile, and of this very one
	const claim = projectId ?? slot;
	const pending = activity.busy(claim);
	const sending = activity.sending(inputKey);
	// a read that started before a request must not answer after it; reads of an unmounted panel are dropped by their own cleanup
	const revision = useRef(0);
	const input = inputs.get(inputKey) ?? EMPTY_INPUT;
	// the daemon has the request and will answer with the conversation: what it says before that is not read. Files that go
	// before the words may take minutes (#2718), and leave the conversation as it is until they are there.
	const asked = sending && filesOnTheirWay(input) === undefined;
	const thread = projectId
		? conversationId
		: startsVideo
			? (conversationId ?? input.workspaceConversation)
			: undefined;
	const updateInput = useUpdateInput(setInputs);
	const patchInput = (patch: Partial<AgentWorkspaceInput>) =>
		updateInput(inputKey, (current) => ({ ...current, ...patch }));
	// without a project only a conversation that has started has a state: a new one never shows the last one's
	const agent =
		snapshot?.of === inputKey && (projectId || thread)
			? snapshot?.agent
			: undefined;
	const agentError =
		readError?.of === inputKey ? readError?.message : undefined;
	const running = agent?.running ?? false;
	const otherRunning =
		!running &&
		(!!agent?.project_running ||
			(!projectId && !!busyThreads?.some((busy) => busy !== thread)));
	const models = projectId ? agent : (agent ?? catalog);
	const inherited =
		agent?.effective_default_model === undefined
			? models?.model
			: agent.effective_default_model;
	const explicit =
		input.model === undefined ? agent?.project_model : input.model;
	const selectedModel = explicit ?? inherited;
	const modelId = models?.models.find((item) => item.id === selectedModel)?.id;
	const defaultLabel = models?.models.find(
		(item) => item.id === inherited,
	)?.label;
	const availableThinking =
		agent?.available_thinking_levels ??
		catalog?.available_thinking_levels ??
		[];
	const inheritedThinking =
		agent?.effective_default_thinking_level === undefined
			? (agent?.thinking_level ?? catalog?.thinking_level ?? null)
			: agent.effective_default_thinking_level;
	const explicitThinking =
		input.thinkingLevel === undefined
			? (agent?.project_thinking_level ?? null)
			: input.thinkingLevel;
	const permissionMode =
		projectId || thread
			? agent?.permission_mode
			: catalog?.default_permission_mode;
	const tooLong = input.draft.trim().length > PI_AGENT_MAX_PROMPT_LENGTH;

	const seenThread = agent?.conversation_id ?? thread;
	useEffect(() => {
		if (running && seenThread) onTurn?.(projectId, seenThread);
	}, [running, projectId, seenThread, onTurn]);

	useEffect(() => onAgentModelsChanged(refresh), [refresh]);

	const { holds, onAnswer } = activity;
	useEffect(
		() =>
			onAnswer((of, answer) => {
				if (shown.current === of) setSnapshot({ of, agent: answer });
			}),
		[onAnswer],
	);

	useEffect(() => {
		active.current = true;
		return () => {
			active.current = false;
		};
	}, []);

	useEffect(() => {
		shown.current = inputKey;
	}, [inputKey]);

	useEffect(() => {
		const reread = () => {
			if (document.visibilityState === "visible" && !running && !asked) {
				refresh();
				onReload?.();
			}
		};
		window.addEventListener("focus", reread);
		document.addEventListener("visibilitychange", reread);
		return () => {
			window.removeEventListener("focus", reread);
			document.removeEventListener("visibilitychange", reread);
		};
	}, [running, asked, onReload, refresh]);

	// biome-ignore lint/correctness/useExhaustiveDependencies: refreshed rereads the Pi model list after CLI configuration changes.
	useEffect(() => {
		// the model list for a new conversation; without one there is nothing to choose a model for
		if (projectId || thread || sending || !startsVideo) return;
		return whileLive(
			daemon.agentModels(),
			(next) => {
				setCatalog(next);
				setReadError(undefined);
			},
			(error) => {
				setCatalog(undefined);
				setReadError({ of: inputKey, message: errorMessage(error) });
			},
		);
	}, [projectId, thread, inputKey, sending, refreshed, startsVideo]);

	// biome-ignore lint/correctness/useExhaustiveDependencies: running seeds a retry after a known active turn. The polling loop tracks changes, and refreshed is the manual/foreground trigger. The end of any request of the project reads again, whatever was drawn while it went.
	useEffect(() => {
		if ((!projectId && !thread) || asked) return;
		let ignore = false;
		let wasRunning = running || otherRunning;
		let timer: ReturnType<typeof setTimeout> | undefined;
		const startRevision = revision.current;
		const read = async () => {
			// an answer from before a request began or ended is old: that change reads again
			const held = holds(inputKey);
			const late = () =>
				ignore ||
				startRevision !== revision.current ||
				held !== holds(inputKey);
			try {
				const { agent: next } = await daemon.getAgent(projectId, thread);
				if (late()) return;
				wasRunning = next.running || !!next.project_running;
				setSnapshot({ of: inputKey, agent: next });
				setReadError(undefined);
				if (wasRunning) timer = setTimeout(read, POLL_MS);
				// words that still wait for their files are not over
				else if (!held)
					setInputs((current) => {
						const input = current.get(inputKey);
						if (input?.sent === undefined) return current;
						return new Map(current).set(
							inputKey,
							afterSent(input, draftAfterTurn(input, next)),
						);
					});
			} catch (error) {
				if (late()) return;
				// A conversation about something picked (the ones with an `about`) that the daemon no longer has would
				// leave its prompt off for good: the input lets go of the id, and the next words start a new one
				if (
					aboutPicked &&
					!projectId &&
					thread &&
					error instanceof DaemonError &&
					error.code === "pi_conversation_not_found"
				) {
					setSnapshot(undefined);
					setReadError(undefined);
					setInputs((current) => {
						const held = current.get(inputKey);
						if (held?.workspaceConversation !== thread) return current;
						const { workspaceConversation: _gone, ...rest } = held;
						return new Map(current).set(inputKey, rest);
					});
					return;
				}
				setReadError({ of: inputKey, message: errorMessage(error) });
				if (wasRunning) timer = setTimeout(read, POLL_MS);
			}
		};
		void read();
		return () => {
			ignore = true;
			clearTimeout(timer);
		};
	}, [
		projectId,
		thread,
		inputKey,
		pending,
		sending,
		asked,
		refreshed,
		holds,
		setInputs,
	]);

	/** Attaches one picture or video; false when it did not go in (the error is on the composer). */
	const attach = async (file: File): Promise<boolean> =>
		!!projectId &&
		!input.importing &&
		attachMedia({
			projectId,
			file,
			phonePort: workspacePhone,
			inputKey,
			updateInput,
		});

	// Cmd+V in the prompt (#2399): pictures and videos on the clipboard are attached as the attach button does, one after
	// the other, and stop at the first that fails. The paste is left alone when the button would be off or the clipboard
	// holds no picture or video, so words paste as words.
	const pasteAttach = (event: ClipboardEvent<HTMLTextAreaElement>) => {
		if (!projectId || input.importing || pending || agent?.pending_approval)
			return;
		const files = attachableFiles(Array.from(event.clipboardData.files));
		if (files.length === 0) return;
		event.preventDefault();
		void (async () => {
			for (const file of files) if (!(await attach(file))) break;
		})();
	};

	/** Whether `text` may go now. */
	const canSend = (text: string): boolean =>
		text.trim() !== "" &&
		!input.importing &&
		!!modelId &&
		!tooLong &&
		!running &&
		!otherRunning &&
		!agent?.pending_approval &&
		(!!projectId || startsVideo);

	/**
	 * Sends the draft, or `text` in its place (the draft with the place in the video before it, a suggestion). False when
	 * there is nothing to send or it cannot go now: then nothing has changed.
	 */
	const send = (text = input.draft): boolean => {
		if (!canSend(text)) return false;
		// the claim is app-wide: a send that started before this panel was closed and opened again still holds it
		const sent = sendPrompt({
			projectId,
			conversation: thread,
			inputKey,
			slot,
			updateInput,
			text,
			files: input.files,
			phonePort: workspacePhone,
			model: input.model,
			thinkingLevel: input.thinkingLevel,
			about: projectId ? undefined : about,
			activity,
			// also a turn that ended before it could be read, and one of a screen that is gone by now
			onTurn: (id) => onTurn?.(projectId, id),
		});
		if (sent) revision.current++;
		return sent;
	};

	/**
	 * Sends the draft into the turn that runs (추가 지시, #2585). For this Mac's own window alone: the turn may have been given
	 * this Mac's shell and files, and the daemon takes no such words from another device. False as in `send`.
	 */
	const steer = (): boolean => {
		const text = input.draft.trim();
		if (!running || !text || input.importing || tooLong) return false;
		if (!activity.begin(claim, inputKey)) return false;
		revision.current++;
		patchInput({ draft: "", sent: input.draft, error: undefined });
		const run = async () => {
			let error: string | undefined;
			try {
				const answer = await daemon.steerAgent(
					projectId,
					text,
					"steer",
					thread,
				);
				if (active.current && shown.current === inputKey)
					setSnapshot({ of: inputKey, agent: answer.agent });
			} catch (failure) {
				error = errorMessage(failure);
			} finally {
				updateInput(inputKey, (current) => ({
					...current,
					draft: error === undefined ? current.draft : withSentBack(current),
					sent: undefined,
					error,
				}));
				activity.end(inputKey);
			}
		};
		void run();
		return true;
	};

	// The Pi tool may create a project during the turn. Wait for the final
	// state before handing off so the transcript is available in the project.
	const createdId =
		!projectId &&
		thread &&
		!running &&
		!sending &&
		(!agent?.conversation_id || agent.conversation_id === thread)
			? agent?.created_project_id
			: undefined;
	useEffect(() => {
		if (!createdId || !thread) return;
		setInputs((current) => handoffInput(current, thread, createdId));
		setSnapshot(undefined);
		onCreated?.(createdId);
	}, [createdId, thread, setInputs, onCreated]);

	const cancel = async () => {
		if (stopFiles(inputKey)) return;
		if (!projectId && !thread) return;
		if (!activity.begin(claim, inputKey, "stop")) return;
		revision.current++;
		patchInput({ error: undefined });
		try {
			const answer = await daemon.cancelAgent(projectId, thread);
			updateInput(inputKey, (current) =>
				afterSent(current, draftAfterStop(current)),
			);
			if (active.current && shown.current === inputKey) {
				setSnapshot({ of: inputKey, agent: answer.agent });
			}
		} catch (error) {
			patchInput({ error: errorMessage(error) });
		} finally {
			activity.end(inputKey);
		}
	};

	/** Sets the 권한 모드 (#2572), also while a turn runs. Before the first prompt the conversation is made for it. */
	const setPermissionMode = async (mode: PiPermissionMode) => {
		if (!activity.begin(claim, inputKey)) return;
		revision.current++;
		patchInput({ error: undefined });
		try {
			let target = thread;
			if (!projectId && !target) {
				target = (await daemon.newAgentConversation(undefined)).agent
					.conversation_id;
				if (!target) throw new Error("새 대화를 열 수 없습니다.");
			}
			const answer = await daemon.setPermissionMode(projectId, mode, target);
			if (!projectId) patchInput({ workspaceConversation: target });
			if (active.current && shown.current === inputKey)
				setSnapshot({ of: inputKey, agent: answer.agent });
		} catch (error) {
			patchInput({ error: errorMessage(error) });
		} finally {
			activity.end(inputKey);
		}
	};

	return {
		/** The conversation as the daemon knows it; undefined is the project's first one, or none yet. */
		thread,
		input,
		patchInput,
		updateInput,
		/** What the daemon last said of the conversation; undefined until it has. */
		agent,
		agentError,
		/** The line over the prompt: what went wrong with the input, the read or the last answer. */
		problem: input.error ?? agentError ?? agent?.error,
		running,
		/** A prompt or a stop is on its way, here or in another conversation of the project: no other prompt can go. */
		pending,
		/** It is this conversation's own. */
		sending,
		/** Files of another conversation's request are on their way: that is what this one waits for, and it takes long. */
		filesAhead: !sending && filesGoTo(inputs, projectId),
		/** Pi answers in another conversation of the same project. */
		otherRunning,
		models,
		/** The model chosen for this conversation; null follows the default. */
		explicit,
		/** The one the person or the default names, also when it cannot be used. */
		selectedModel,
		/** The model the next prompt goes to; undefined while none can be used. */
		modelId,
		defaultLabel,
		/** The levels of 추론 강도 the model has. */
		availableThinking,
		inheritedThinking,
		/** The one chosen for this conversation; null follows the default. */
		explicitThinking,
		/** 권한 모드; the daemon tells it only where a person may set it, so undefined is a conversation without one. */
		permissionMode,
		setPermissionMode,
		tooLong,
		attach,
		pasteAttach,
		canSend,
		send,
		steer,
		cancel,
		/** Reads the conversation and the models again. */
		refresh,
		/** Counts those reads, for what else a screen reads along. */
		refreshed,
	};
}

export type Conversation = ReturnType<typeof useConversation>;

const READ_AGAIN_MS = 3000;

/** A phone's network comes and goes: a read that failed is made again until it answers. */
export function useReadAgain({
	agentError,
	refreshed,
	refresh,
}: Pick<Conversation, "agentError" | "refreshed" | "refresh">): void {
	// biome-ignore lint/correctness/useExhaustiveDependencies: each read counts up `refreshed`; one that failed too waits again
	useEffect(() => {
		if (!agentError) return;
		const timer = setTimeout(refresh, READ_AGAIN_MS);
		return () => clearTimeout(timer);
	}, [agentError, refreshed, refresh]);
}
