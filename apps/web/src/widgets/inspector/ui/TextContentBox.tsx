// The words of one text segment as a text box: typing is one gesture from the first key to leaving the box (the
// document follows a moment later; the box keeps its own words meanwhile). #1010: like the text box on the preview,
// Esc drops the typing, Cmd/Ctrl+Enter keeps it, and both leave the field so the keys go back to the editor (Enter
// alone is a new line). The 글자 field and each 단락 of the 글자 조합 sub-tab use it.
import { useEffect, useRef, useState } from "react";
import { type DocumentEditor, type Gesture, setText } from "@/features/edit";

export function TextContentBox({
	segmentId,
	text,
	editor,
	testId,
	label,
	rows = 3,
}: {
	segmentId: string;
	text: string;
	editor: DocumentEditor;
	testId: string;
	label: string;
	rows?: number;
}) {
	const [draft, setDraft] = useState(text);
	const typing = useRef<Gesture | null>(null);
	useEffect(() => {
		if (!typing.current) setDraft(text);
	}, [text]);
	useEffect(
		() => () => {
			void typing.current?.commit();
			typing.current = null;
		},
		[],
	);
	return (
		<textarea
			className="insp-textarea"
			data-testid={testId}
			aria-label={label}
			rows={rows}
			value={draft}
			onChange={(e) => {
				const next = e.target.value;
				setDraft(next);
				typing.current ??= editor.gesture("글자 고치기");
				typing.current.update(setText(segmentId, next));
			}}
			onKeyDown={(e) => {
				if (e.nativeEvent.isComposing) return;
				if (e.key === "Escape") {
					e.preventDefault();
					e.stopPropagation();
					const g = typing.current;
					typing.current = null;
					void g?.cancel();
					setDraft(text);
					e.currentTarget.blur();
				} else if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
					e.preventDefault();
					e.currentTarget.blur();
				}
			}}
			onBlur={() => {
				const g = typing.current;
				typing.current = null;
				void g?.commit();
			}}
		/>
	);
}
