import { Popover } from "@base-ui/react/popover";
import type { SelectHTMLAttributes } from "react";
import {
	Fragment,
	type KeyboardEvent,
	type ReactNode,
	useId,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { CheckIcon, ChevronDownIcon } from "./icons.tsx";
import { popupLayer } from "./popup-layer.ts";
import s from "./Select.module.css";

type SelectOption<T extends string> = readonly [T, ReactNode];

interface SelectItem<T extends string> {
	value: T;
	label: ReactNode;
	disabled?: boolean;
	group?: string;
}

export interface SelectProps<T extends string>
	extends Omit<SelectHTMLAttributes<HTMLSelectElement>, "value" | "onChange"> {
	value: T;
	options?: readonly SelectOption<T>[];
	onPick(value: T): void;
	label?: ReactNode;
	labelClass?: string;
}

/**
 * An app-owned select. Every path uses a Fishcut popover while keeping a real select in the DOM for forms and existing
 * `selectOption` automation. Child options are mirrored from that native select after React has rendered them, so
 * optgroups and dynamically rendered model lists keep their existing data contract.
 */
export function Select<T extends string>({
	options,
	onPick,
	label,
	labelClass,
	className,
	children,
	...rest
}: SelectProps<T>) {
	const select = (
		<PopoverSelect
			{...rest}
			className={className}
			options={options}
			value={rest.value as T}
			onPick={onPick}
		>
			{children}
		</PopoverSelect>
	);
	if (label === undefined) return select;
	return (
		// biome-ignore lint/a11y/noLabelWithoutControl: the native select remains the actual control
		<label className={labelClass}>
			{label}
			{select}
		</label>
	);
}

interface PopoverSelectProps<T extends string>
	extends Omit<
		SelectHTMLAttributes<HTMLSelectElement>,
		"value" | "onChange" | "children"
	> {
	className?: string;
	children?: ReactNode;
	options?: readonly SelectOption<T>[];
	value: T;
	onPick(value: T): void;
}

function PopoverSelect<T extends string>({
	children,
	options,
	value,
	onPick,
	className,
	disabled,
	id,
	...rest
}: PopoverSelectProps<T>) {
	const boxRef = useRef<HTMLDivElement>(null);
	const selectRef = useRef<HTMLSelectElement>(null);
	const listRef = useRef<HTMLDivElement>(null);
	const [open, setOpen] = useState(false);
	const [highlight, setHighlight] = useState(value);
	const [items, setItems] = useState<SelectItem<T>[]>(
		() => options?.map(([option, label]) => ({ value: option, label })) ?? [],
	);
	const listId = useId();
	const selected = items.find((item) => item.value === value);
	const found = items.findIndex((item) => item.value === highlight);
	const active = Math.max(found, 0);

	// before the paint: until it has read the options, the face can only say the raw value
	useLayoutEffect(() => {
		const select = selectRef.current;
		if (!select) return;
		if (options !== undefined && children === undefined) {
			setItems(options.map(([option, label]) => ({ value: option, label })));
			return;
		}
		setItems(
			Array.from(select.options).map((option) => ({
				value: option.value as T,
				label: option.textContent ?? option.value,
				disabled: option.disabled,
				group:
					option.parentElement instanceof HTMLOptGroupElement
						? option.parentElement.label
						: undefined,
			})),
		);
	}, [children, options]);

	const close = (focus = false) => {
		setOpen(false);
		if (focus) requestAnimationFrame(() => selectRef.current?.focus());
	};
	const openList = () => {
		if (disabled || items.length === 0) return;
		const current = items.find(
			(item) => item.value === value && !item.disabled,
		);
		const first = items.find((item) => !item.disabled);
		setHighlight(current?.value ?? first?.value ?? value);
		setOpen(true);
	};
	const choose = (index: number) => {
		const item = items[index];
		if (!item || item.disabled) return;
		onPick(item.value);
		close(true);
	};
	const move = (index: number) => {
		if (items.length === 0) return;
		for (let offset = 0; offset < items.length; offset += 1) {
			const item = items[(index + offset + items.length) % items.length];
			if (item && !item.disabled) {
				setHighlight(item.value);
				return;
			}
		}
	};
	const onListKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
		if (event.nativeEvent.isComposing || event.keyCode === 229) return;
		const action = {
			Escape: () => close(true),
			Enter: () => choose(active),
			" ": () => choose(active),
			Home: () => move(0),
			End: () => move(items.length - 1),
			ArrowUp: () => move(active - 1),
			ArrowDown: () => move(active + 1),
		}[event.key];
		if (!action) return;
		event.preventDefault();
		event.stopPropagation();
		action();
	};
	const onSelectKeyDown = (event: KeyboardEvent<HTMLSelectElement>) => {
		if (event.nativeEvent.isComposing || event.keyCode === 229) return;
		if (["ArrowDown", "ArrowUp", "Enter", " "].includes(event.key)) {
			event.preventDefault();
			openList();
		}
	};

	return (
		<Popover.Root
			open={open}
			onOpenChange={(next) => {
				if (next) openList();
				else close(false);
			}}
		>
			{/* the caller's class goes on the box: it sizes, draws or hides the whole control, the real select with it (#2951) */}
			<div
				ref={boxRef}
				className={[s.root, "select-root", className].filter(Boolean).join(" ")}
			>
				<Popover.Trigger
					nativeButton={false}
					tabIndex={-1}
					render={
						<div
							className={[s.face, "select-face"].filter(Boolean).join(" ")}
							aria-hidden="true"
						>
							<span
								className={s.faceValue}
								data-options={items.map((item) => item.label).join("\n")}
							>
								{selected?.label ?? value}
							</span>
							<ChevronDownIcon size={14} />
						</div>
					}
				/>
				<select
					{...rest}
					ref={selectRef}
					id={id}
					value={value}
					disabled={disabled}
					className={["select-control", "select-overlay", s.nativeOverlay]
						.filter(Boolean)
						.join(" ")}
					aria-expanded={open}
					aria-haspopup="listbox"
					aria-controls={open ? listId : undefined}
					onChange={(event) => onPick(event.currentTarget.value as T)}
					onPointerDown={(event) => {
						event.preventDefault();
						selectRef.current?.focus();
						openList();
					}}
					onClick={(event) => event.preventDefault()}
					onKeyDown={onSelectKeyDown}
				>
					{children}
					{options?.map(([option, name]) => (
						<option key={option} value={option}>
							{name}
						</option>
					))}
				</select>
			</div>
			<Popover.Portal container={popupLayer(selectRef.current)}>
				<Popover.Positioner
					anchor={boxRef}
					className={s.positioner}
					align="start"
					sideOffset={5}
					collisionPadding={8}
				>
					<Popover.Popup
						className={s.popup}
						initialFocus={() => listRef.current}
					>
						<div
							ref={listRef}
							id={listId}
							className={s.list}
							role="listbox"
							tabIndex={0}
							aria-label={rest["aria-label"]}
							aria-activedescendant={`${listId}-${active}`}
							onKeyDown={onListKeyDown}
						>
							{items.map((item, index) => (
								<Fragment key={item.value}>
									{item.group &&
									(item.group !== items[index - 1]?.group || index === 0) ? (
										<div className={s.groupLabel}>{item.group}</div>
									) : null}
									<div
										id={`${listId}-${index}`}
										role="option"
										tabIndex={-1}
										aria-selected={item.value === value}
										aria-disabled={item.disabled || undefined}
										data-active={item.value === highlight}
										className={[s.option, item.disabled ? s.disabled : ""]
											.filter(Boolean)
											.join(" ")}
										onPointerDown={(event) => {
											if (event.pointerType === "mouse") event.preventDefault();
										}}
										onMouseEnter={() => setHighlight(item.value)}
										onKeyDown={(event) => {
											if (event.key === "Enter" || event.key === " ")
												choose(index);
										}}
										onClick={() => choose(index)}
									>
										<span className={s.optionText}>{item.label}</span>
										{item.value === value ? <CheckIcon /> : null}
									</div>
								</Fragment>
							))}
						</div>
					</Popover.Popup>
				</Popover.Positioner>
			</Popover.Portal>
		</Popover.Root>
	);
}
