// A phone's prompt (#2520), in the thumb's reach at the foot of the home and of a video's page: the words, a + for what goes
// with them, and one round button that sends, or stops Pi while it works. It keeps nothing: the words are the app's.
import { PI_AGENT_MAX_PROMPT_LENGTH } from "@fishcut/core/agent";
import {
	createContext,
	type FormEvent,
	type ReactNode,
	type RefCallback,
	type RefObject,
	useContext,
	useId,
	useLayoutEffect,
	useRef,
} from "react";
import { attachableFiles } from "@/features/edit";
import { standsOver } from "@/shared/lib";
import {
	ArrowUpIcon,
	glass,
	LoaderIcon,
	overWindow,
	StopIcon,
	thickGlass,
} from "@/shared/ui";
import type { Conversation } from "../model/use-conversation.ts";
import s from "./PhoneComposer.module.css";

const FootFloats = createContext(false);
/** Whether this stands in a foot that floats over a list. */
export const useFootFloats = (): boolean => useContext(FootFloats);

const overFoot = standsOver("--over-foot");
/** Under a list, and under what the window says of a press (`usePhoneNotice`). */
const overBoth: RefCallback<HTMLElement> = (box) => {
	const list = overFoot(box);
	const window = overWindow(box);
	return () => {
		list?.();
		window?.();
	};
};
/**
 * The foot of a phone's page: what is said about the prompt, the suggestions, the prompt. It floats over the page's list,
 * which goes on under it and leaves room for it at its end (`--over-foot`); `still` is a foot with nothing under it.
 */
export function PhoneFoot({
	still = false,
	children,
}: {
	still?: boolean;
	children: ReactNode;
}) {
	return (
		<FootFloats value={!still}>
			<div
				ref={still ? overWindow : overBoth}
				className={s.foot}
				data-still={still || undefined}
			>
				{children}
			</div>
		</FootFloats>
	);
}

/** Suggestions over the prompt, one row that slides sideways. */
export function PhoneChips({
	items,
	onPick,
}: {
	items: readonly { label: string; prompt: string }[];
	onPick(prompt: string): void;
}) {
	if (items.length === 0) return null;
	return (
		<ul className={s.chips} aria-label="추천 요청">
			{items.map(({ label, prompt }) => (
				<li key={label}>
					<button
						type="button"
						className={glass}
						onClick={() => onPick(prompt)}
					>
						{label}
					</button>
				</li>
			))}
		</ul>
	);
}

/** Why the prompt did not go, or cannot. */
export function PhonePromptNotes({
	talk,
	problem = talk.problem,
	wait,
}: {
	talk: Pick<
		Conversation,
		"problem" | "tooLong" | "models" | "explicit" | "modelId"
	>;
	problem?: string | null | undefined;
	/** Why the page itself holds the prompt back. */
	wait?: ReactNode;
}) {
	const { tooLong, models, explicit, modelId } = talk;
	return (
		<div className={s.notes}>
			{problem && (
				<p role="alert" className={thickGlass} data-kind="problem">
					{problem}
				</p>
			)}
			{tooLong && (
				<p role="status" className={thickGlass} data-kind="problem">
					프롬프트는 {PI_AGENT_MAX_PROMPT_LENGTH.toLocaleString("ko-KR")}
					자까지 보낼 수 있습니다.
				</p>
			)}
			{models && !modelId && (
				<p role="status" className={thickGlass}>
					{models.models.length === 0
						? "Pi에서 연결한 모델이 없습니다. Mac의 Fishcut 설정에서 모델을 연결하세요."
						: explicit
							? "선택한 모델을 사용할 수 없습니다. 모델을 다시 선택하세요."
							: "이 대화에 쓸 모델을 고르세요."}
				</p>
			)}
			{wait && (
				<p role="status" className={thickGlass}>
					{wait}
				</p>
			)}
		</div>
	);
}

