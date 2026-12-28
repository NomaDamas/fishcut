// The language versions Pi made in a conversation (#2614): each is a video of its own, and the conversation stays with the
// one it was asked in.
import type { PiAgentState, PiLanguageVersion } from "@fishcut/core/agent";
import { LANGUAGE_LABEL } from "@/features/language-version";

const NONE: readonly PiLanguageVersion[] = [];

/** Those that stand under a message: a request's, under the last word about it. */
export function versionsUnder(
	messages: PiAgentState["messages"],
	index: number,
): readonly PiLanguageVersion[] {
	const next = messages[index + 1];
	if (next && next.role !== "user") return NONE;
	const asked = messages.findLast((m, i) => i <= index && m.role === "user");
	return asked?.language_versions ?? NONE;
}

/** 영어판, or 언어판 for a language without a name here. */
export const versionLabel = (language: string): string =>
	Object.hasOwn(LANGUAGE_LABEL, language)
		? `${LANGUAGE_LABEL[language]}판`
		: "언어판";
