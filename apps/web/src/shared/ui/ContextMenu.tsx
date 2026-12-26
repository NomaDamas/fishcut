// A right-click menu (glossary 타임라인 메뉴, CapCut식, #1168): groups split by separators or named by a heading, submenus,
// disabled items with the reason as a tooltip, checked items (on their own, or one of several: `radio`) and shortcuts on
// the right. It also opens under a button (`opener`, #2471; MenuButton below): presses on that button are the button's,
// scrolling elsewhere leaves it open, and the button gets the focus back. It opens at the pointer and stays inside the
// window (a submenu opens to the left when there is no room on the right). Keys: arrows move (Right opens a submenu,
// Left closes it), Home/End, Enter or Space picks, Escape closes the submenu or the menu, Tab closes. A pointer press
// outside, a scroll, a resize or the window losing focus closes it.
import {
	type ButtonHTMLAttributes,
	Fragment,
	type KeyboardEvent,
	type ReactNode,
	type RefObject,
	useEffect,
	useId,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { createPortal } from "react-dom";
import { useWorkspacePaneVisible } from "../lib/workspace-pane.ts";
import { CheckIcon, NextIcon } from "./icons.tsx";

export type MenuEntry = MenuSeparator | MenuHeading | MenuItem;

export interface MenuSeparator {
	readonly kind: "separator";
}

/** Names the items under it, up to the next heading or separator. */
export interface MenuHeading {
	readonly kind: "heading";
	readonly label: string;
}

export interface MenuItem {
	readonly kind: "item";
	/** What the pick reports; also the test hook `menu-item-<id>`. */
	readonly id: string;
	readonly label: string;
	/** A picture before the label (a service's logo). */
	readonly icon?: ReactNode;
	/** A few quiet words on the right: what the choice is for. */
	readonly hint?: string;
	/** It takes something away (연결 해제, 지우기). */
	readonly danger?: boolean;
	readonly shortcut?: string;
	readonly disabled?: boolean;
	/** Why it is off (the tooltip of a disabled item). */
	readonly reason?: string;
	readonly checked?: boolean;
	/** The checked item is one choice among its neighbours (`menuitemradio`); the menu opens on it. */
	readonly radio?: boolean;
	readonly submenu?: readonly MenuEntry[];
}

export const separator: MenuSeparator = { kind: "separator" };

const MARGIN = 8;

/** Clamp a box of size w x h wanted at (x, y) inside the window. */
export function clampToWindow(
	x: number,
	y: number,
	w: number,
	h: number,
	win: { width: number; height: number },
): { left: number; top: number } {
	return {
		left: Math.max(MARGIN, Math.min(x, win.width - w - MARGIN)),
		top: Math.max(MARGIN, Math.min(y, win.height - h - MARGIN)),
	};
}

/** Where a submenu goes beside its item: right of the menu, else left of it, then clamped. */
export function submenuPlace(
	item: { left: number; right: number; top: number },
	w: number,
	h: number,
	win: { width: number; height: number },
): { left: number; top: number; side: "right" | "left" } {
	const right = item.right + w + MARGIN <= win.width;
	const x = right ? item.right - 2 : item.left - w + 2;
	return {
		...clampToWindow(x, item.top - 4, w, h, win),
		side: right ? "right" : "left",
	};
}

const enabled = (e: MenuEntry | undefined): e is MenuItem =>
	e?.kind === "item" && e.disabled !== true;

/** The next enabled index from `from` in direction `by` (wrapping), or -1 when none is enabled. */
export function nextEnabled(
	entries: readonly MenuEntry[],
	from: number,
	by: 1 | -1,
): number {
	const n = entries.length;
	for (let k = 1; k <= n; k++) {
		const i = (((from + by * k) % n) + n) % n;
		if (enabled(entries[i])) return i;
	}
	return -1;
}

/** The entries in their groups: a heading starts one, a separator ends it. Every entry keeps its index in the list. */
function groupsOf(entries: readonly MenuEntry[]): {
	heading?: string;
	items: { entry: MenuSeparator | MenuItem; i: number }[];
}[] {
	const groups: ReturnType<typeof groupsOf> = [{ items: [] }];
	entries.forEach((entry, i) => {
		if (entry.kind === "heading")
			groups.push({ heading: entry.label, items: [] });
		else if (entry.kind === "separator") groups.push({ items: [{ entry, i }] });
		else groups.at(-1)?.items.push({ entry, i });
	});
	return groups.filter((g) => g.items.length > 0);
}

function MenuList({
	entries,
	at,
	label,
	testId,
	onPick,
	onBack,
	onClose,
	depth,
}: {
	entries: readonly MenuEntry[];
	/** Pointer point for the top menu, or the item box for a submenu. */
	at:
		| { kind: "point"; x: number; y: number; align?: "start" | "end" }
		| { kind: "beside"; left: number; right: number; top: number };
	label: string;
	testId: string;
	onPick(id: string): void;
	/** Left or Escape in a submenu: back to the parent item. Undefined for the top menu. */
	onBack?(): void;
	onClose(): void;
	depth: number;
}) {
	const ref = useRef<HTMLDivElement>(null);
	const [place, setPlace] = useState<{
		left: number;
		top: number;
		side?: string;
	} | null>(null);
	const [active, setActive] = useState(() => {
		const chosen = entries.findIndex(
			(e) => enabled(e) && e.radio === true && e.checked === true,
		);
		return chosen >= 0 ? chosen : nextEnabled(entries, -1, 1);
	});
	const [open, setOpen] = useState<number | null>(null);
	const itemRefs = useRef<(HTMLButtonElement | null)[]>([]);
	const headings = useId();

	// measured once per anchor (primitive key: the anchor object is new on every render of the parent list)
	const anchor =
		at.kind === "point"
			? `p:${at.x}:${at.y}`
			: `b:${at.left}:${at.right}:${at.top}`;
	const atRef = useRef(at);
	atRef.current = at;
	// biome-ignore lint/correctness/useExhaustiveDependencies: `anchor` is the anchor's value; atRef holds the object
	useLayoutEffect(() => {
		const el = ref.current;
		if (!el) return;
		const r = el.getBoundingClientRect();
		const win = { width: window.innerWidth, height: window.innerHeight };
		const a = atRef.current;
		setPlace(
			a.kind === "point"
				? clampToWindow(
						a.align === "end" ? a.x - r.width : a.x,
						a.y,
						r.width,
						r.height,
						win,
					)
				: submenuPlace(a, r.width, r.height, win),
		);
	}, [anchor]);

	// the active item has the focus, so the keys reach this list and a screen reader reads it; an open submenu takes
	// the focus itself unless it has nothing to pick. Not before the list is placed: a hidden button takes no focus.
	useEffect(() => {
		if (!place) return;
		const sub = open !== null ? entries[open] : undefined;
		const submenu = (sub?.kind === "item" && sub.submenu) || [];
		if (nextEnabled(submenu, -1, 1) < 0 && active >= 0)
			itemRefs.current[active]?.focus();
	}, [active, open, entries, place]);

	const openSub = (i: number) => {
		const e = entries[i];
		if (enabled(e) && e.submenu) setOpen(i);
	};

	// A submenu is a sibling list, so its keys never reach this one: a key here means the focus is in this list (a
	// submenu opened by the pointer, or one with nothing to pick, leaves it here). Moving closes that submenu.
	const keys = (e: KeyboardEvent<HTMLDivElement>) => {
		const stop = () => {
			e.preventDefault();
			e.stopPropagation();
		};
		const move = (to: (i: number) => number) => {
			stop();
			setOpen(null);
			setActive(to);
		};
		if (e.key === "ArrowDown") move((i) => nextEnabled(entries, i, 1));
		else if (e.key === "ArrowUp")
			move((i) => nextEnabled(entries, i < 0 ? 0 : i, -1));
		else if (e.key === "Home") move(() => nextEnabled(entries, -1, 1));
		else if (e.key === "End") move(() => nextEnabled(entries, 0, -1));
		else if (e.key === "ArrowRight") {
			stop();
			openSub(active);
		} else if (e.key === "ArrowLeft" && (open !== null || onBack)) {
			stop();
			if (open !== null) setOpen(null);
			else onBack?.();
		} else if (e.key === "Escape") {
			// closes the list that has the focus (a submenu opened by the pointer goes with it)
			stop();
			(onBack ?? onClose)();
		} else if (e.key === "Enter" || e.key === " ") {
			stop();
			const item = entries[active];
			if (!enabled(item)) return;
			if (item.submenu) openSub(active);
			else onPick(item.id);
		} else if (e.key === "Tab") {
			stop();
			onClose();
		}
	};

	const box =
		open !== null ? itemRefs.current[open]?.getBoundingClientRect() : undefined;
	const sub = open !== null ? entries[open] : undefined;

	return (
		<>
			<div
				ref={ref}
				className="ctx-menu"
				role="menu"
				aria-label={label}
				data-testid={testId}
				data-depth={depth}
				data-side={place?.side}
				tabIndex={-1}
				style={
					place
						? { left: place.left, top: place.top }
						: { left: 0, top: 0, visibility: "hidden" }
				}
				onKeyDown={keys}
				onContextMenu={(e) => e.preventDefault()}
			>
				{groupsOf(entries).map(({ heading, items }, g) => {
					const rows = items.map(({ entry, i }) =>
						entry.kind === "separator" ? (
							<hr key={`sep-${i}`} className="ctx-menu-sep" />
						) : (
							<button
								key={entry.id}
								ref={(el) => {
									itemRefs.current[i] = el;
								}}
								type="button"
								{...(entry.checked !== undefined
									? {
											role: entry.radio ? "menuitemradio" : "menuitemcheckbox",
											"aria-checked": entry.checked,
										}
									: { role: "menuitem" })}
								aria-disabled={entry.disabled || undefined}
								aria-haspopup={entry.submenu ? "menu" : undefined}
								aria-expanded={entry.submenu ? open === i : undefined}
								className={`ctx-menu-item${i === active ? " is-active" : ""}${entry.disabled ? " is-disabled" : ""}${entry.danger ? " is-danger" : ""}`}
								data-testid={`menu-item-${entry.id}`}
								tabIndex={i === active ? 0 : -1}
								title={entry.disabled ? entry.reason : undefined}
								onPointerEnter={() => {
									if (!enabled(entry)) return;
									setActive(i);
									setOpen(entry.submenu ? i : null);
								}}
								onClick={() => {
									if (!enabled(entry)) return;
									if (entry.submenu) setOpen(i);
									else onPick(entry.id);
								}}
							>
								{entry.icon ? (
									<span className="ctx-menu-icon" aria-hidden="true">
										{entry.icon}
									</span>
								) : (
									<span className="ctx-menu-check" aria-hidden="true">
										{entry.checked ? <CheckIcon size={12} /> : null}
									</span>
								)}
								<span className="ctx-menu-label">{entry.label}</span>
								{entry.hint ? (
									<span className="ctx-menu-hint">{entry.hint}</span>
								) : null}
								{entry.shortcut ? (
									<kbd className="ctx-menu-key">{entry.shortcut}</kbd>
								) : null}
								{entry.submenu ? (
									<span className="ctx-menu-more" aria-hidden="true">
										<NextIcon size={13} />
									</span>
								) : null}
							</button>
						),
					);
					const key = heading ?? `group-${g}`;
					if (heading === undefined)
						return <Fragment key={key}>{rows}</Fragment>;
					const id = `${headings}-${g}`;
					return (
						// biome-ignore lint/a11y/useSemanticElements: a menu's items are grouped by role, not in a <fieldset>
						<div
							key={key}
							className="ctx-menu-group"
							role="group"
							aria-labelledby={id}
						>
							<div className="ctx-menu-heading" id={id} role="presentation">
								{heading}
							</div>
							{rows}
						</div>
					);
				})}
			</div>
			{sub?.kind === "item" && sub.submenu && box ? (
				<MenuList
					entries={sub.submenu}
					at={{
						kind: "beside",
						left: box.left,
						right: box.right,
						top: box.top,
					}}
					label={sub.label}
					testId={`${testId}-${sub.id}`}
					onPick={onPick}
					onBack={() => {
						const back = open;
						setOpen(null);
						if (back !== null) itemRefs.current[back]?.focus();
					}}
					onClose={onClose}
					depth={depth + 1}
				/>
			) : null}
		</>
	);
}

export function ContextMenu({
	x,
	y,
	align = "start",
	entries,
	label,
	testId = "context-menu",
	opener,
	onPick,
	onClose,
}: {
	x: number;
	y: number;
	/** Which side of the menu stands at `x`. */
	align?: "start" | "end";
	entries: readonly MenuEntry[];
	label: string;
	testId?: string;
	/** The button the menu hangs under, when a press opened it rather than a right click. */
	opener?: RefObject<HTMLElement | null> | undefined;
	onPick(id: string): void;
	onClose(): void;
}) {
	const paneVisible = useWorkspacePaneVisible();
	const root = useRef<HTMLDivElement>(null);
	const at = useRef({ kind: "point" as const, x, y, align });
	/** Where the button stood when the menu opened under it. */
	const openedAt = useRef<DOMRect | null>(null);
	useLayoutEffect(() => {
		openedAt.current = opener?.current?.getBoundingClientRect() ?? null;
	}, [opener]);
	useEffect(() => {
		if (!paneVisible) return;
		const outside = (e: Event) => {
			const target = e.target as Node;
			if (!root.current?.contains(target) && !opener?.current?.contains(target))
				onClose();
		};
		// a scroll under the menu moves what it was opened for: the place of a right click, or its button. The browser tells
		// of a scroll a frame later, so one from just before the press finds the button where the menu opened.
		const scrolled = (e: Event) => {
			if (root.current?.contains(e.target as Node)) return;
			const now = opener?.current?.getBoundingClientRect();
			const then = openedAt.current;
			if (!now || now.top !== then?.top || now.left !== then.left) onClose();
		};
		const close = () => onClose();
		window.addEventListener("pointerdown", outside, true);
		window.addEventListener("scroll", scrolled, true);
		window.addEventListener("resize", close);
		window.addEventListener("blur", close);
		return () => {
			window.removeEventListener("pointerdown", outside, true);
			window.removeEventListener("scroll", scrolled, true);
			window.removeEventListener("resize", close);
			window.removeEventListener("blur", close);
		};
	}, [onClose, opener, paneVisible]);
	if (!paneVisible) return null;
	return createPortal(
		<div ref={root} className="ctx-menu-root">
			<MenuList
				entries={entries}
				at={at.current}
				label={label}
				testId={testId}
				onPick={(id) => {
					opener?.current?.focus({ preventScroll: true });
					onClose();
					onPick(id);
				}}
				onClose={() => {
					opener?.current?.focus({ preventScroll: true });
					onClose();
				}}
				depth={0}
			/>
		</div>,
		// in the settings screen or a dialog the menu reads that window's tokens, and is not behind the dialog's top layer
		opener?.current?.closest("dialog[open], .settings-view") ?? document.body,
	);
}

/** A button that opens a ContextMenu under it. A second press closes the menu. */
export function MenuButton({
	entries,
	onPick,
	menuLabel,
	menuTestId,
	align = "start",
	children,
	...button
}: Omit<ButtonHTMLAttributes<HTMLButtonElement>, "onClick" | "type"> & {
	entries: readonly MenuEntry[];
	onPick(id: string): void;
	/** The menu's name for a screen reader. */
	menuLabel: string;
	menuTestId?: string;
	/** The menu's side that lines up with the button's. */
	align?: "start" | "end";
	children: ReactNode;
}) {
	const ref = useRef<HTMLButtonElement>(null);
	const [at, setAt] = useState<{ x: number; y: number } | null>(null);
	return (
		<>
			<button
				{...button}
				ref={ref}
				type="button"
				aria-haspopup="menu"
				aria-expanded={at !== null}
				onClick={(e) => {
					const box = e.currentTarget.getBoundingClientRect();
					setAt(
						at
							? null
							: {
									x: align === "end" ? box.right : box.left,
									y: box.bottom + 4,
								},
					);
				}}
			>
				{children}
			</button>
			{at ? (
				<ContextMenu
					{...at}
					align={align}
					opener={ref}
					label={menuLabel}
					{...(menuTestId ? { testId: menuTestId } : {})}
					entries={entries}
					onPick={onPick}
					onClose={() => setAt(null)}
				/>
			) : null}
		</>
	);
}
