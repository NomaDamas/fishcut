// The place in the video a prompt is about, in the prompt's own words (#2520): "(0:45에서) 자막이 겹쳐". Pi reads it as
// text, and the conversation shows it apart from what the person typed.
import { minuteText } from "@/shared/lib";

export const placeLabel = (us: number): string => `${minuteText(us)}에서`;

export const withPlace = (text: string, us: number): string =>
	`(${placeLabel(us)}) ${text}`;

const PLACE = /^\((\d+:\d{2}에서)\) /;

/** The place a sent prompt names, and the words after it. */
export function splitPlace(text: string): { place?: string; text: string } {
	const place = PLACE.exec(text)?.[1];
	return place ? { place, text: text.replace(PLACE, "") } : { text };
}
