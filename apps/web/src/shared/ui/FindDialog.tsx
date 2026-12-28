// A modal field over the window that finds where to go: one line of text above a list of what matches it, in groups
// (the start window's 찾기 창). Base UI's Dialog owns the modal part: the focus stays inside, the page under it
// takes no clicks, Esc and a click on the dimmed area close it, and the focus goes back to what opened it. This part
// owns the list: the field is a combobox, the arrow keys move the active row (wrapping), Enter runs it, a pointer that
// moves over a row makes it active and a click runs it. Running a row closes the dialog first. What the rows are and
// what matches the text is the owner's.
import { Dialog } from "@base-ui/react/dialog";
import {
	type KeyboardEvent,
	type ReactNode,
	type RefObject,
	useEffect,
	useId,
	useRef,
	useState,
} from "react";
import s from "./FindDialog.module.css";

export interface FindItem {
	id: string;
	label: ReactNode;
	/** A short word on the row's right (the project's state, how many). */
	hint?: string;
	icon: ReactNode;
	run(): void;
	testId?: string;
}

export interface FindGroup {
	id: string;
	label: string;
	items: readonly FindItem[];
}

export interface FindDialogProps {
	open: boolean;
	onOpenChange(open: boolean): void;
	/** The dialog's name for a screen reader (the field shows `placeholder`). */
	title: string;
	placeholder: string;
	query: string;
	onQuery(query: string): void;
	groups: readonly FindGroup[];
	/** Said when no group has a row. */
	empty: string;
	/** Where the dialog is put in the page: inside the window whose tokens it should read. */
	container?: RefObject<HTMLElement | null>;
	/** The magnifier at the field's start. */
	icon: ReactNode;
	"data-testid"?: string;
}

export function FindDialog({
	open,
	onOpenChange,
	title,
	placeholder,
	query,
	onQuery,
	groups,
	empty,
	container,
	icon,
	...rest
}: FindDialogProps) {
	const id = useId();
	const field = useRef<HTMLInputElement>(null);
	const list = useRef<HTMLDivElement>(null);
	const items = groups.flatMap((g) => g.items);
	const [active, setActive] = useState(0);
	// a new text is a new list: its first row is the active one
	// biome-ignore lint/correctness/useExhaustiveDependencies: the query is what resets the row, not read here
	useEffect(() => setActive(0), [query]);
	const current = Math.min(active, Math.max(items.length - 1, 0));
	const activeItem = items[current];
	const rowId = (item: FindItem) => `${id}-${item.id}`;

	useEffect(() => {
		if (!activeItem) return;
		list.current
			?.querySelector(`[id="${CSS.escape(rowId(activeItem))}"]`)
			?.scrollIntoView({ block: "nearest" });
	});

	// the field takes the focus as soon as it is in the page, however the dialog was opened: a key typed right after ⌘K
	// goes into it. Base UI's own first focus comes a frame later, and after a click outside a Dialog.Trigger (the
	// sidebar's magnifier) it left the focus on the button.
	// what had the focus when the dialog opened gets it back when it shuts; it is read before the field takes the focus
	const opener = useRef<HTMLElement | null>(null);
	const wasOpen = useRef(false);
	if (open && !wasOpen.current)
		opener.current =
			document.activeElement instanceof HTMLElement
				? document.activeElement
				: null;
	wasOpen.current = open;
	const takeField = (el: HTMLInputElement | null) => {
		field.current = el;
		el?.focus({ preventScroll: true });
	};

	const run = (item: FindItem) => {
		onOpenChange(false);
		item.run();
	};

	const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
		// a Korean syllable still being put together takes Enter and the arrows itself
		if (e.nativeEvent.isComposing || e.keyCode === 229) return;
		if (e.key === "ArrowDown" || e.key === "ArrowUp") {
			e.preventDefault();
			if (items.length === 0) return;
			const step = e.key === "ArrowDown" ? 1 : -1;
			setActive((current + step + items.length) % items.length);
		} else if (e.key === "Enter") {
			e.preventDefault();
			if (activeItem) run(activeItem);
		}
	};

	return (
		<Dialog.Root open={open} onOpenChange={onOpenChange}>
			<Dialog.Portal container={container}>
				<Dialog.Backdrop className={s.backdrop} />
				<Dialog.Popup
					className={s.popup}
					initialFocus={field}
					finalFocus={() =>
						opener.current?.isConnected ? opener.current : true
					}
					aria-modal="true"
					data-testid={rest["data-testid"]}
				>
					<Dialog.Title className={s.title}>{title}</Dialog.Title>
					<div className={s.fieldRow}>
						<span className={s.fieldIcon}>{icon}</span>
						<input
							ref={takeField}
							className={s.field}
							type="text"
							role="combobox"
							aria-label={title}
							aria-autocomplete="list"
							aria-expanded="true"
							aria-controls={`${id}-list`}
							aria-activedescendant={activeItem ? rowId(activeItem) : undefined}
							placeholder={placeholder}
							value={query}
							autoComplete="off"
							spellCheck={false}
							onChange={(e) => onQuery(e.target.value)}
							onKeyDown={onKeyDown}
						/>
					</div>
					<div
						ref={list}
						id={`${id}-list`}
						className={s.list}
						role="listbox"
						aria-label={title}
					>
						{items.length === 0 ? (
							<p className={s.empty}>{empty}</p>
						) : (
							groups
								.filter((g) => g.items.length > 0)
								.map((g) => (
									// biome-ignore lint/a11y/useSemanticElements: a group of a listbox's options; a fieldset groups form fields
									<div
										key={g.id}
										role="group"
										aria-labelledby={`${id}-group-${g.id}`}
									>
										<div className={s.groupLabel} id={`${id}-group-${g.id}`}>
											{g.label}
										</div>
										{g.items.map((item) => (
											// biome-ignore lint/a11y/useKeyWithClickEvents lint/a11y/useFocusableInteractive: the options are not focused; the field above takes the keys and names the active one (aria-activedescendant)
											<div
												key={item.id}
												id={rowId(item)}
												role="option"
												aria-selected={item === activeItem}
												className={s.row}
												data-active={item === activeItem || undefined}
												data-testid={item.testId}
												onPointerMove={() => setActive(items.indexOf(item))}
												onClick={() => run(item)}
											>
												<span className={s.rowIcon}>{item.icon}</span>
												<span className={s.rowLabel}>{item.label}</span>
												{item.hint ? (
													<span className={s.rowHint}>{item.hint}</span>
												) : null}
											</div>
										))}
									</div>
								))
						)}
					</div>
					<div className={s.foot} aria-hidden="true">
						<span>Enter 열기</span>
						<span>위아래 화살표 옮기기</span>
						<span>Esc 닫기</span>
					</div>
				</Dialog.Popup>
			</Dialog.Portal>
		</Dialog.Root>
	);
}
