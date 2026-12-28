// What the buttons of the picked video's card have come to (#2658). The app holds it for the life of the window: a
// result that came while its video was not picked, or while another page was on screen, waits for that video, and letting
// go of a video forgets what its card has said.
import { useCallback, useState } from "react";
import { cardError, DRAFT_NEWER } from "./card-errors.ts";

/** What the card's buttons have come to for one video. */
export interface CardState {
	busy?: "edition" | "open" | undefined;
	error?: string | undefined;
	/** A linked CapCut draft is newer: the person says whether to make the 새 판 all the same. */
	askDraft?: boolean | undefined;
}

const FAILED = {
	edition: "새 판을 만들지 못했습니다.",
	open: "프로젝트를 열지 못했습니다.",
};

/** The posts of one video, the first published first. */
type Posts = readonly string[];

type Kept = CardState & { of: Posts };

/** `picked` is the post that names the pick. A video is told by its first post, and by any of them when picked. */
export function useCardStates(picked: string | undefined) {
	const [states, setStates] = useState<ReadonlyMap<string, Kept>>(new Map());
	const [last, setLast] = useState(picked);
	if (last !== picked) {
		setLast(picked);
		if (last !== undefined)
			setStates(
				(now) =>
					new Map(
						[...now].filter(
							([, { busy, of }]) =>
								busy ||
								!of.includes(last) ||
								(picked !== undefined && of.includes(picked)),
						),
					),
			);
	}
	const say = useCallback(
		(video: Posts, state: CardState) =>
			setStates((now) =>
				new Map(now).set(video[0] as string, { ...state, of: video }),
			),
		[],
	);
	const press = useCallback(
		(video: Posts, busy: "edition" | "open", action: () => Promise<void>) => {
			say(video, { busy });
			void action().then(
				() => say(video, {}),
				(error) => {
					say(
						video,
						error?.code === DRAFT_NEWER
							? { askDraft: true }
							: { error: cardError(error, FAILED[busy]) },
					);
				},
			);
		},
		[say],
	);
	return {
		of: (video: Posts): CardState => states.get(video[0] as string) ?? {},
		say,
		press,
	};
}
export type CardStates = ReturnType<typeof useCardStates>;