const growsByItself =
	typeof CSS !== "undefined" && CSS.supports("field-sizing", "content");

export interface PhoneComposerProps {
	/** The words over a row of tools (the home), or everything on one line (a video's page). */
	look: "tall" | "line";
	field: RefObject<HTMLTextAreaElement | null>;
	value: string;
	onChange(text: string): void;
	placeholder: string;
	/** There are words, and they can go now. */
	ready: boolean;
	sending: boolean;
	onSend(): void;
	/** Pi works on this conversation: what stops it. */
	onStop?: (() => void) | undefined;
	/** Pictures and videos pasted into the words; without it the conversation takes none. */
	onFiles?: ((files: File[]) => void) | undefined;
	/** The + button. */
	lead: ReactNode;
	/** Beside it, where there is room: what the prompt is for. */
	tools?: ReactNode;
	/** Over the words: the place in the video they are about, the files that go with them. */
	over?: ReactNode;
}

export function PhoneComposer({
	look,
	field,
	value,
	onChange,
	placeholder,
	ready,
	sending,
	onSend,
	onStop,
	onFiles,
	lead,
	tools,
	over,
}: PhoneComposerProps) {
	const id = useId();
	const composing = useRef(false);
	// biome-ignore lint/correctness/useExhaustiveDependencies: the field's height follows its words
	useLayoutEffect(() => {
		const area = field.current;
		if (!area || growsByItself) return;
		area.style.height = "auto";
		area.style.height = `${area.scrollHeight}px`;
	}, [value, field]);
	const submit = (event: FormEvent) => {
		event.preventDefault();
		if (!ready) return;
		// the keyboard goes, and what Pi does with the words is in sight. Before the send: an input method that is still
		// composing writes its word as the field loses the focus, and that must not come back into an emptied field
		field.current?.blur();
		onSend();
	};
	const typed = value.trim() !== "";
	const buttons = (
		<div className={s.go}>
			{onStop && (
				<button
					type="button"
					className={s.round}
					data-kind="stop"
					aria-label="중지"
					disabled={sending}
					onClick={onStop}
				>
					<span>
						<StopIcon size={12} />
					</span>
				</button>
			)}
			{/* words typed while Pi works wait here: the button that would send them says so by being off, and the one beside
			    it still stops Pi */}
			{(!onStop || typed) && (
				<button
					type="submit"
					className={s.round}
					aria-label={sending ? "전송 중" : "전송"}
					disabled={!ready || sending}
				>
					<span>
						{sending ? (
							<LoaderIcon size={17} spinning />
						) : (
							<ArrowUpIcon size={18} />
						)}
					</span>
				</button>
			)}
		</div>
	);
	return (
		<form
			className={`${s.composer} ${glass}`}
			data-look={look}
			onSubmit={submit}
		>
			{over}
			{look === "line" && lead}
			<label className={s.hidden} htmlFor={id}>
				프롬프트
			</label>
			<textarea
				id={id}
				ref={field}
				rows={1}
				value={value}
				placeholder={placeholder}
				enterKeyHint="send"
				onChange={(event) => onChange(event.currentTarget.value)}
				onCompositionStart={() => {
					composing.current = true;
				}}
				onCompositionEnd={() => {
					composing.current = false;
				}}
				onPaste={(event) => {
					const files = attachableFiles(Array.from(event.clipboardData.files));
					if (!onFiles || files.length === 0) return;
					event.preventDefault();
					onFiles(files);
				}}
				onKeyDown={(event) => {
					if (
						event.key !== "Enter" ||
						event.shiftKey ||
						composing.current ||
						event.nativeEvent.isComposing ||
						event.keyCode === 229
					)
						return;
					event.preventDefault();
					event.currentTarget.form?.requestSubmit();
				}}
			/>
			{look === "line" ? (
				buttons
			) : (
				<div className={s.tools}>
					{lead}
					{tools}
					{buttons}
				</div>
			)}
		</form>
	);
}
