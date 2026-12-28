// Offsets are textarea UTF-16 indices. Normalize only the search key, never the draft.
export interface SkillRange {
	start: number;
	end: number;
}

export function skillPrefix(value: string, start: number, end: number) {
	if (start !== end) return;
	const prefix = /(?:^|[\s([{])@([\p{L}\p{N}-]*)$/u.exec(
		value.slice(0, start),
	)?.[1];
	if (prefix === undefined) return;
	return { start: start - prefix.length - 1, end, query: prefix };
}

export function insertSkill(
	value: string,
	{ start, end }: SkillRange,
	name: string,
) {
	const left = value.slice(0, start);
	const right = value.slice(end);
	const before = left && !/\s$/u.test(left) ? " " : "";
	const after = /^\s/u.test(right) ? "" : " ";
	const head = `${left}${before}@${name}${after}`;
	return {
		draft: head + right,
		caret: head.length + (right.startsWith(" ") ? 1 : 0),
	};
}

// A handle that matches no skill is ordinary prompt text. In the separate
// search box Enter must never submit the surrounding composer.
export function skillPickerTakesKey(
	key: string,
	inline: boolean,
	hasMatch: boolean,
): boolean {
	if (key === "Escape") return true;
	if (key === "Enter") return hasMatch || !inline;
	return (
		hasMatch && (key === "Tab" || key === "ArrowUp" || key === "ArrowDown")
	);
}
