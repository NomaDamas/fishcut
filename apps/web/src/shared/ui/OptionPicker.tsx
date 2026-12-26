// A picker of a few fixed choices: the button says the current one, and the list opens over it. AgentModelPicker is the
// one with a search field. The two share their look (AgentModelPicker.module.css).
import { Popover } from "@base-ui/react/popover";
import { type KeyboardEvent, useId, useRef, useState } from "react";
import { useFocusKept } from "../lib/use-focus-kept.ts";
import s from "./AgentModelPicker.module.css";
import { thickGlass } from "./glass.ts";
import { CheckIcon, ChevronDownIcon } from "./icons.tsx";
import { popupLayer } from "./popup-layer.ts";

export interface PickerOption<T extends string> {
	value: T;
	name: string;
	note?: string | undefined;
}

type DataAttributes = { [name: `data-${string}`]: string | undefined };

export interface OptionPickerProps<T extends string> {
	/** What is chosen here; the button's text is the choice. */
	label: string;
	options: readonly PickerOption<T>[];
	value: T;
	/** The button's text. */
	current: string;
	disabled?: boolean | undefined;
	/** The choice is being saved: the list does not open, and the button keeps the focus. */
	busy?: boolean | undefined;
	testId?: string | undefined;
	/** A borderless pill, for a prompt's tool row instead of a form's field. */
	compact?: boolean | undefined;
	/** Its list is glass (over a conversation). */
	glass?: boolean | undefined;
	/** The chosen value is one the person should keep seeing (YOLO): a filled, bolder button. */
	warning?: boolean | undefined;
	/** Marks for the popup, and for the button and each option by their value. */
	popupData?: DataAttributes;
	valueData?: (value: T) => DataAttributes;
	onChange: (value: T) => void;
}

export function OptionPicker<T extends string>({
	label,
	options,
	value,
	current,
	disabled,
	busy,
	testId,
	compact = false,
	glass = false,
	warning = false,
	popupData,
	valueData,
	onChange,
}: OptionPickerProps<T>) {
	const [open, setOpen] = useState(false);
	const [highlight, setHighlight] = useState(value);
	const trigger = useRef<HTMLButtonElement>(null);
	const popup = useRef<HTMLDivElement>(null);
	const listRef = useRef<HTMLDivElement>(null);
	const list = useId();
	useFocusKept(trigger, popup, !!disabled);
	const found = options.findIndex((option) => option.value === highlight);
	const active = Math.max(found, 0);

	// `disabled` and `busy` keep a closed list closed. An open one stays: the settings read their values again after each
	// save, and the list must not vanish under the person's hand meanwhile.
	const changeOpen = (next: boolean) => {
		if (next && busy) return;
		if (next) setHighlight(value);
		setOpen(next);
	};
	const choose = (index: number) => {
		const option = options[index];
		setOpen(false);
		if (option) onChange(option.value);
	};
	const move = (index: number) => {
		const option = options[(index + options.length) % options.length];
		if (option) setHighlight(option.value);
	};
	const keys = (event: KeyboardEvent) => {
		if (event.nativeEvent.isComposing || event.keyCode === 229) return;
		const act = {
			Escape: () => setOpen(false),
			Enter: () => choose(active),
			" ": () => choose(active),
			Home: () => move(0),
			End: () => move(options.length - 1),
			ArrowUp: () => move(active - 1),
			ArrowDown: () => move(active + 1),
		}[event.key];
		if (!act) return;
		event.stopPropagation();
		event.preventDefault();
		act();
	};

	return (
		<Popover.Root open={open} onOpenChange={changeOpen}>
			<Popover.Trigger
				role="combobox"
				className={[s.trigger, compact && s.compact, warning && s.warning]
					.filter(Boolean)
					.join(" ")}
				ref={trigger}
				aria-label={label}
				title={current}
				aria-haspopup="listbox"
				aria-controls={open ? list : undefined}
				aria-disabled={busy || undefined}
				aria-busy={busy || undefined}
				data-testid={testId}
				{...valueData?.(value)}
				disabled={disabled}
				onKeyDown={(e) => {
					if (e.key === "ArrowDown" || e.key === "ArrowUp") {
						e.preventDefault();
						changeOpen(true);
					}
				}}
			>
				<span>{current}</span>
				<ChevronDownIcon size={14} />
			</Popover.Trigger>
			<Popover.Portal container={popupLayer(trigger.current)}>
				<Popover.Positioner
					className={s.positioner}
					align="start"
					sideOffset={5}
					collisionPadding={8}
				>
					<Popover.Popup
						ref={popup}
						className={glass ? `${s.popup} ${thickGlass}` : s.popup}
						aria-label={label}
						{...popupData}
						initialFocus={() => listRef.current}
					>
						<div
							ref={listRef}
							className={`${s.list} ${s.wrap}`}
							id={list}
							role="listbox"
							tabIndex={0}
							aria-label={label}
							aria-activedescendant={`${list}-${active}`}
							onKeyDown={keys}
						>
							{options.map((option, index) => (
								<div
									key={option.value}
									id={`${list}-${index}`}
									role="option"
									tabIndex={-1}
									aria-selected={option.value === value}
									{...valueData?.(option.value)}
									data-active={index === active}
									className={s.option}
									onPointerDown={(e) => {
										if (e.pointerType === "mouse") e.preventDefault();
									}}
									onMouseEnter={() => setHighlight(option.value)}
									onClick={() => choose(index)}
									onKeyDown={keys}
								>
									<span className={s.optionText}>
										<span>{option.name}</span>
										{option.note && <small>{option.note}</small>}
									</span>
									{option.value === value && <CheckIcon />}
								</div>
							))}
						</div>
					</Popover.Popup>
				</Popover.Positioner>
			</Popover.Portal>
		</Popover.Root>
	);
}
