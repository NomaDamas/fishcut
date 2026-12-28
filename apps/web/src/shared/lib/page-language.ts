/** Whether the page is in English (`<html lang>`). */
export const inEnglish = () =>
	typeof document !== "undefined" &&
	document.documentElement.lang.startsWith("en");

/** The Korean words, or the English ones on an English page. */
export const tr = (ko: string, en: string) => (inEnglish() ? en : ko);
