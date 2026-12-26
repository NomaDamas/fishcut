// The names of a project's saved words (glossary 게시 글, 게시 글 변경 기록): one table. The daemon names a history step
// with it and the screen reads the steps saved before this table (their labels are English field keys). Pure and free of
// Node, so the screen can import it (`@fishcut/core/publishing/copy-labels`).

/** The fields of the saved words, by the key the store and the history labels used, with the name the screen shows. */
export const COPY_FIELD_NAMES = {
	title: "제목",
	description: "설명",
	tags: "태그",
	pinnedComment: "고정 댓글",
	pinnedTemplate: "고정 댓글 템플릿",
	overrides: "채널별 글",
} as const;

export type CopyField = keyof typeof COPY_FIELD_NAMES;

/** The fields in the order a step lists them. */
export const COPY_FIELDS = Object.keys(COPY_FIELD_NAMES) as CopyField[];

/** A step that changed no named field (the daemon's old default was `words`). */
export const COPY_DEFAULT_LABEL = "게시 글";

/** A step that restored an older step (the daemon's old label was `restore <index>`). */
export const COPY_RESTORE_LABEL = "이전 글로 되돌리기";

/** The name of a step that changed these fields. */
export function copyStepLabel(changed: readonly CopyField[]): string {
	return changed.length > 0
		? changed.map((field) => COPY_FIELD_NAMES[field]).join(", ")
		: COPY_DEFAULT_LABEL;
}

const isField = (key: string): key is CopyField =>
	Object.hasOwn(COPY_FIELD_NAMES, key);

/**
 * What the screen and the CLI show for a stored label: a label saved before this table (`title, description`, `words`,
 * `restore 2`) reads through the table, any other label (a person's own, or already a name) stays as it is.
 */
export function copyLabelText(label: string): string {
	if (label === "words") return COPY_DEFAULT_LABEL;
	if (/^restore \d+$/.test(label)) return COPY_RESTORE_LABEL;
	const keys = label.split(", ");
	return keys.every(isField)
		? keys.map((key) => COPY_FIELD_NAMES[key]).join(", ")
		: label;
}
