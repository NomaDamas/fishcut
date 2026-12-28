// Characters that are not drawn. Text from outside the program (a video's title or speech, an agent's answer) is
// refused or cleaned with these by every module that keeps such text (#2540).

// What is not drawn although Unicode may count it as a letter or a mark: a grapheme joiner, variation selectors,
// Hangul fillers, zero width characters.
const UNSEEN = /\p{Default_Ignorable_Code_Point}/gu;
// Control characters and line breaks (Cc, Zl, Zp), invisible marks such as direction overrides (Cf), and UNSEEN.
const HIDDEN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/u;

/** Whether `text` holds a control character, a line break or a character that is not drawn. */
export const hasHidden = (text: string): boolean => HIDDEN.test(text);

/**
 * `text` without what is not drawn: the form to compare two texts in, so that one cannot read as another word. An
 * emoji written with U+FE0F loses that selector.
 */
export const stripUnseen = (text: string): string => text.replace(UNSEEN, "");

/** `text` as one plain line to keep: what is not drawn gone, each control character and line break a space. */
export const plainLine = (text: string): string =>
	stripUnseen(text).replace(new RegExp(HIDDEN, "gu"), " ").trim();
