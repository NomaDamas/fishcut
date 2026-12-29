// The captions beside a picked video's curve (#2865): what was on the picture at a second, from the project its post was
// published from. That project is edited while the card stands, so each pick and each return to the window asks again. The
// last answer is kept for the life of the window: the card says it until the next one comes, and the graph's tip can say
// what the card has learnt, as nothing is asked by a pointer going by.
import { useEffect, useReducer } from "react";
import { daemon, type PostCaptionsAnswer } from "@/shared/api";
import { secondWord } from "./watch-words.ts";

export type Captions = {
	/** The lines to show; undefined where the answer has none, and then nothing is said about it. */
	lines: Extract<PostCaptionsAnswer, { lines: unknown }>["lines"] | undefined;
	/** The project's own length; undefined where it is not as long as the video now, and its seconds are not the video's. */
	projectSeconds: number | undefined;
};
type Lines = NonNullable<Captions["lines"]>;

/** What an answer says to the card. A project of the right length without words can still be opened at a second. */
export const captionsOf = (answer: PostCaptionsAnswer): Captions => ({
	lines: "lines" in answer ? answer.lines : undefined,
	projectSeconds:
		"project_seconds" in answer ? answer.project_seconds : undefined,
});

/**
 * The second of the project at a second of its video `length` long. The service rounds a length up and counts the curve on
 * that, so the two run apart towards the end; the caption lines are on the video's seconds already.
 */
export const projectSecond = (
	second: number,
	projectSeconds: number,
	length: number,
): number => (second * projectSeconds) / length;

/** The text on the picture at a second of a video `length` long; at the very end, the one it ends on. */
export function captionAt(
	lines: Lines,
	second: number,
	length: number,
): string | undefined {
	const at = Math.min(second, length - 0.05);
	return lines.findLast(
		(line) => line.start_seconds <= at + 0.01 && line.end_seconds > at,
	)?.text;
}

/** The texts between two seconds, without the ones that only touch the edge. */
export const captionsBetween = (lines: Lines, from: number, to: number) =>
	lines
		.filter(
			(line) => line.end_seconds > from + 0.2 && line.start_seconds < to - 0.2,
		)
		.map((line) => line.text)
		.join(" ");

/** The card's button: it says the card's own second, only while the project can be opened at it. */
export const openWords = (second: number | undefined): string =>
	second === undefined
		? "편집기에서 열기"
		: `편집기에서 ${secondWord(second)} 열기`;

const held = new Map<string, Captions>();
/** Which question each post's held answer is to. */
const heldOf = new Map<string, number>();
let questions = 0;

/** What this window has already learnt about a post; it asks nothing. */
export const knownCaptions = (postId: string): Captions | undefined =>
	held.get(postId);

/**
 * Every ask is a question of its own, as one still out may have been read before the project changed; its answer never
 * takes the place of a newer one's. A failure is said nowhere, and what was known stays. The same answer keeps its
 * object, so it draws nothing.
 */
async function ask(postId: string): Promise<void> {
	const question = ++questions;
	const answer = await daemon.postCaptions(postId).catch(() => undefined);
	if (!answer || question < (heldOf.get(postId) ?? 0)) return;
	heldOf.set(postId, question);
	const now = captionsOf(answer);
	if (JSON.stringify(now) !== JSON.stringify(held.get(postId)))
		held.set(postId, now);
}

/** The captions of a post, asked for now and whenever the window gets the focus back; undefined until they are known. */
export function useCaptions(postId: string | undefined): Captions | undefined {
	const [, arrived] = useReducer((n: number) => n + 1, 0);
	useEffect(() => {
		if (postId === undefined) return;
		let here = true;
		const again = () => {
			const before = held.get(postId);
			void ask(postId).then(() => {
				if (here && held.get(postId) !== before) arrived();
			});
		};
		again();
		window.addEventListener("focus", again);
		return () => {
			here = false;
			window.removeEventListener("focus", again);
		};
	}, [postId]);
	return postId === undefined ? undefined : knownCaptions(postId);
}
