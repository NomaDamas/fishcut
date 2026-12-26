// 출처 표기 (glossary): the credit lines a publish's description carries for the fetched files the video uses, made
// from each asset's 출처 기록 (the shape is `SourceRecord` in kernel/license.ts; reading a document for them is
// `creditsOf` in document-credits.ts). A license whose credit is `required` (CC BY, CC BY-SA, NASA
// media, the Coverr API) always goes out (compose() appends any line the person's words do not already hold); every
// other allowed license (CC0, the Public Domain Mark, the Pexels License, ...) is only offered.
// One line is title, author, license and its address, the license's condition when it has one (CC BY-SA's
// 동일조건변경허락, NASA, 비상업 이용만: stated, never hidden), the source page, and what the video did to the file: "잘라 씀"
// ("trimmed" in an English document) when it plays only part of it, "고쳐 씀" ("modified") when it plays a file made from
// it (#2734; CC licenses ask for a notice of changes) (.agents/skills/fishcut/references/upload-copy.md). The list header and
// that marker follow the document's language (`CREDIT_WORDS`, `languageOfDocument`, #1726).
import { licenseInfoOf, type SourceRecord } from "../kernel/index.ts";

/** The words a 출처 표기 says itself, in one language (license names and conditions come from the 출처 기록). */
export interface CreditWords {
	/** The header line of the sources list, with its colon. */
	readonly header: string;
	/** The last part of a line whose file the video plays only in part. */
	readonly trimmed: string;
	/** The last part of a line whose file the video plays changed: reversed, its background removed, ... */
	readonly modified: string;
}

/** What the video did to the file besides playing it whole. */
export type CreditChange = Exclude<keyof CreditWords, "header">;

/** The one place these words live: Korean (`ko`), and English (`en`) for every other language. */
export const CREDIT_WORDS = {
	ko: { header: "출처:", trimmed: "잘라 씀", modified: "고쳐 씀" },
	en: { header: "Sources:", trimmed: "trimmed", modified: "modified" },
} as const satisfies { readonly [language: string]: CreditWords };

/**
 * The words for a language (a lowercase ISO 639 code, optionally with a region; the language of a document is
 * `languageOfDocument`: its `language`, else its script style's, else Korean). Unset or Korean (`ko`, `kor`, `ko-kr`)
 * gives the Korean words, so a Korean project says what it always said; any other language gives the English ones.
 */
export function creditWords(language: string | undefined): CreditWords {
	const base = language?.split("-")[0];
	return base === undefined || base === "ko" || base === "kor"
		? CREDIT_WORDS.ko
		: CREDIT_WORDS.en;
}

/** `CC-BY-4.0` -> `CC BY 4.0`, `LicenseRef-Pexels` -> `Pexels License`; an id outside the table stays as it is. */
export function licenseLabel(id: string): string {
	return licenseInfoOf(id)?.label ?? id;
}

/** YouTube refuses < and > anywhere in a description; a credit is one line. */
const clean = (s: string): string =>
	s.replace(/[<>]/g, "").replace(/\s+/g, " ").trim();

export function creditLine(
	record: SourceRecord,
	change: CreditChange | undefined,
	language?: string,
): string {
	const condition = licenseInfoOf(record.license_id)?.condition;
	return [
		`"${clean(record.title)}"`,
		clean(record.author),
		`${licenseLabel(record.license_id)} (${clean(record.license_url)})`,
		...(condition ? [condition] : []),
		clean(record.source_url),
		...(change ? [creditWords(language)[change]] : []),
	].join(", ");
}

/** Is this line the header of a sources list, in the words of any language? */
const isListHeader = (line: string): boolean =>
	Object.values(CREDIT_WORDS).some((w) => w.header === line.trimEnd());

/**
 * The description with every credit line it does not hold yet, at the end of its sources list: the list the
 * description already has (a `출처:` or `Sources:` header line, whatever the document's language), else a new list
 * under the header of `language` (`creditWords`).
 */
export function withCredits(
	description: string,
	lines: readonly string[],
	language?: string,
): string {
	const missing = lines.filter((l) => !description.includes(l));
	if (missing.length === 0) return description;
	const items = missing.map((l) => `- ${l}`).join("\n");
	const text = description.trimEnd();
	if (text.split("\n").some(isListHeader)) return `${text}\n${items}`;
	const { header } = creditWords(language);
	return text ? `${text}\n\n${header}\n${items}` : `${header}\n${items}`;
}
