// The one input of 레퍼런스 찾기 (#2660): a link or words. The button says what pressing it does; a link that cannot be
// kept is not sent and the line under says why.
import { type FormEvent, type KeyboardEvent, useState } from "react";
import { useUnsentInput } from "@/shared/lib";
import { Button, LoaderIcon, SearchIcon } from "@/shared/ui";
import { askLabel, readInput, type Typed } from "../lib/input.ts";
import s from "./references.module.css";

/** Where the focus goes when what had it is gone. */
export const ASK_ID = "references-ask-input";

const FOLLOW_HINT =
	"서비스에서 실제로 팔로우하지 않고 이 앱에만 등록합니다. YouTube는 공개 채널 피드를 읽고, Instagram은 새로 고침을 누를 때만 읽고, TikTok은 읽을 수 없습니다.";

export function AskBar({
	busy,
	onSend,
}: {
	busy: boolean;
	/** True once it is taken: the text then leaves the input. */
	onSend(
		typed: Exclude<Typed, { kind: "empty" | "refused" }>,
	): Promise<boolean>;
}) {
	const [text, setText] = useState("");
	const [refused, setRefused] = useState<string | null>(null);
	useUnsentInput(text.trim() !== "");
	const typed = readInput(text);
	const send = async () => {
		if (busy || typed.kind === "empty") return;
		if (typed.kind === "refused") return setRefused(typed.reason);
		const sent = text;
		if (await onSend(typed)) setText((now) => (now === sent ? "" : now));
	};
	const submit = (event: FormEvent) => {
		event.preventDefault();
		void send();
	};
	// Enter while a Hangul syllable is being composed ends the syllable, it does not send
	const composing = (event: KeyboardEvent<HTMLInputElement>) => {
		if (
			event.key === "Enter" &&
			(event.nativeEvent.isComposing || event.keyCode === 229)
		)
			event.preventDefault();
	};
	return (
		<>
			<form className={s.ask} onSubmit={submit} data-testid="references-ask">
				<SearchIcon />
				<input
					type="text"
					id={ASK_ID}
					aria-label="링크를 붙이거나 말로 찾기"
					placeholder="링크를 붙이거나 말로 찾기"
					data-testid="references-input"
					autoComplete="off"
					spellCheck={false}
					value={text}
					onChange={(event) => {
						setText(event.target.value);
						setRefused(null);
					}}
					onKeyDown={composing}
				/>
				<Button
					type="submit"
					variant={typed.kind === "empty" ? "default" : "primary"}
					disabled={busy || typed.kind === "empty"}
					focusableWhenDisabled
					title={typed.kind === "account" ? FOLLOW_HINT : undefined}
					data-testid="references-send"
					icon={busy ? <LoaderIcon spinning /> : undefined}
				>
					{askLabel(typed)}
				</Button>
			</form>
			{typed.kind === "account" && <p className={s.hint}>{FOLLOW_HINT}</p>}
			{refused && (
				<p className={s.alert} role="alert" data-testid="references-refused">
					{refused}
				</p>
			)}
		</>
	);
}
