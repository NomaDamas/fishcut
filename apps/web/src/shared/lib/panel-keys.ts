// What the side panels' toggle keys (the start window's sidebar, the AI 작업실) have in common (#2116).
import { MODAL_DIALOG } from "./keys.ts";

/** What owns the keys while it is open: a modal dialog (the rename dialog) and a menu (a project's menu). */
export const MODAL_LAYER = `${MODAL_DIALOG}, [aria-modal="true"], [role="menu"]`;
