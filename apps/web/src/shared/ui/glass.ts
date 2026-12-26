import s from "./Glass.module.css";

/** The class of a part that floats over something that scrolls (Glass.module.css). */
export const glass = s.glass ?? "";
/** Thicker, where small words are read: a sheet, a popover with a list of choices, a notice. */
export const thickGlass = `${s.glass} ${s.thick}`;
/** The class of the list that goes on under it. */
export const underGlass = s.under ?? "";
