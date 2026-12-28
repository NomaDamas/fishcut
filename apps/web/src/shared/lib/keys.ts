// Which keys the editor's shortcuts may take. A person typing in a field (a text or number input, a textarea, a
// select, an editable element, or the middle of an IME composition such as Korean) keeps every key; a slider or a
// checkbox keeps only the keys it uses itself (arrows, Home/End, Page keys), so Space, Delete and Cmd+Z still work
// after it was clicked. A listbox (the 검토 list, #766), a tab list (the tool tabs, the inspector's tabs, #1234) and a
// radio group (Radio, #1234: its radios are not <input>s) keep the same moving keys, so walking its rows, tabs or
// choices never nudges the selected picture on the canvas. A pane's splitter (Resizer, #1663) keeps them too: Left and
// Right move a side panel's edge and must not step the playhead. An open menu keeps every key pressed in it, and an open
// modal dialog every key pressed anywhere in the page (#2523). F6 is the one key a field, a slider or a list lets go
// (#1739: the region walk, `pages/editor/lib/regions.ts`).
//
// Space on a control (#1852): a button, link, summary, checkbox, radio, switch, option or menu item that the keyboard
// walked to (the last thing the person did to move the focus was Tab, not a press of the mouse) keeps Space, so it
// presses as a person who tabbed to it expects (WCAG 2.1.1). After a mouse press the focus sits on the button the
// click left it on, and Space still plays and pauses (CapCut식). :focus-visible cannot tell the two apart here: the
// browser turns it on for any focused element at the first key it gets, Space included. The timeline's own cells (a
// clip, a track head), its playhead and the tabs are not pressed by Space: it plays there, whichever way the focus
// got there.

import { settingsOf } from "./settings-nav.ts";

/** A native dialog that was opened with showModal. Not `:modal` alone: the element on the whole screen (전체 화면
 *  미리보기) matches that too, and its keys go on. `panel-keys.ts` builds its MODAL_LAYER on it. */
export const MODAL_DIALOG = "dialog:modal";

const TEXT_INPUTS = new Set([
	"",
	"text",
	"number",
	"search",
	"email",
	"url",
	"password",
	"tel",
	"date",
	"time",
	"datetime-local",
	"month",
	"week",
]);

const CONTROL_KEYS = new Set([
	"ArrowLeft",
	"ArrowRight",
	"ArrowUp",
	"ArrowDown",
	"Home",
	"End",
	"PageUp",
	"PageDown",
]);

/** What Space presses once the keyboard has focused it. */
const SPACE_PRESSES =
	'button, a[href], summary, [role="button"], [role="checkbox"], [role="radio"], [role="switch"], [role="option"], [role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"], input[type="checkbox"], input[type="radio"]';

/** The timeline's own focusable things and the tabs: Space plays there even when the keyboard focused them. */
const SPACE_PLAYS =
	'[role="gridcell"], [role="rowheader"], [role="row"], [role="slider"], [role="tab"]';

interface KeyLike {
	readonly key: string;
	readonly isComposing?: boolean;
	readonly target: EventTarget | null;
}

/** Pointer drags install a capture listener only while held; check that the settings screen is closed at the instant of Escape. */
export function isWorkEscape(e: Pick<KeyLike, "key">): boolean {
	return (
		e.key === "Escape" &&
		(typeof location === "undefined" || !settingsOf(location.hash))
	);
}

/** True when the key belongs to the focused element, so an editor shortcut must leave it alone. */
export function keyBelongsToField(e: KeyLike): boolean {
	if (e.isComposing) return true;
	if (typeof location !== "undefined" && settingsOf(location.hash)) return true;
	// a modal window owns every key, wherever the focus is: Tab past its last control leaves the focus on the body, and the
	// page's key listeners still hear what is pressed there. So the page is asked whether one is open, not the target
	// whether it sits in one, and no window has to say aria-modal (#2523)
	if (typeof document !== "undefined" && document.querySelector?.(MODAL_DIALOG))
		return true;
	const t = e.target as HTMLElement | null;
	if (!t || typeof t.tagName !== "string") return false;
	if (t.isContentEditable) return true;
	if (t.closest?.('[role="menu"]')) return true;
	// what is modal without showModal (a phone's full screen, the 찾기 창) says so itself
	if (t.closest?.('[aria-modal="true"]')) return true;
	// F6 and Shift+F6 walk the editor's regions (#1739): they type nothing, so a field, a slider or a list keeps no claim
	// on them and a person typing in the inspector leaves it with one press. A menu, a modal window, a text being
	// edited in place and the middle of an IME composition (all above) still keep them.
	if (e.key === "F6") return false;
	if (
		CONTROL_KEYS.has(e.key) &&
		(t.getAttribute?.("role") === "listbox" ||
			t.getAttribute?.("role") === "separator" ||
			!!t.closest?.('[role="listbox"]') ||
			!!t.closest?.('[role="tablist"]') ||
			!!t.closest?.('[role="radiogroup"]'))
	)
		return true;
	if (e.key === " " && keyboardFocusedControl(t)) return true;
	const tag = t.tagName;
	if (tag === "TEXTAREA" || tag === "SELECT") return true;
	if (tag === "INPUT") {
		const type = (t.getAttribute("type") ?? "").toLowerCase();
		return TEXT_INPUTS.has(type) || CONTROL_KEYS.has(e.key);
	}
	return false;
}

/** A control Space presses, reached by the keyboard, and not one of the timeline's own cells. */
function keyboardFocusedControl(t: HTMLElement): boolean {
	if (!keyboardNavigation) return false;
	if (!t.matches?.(SPACE_PRESSES) || t.matches(SPACE_PLAYS)) return false;
	return !t.closest?.('[role="gridcell"]');
}

/** True from a Tab until the next mouse press: the focus got where it is by the keyboard. */
let keyboardNavigation = false;

/** Sets how the focus is moving (for tests; the page tracks it itself with the two listeners below). */
export function setKeyboardNavigation(on: boolean): void {
	keyboardNavigation = on;
}

if (typeof window !== "undefined" && window.addEventListener) {
	window.addEventListener(
		"pointerdown",
		() => setKeyboardNavigation(false),
		true,
	);
	window.addEventListener(
		"keydown",
		(e) => {
			if (e.key === "Tab") setKeyboardNavigation(true);
		},
		true,
	);
}
