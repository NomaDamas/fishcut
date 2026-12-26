// The names of the languages a document can carry (glossary 언어판, #682), as the text panel and the phone's conversation
// show them. The editor no longer makes a language version from its own menu (#2166): a person asks the AI 작업실 for one
// (#2175), and the CLI has `create --from <project> --lang <xx>`.
export const LANGUAGE_LABEL: { [language: string]: string } = {
	ko: "한국어",
	en: "영어",
};
