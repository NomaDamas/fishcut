import { Popover } from "@base-ui/react/popover";
import type { PiAgentCatalog } from "@fishcut/core/agent";
import {
	type KeyboardEvent,
	useId,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { groupAgentModels } from "../lib/agent-models.ts";
import { useFocusKept } from "../lib/use-focus-kept.ts";
import s from "./AgentModelPicker.module.css";
import { thickGlass } from "./glass.ts";
import { CheckIcon, ChevronDownIcon } from "./icons.tsx";
import { popupLayer } from "./popup-layer.ts";

interface Props {
	label: string;
	models: PiAgentCatalog["models"];
	/** The names of the providers in `models`. Without them a group has its provider's ID. */
	providers?: PiAgentCatalog["providers"] | undefined;
	value: string;
	automatic: string;
	effective?: string | undefined;
	disabled?: boolean | undefined;
	testId?: string;
	/** A borderless pill, for a prompt's tool row (the AI dock's composer) instead of a form's field. */
	compact?: boolean;
	/** Its list is glass (over a conversation). */
	glass?: boolean;
	onChange: (id: string) => void;
}

export function AgentModelPicker({
	label,
	models,
	providers,
	value,
	automatic,
	effective,
	disabled,
	testId,
	compact = false,
	glass = false,
	onChange,
}: Props) {
	const [open, setOpen] = useState(false);
	const [query, setQuery] = useState("");
	const [highlight, setHighlight] = useState("");
	const trigger = useRef<HTMLButtonElement>(null);
	const popup = useRef<HTMLDivElement>(null);
	const search = useRef<HTMLInputElement>(null);
	const list = useId();
	useFocusKept(trigger, popup, !!disabled);
	const selected = models.find((item) => item.id === value);
	const groups = groupAgentModels(models, query);
	const showAuto = !query.trim() || automatic.includes(query.trim());
	const ids = [
		...(showAuto ? [""] : []),
		...[...groups.values()].flat().map((model) => model.id),
	];
	const active = ids.includes(highlight) ? highlight : ids[0];
	const activeId =
		active === undefined ? undefined : `${list}-${ids.indexOf(active)}`;
	const current = value
		? (selected?.label ?? value)
		: effective
			? `${automatic} · ${effective}`
			: automatic;
	const changeOpen = (next: boolean) => {
		if (next) {
			setQuery("");
			setHighlight(value);
		}
		setOpen(next);
	};
	const choose = (id: string) => {
		setOpen(false);
		onChange(id);
	};
	useLayoutEffect(() => {
		if (open && activeId) {
			const frame = requestAnimationFrame(() =>
				document.getElementById(activeId)?.scrollIntoView({ block: "nearest" }),
			);
			return () => cancelAnimationFrame(frame);
		}
	}, [open, activeId]);
	function keys(event: KeyboardEvent) {
		if (event.nativeEvent.isComposing || event.keyCode === 229) return;
		if (event.key === "Escape") {
			event.stopPropagation();
			event.preventDefault();
			setOpen(false);
			return;
		}
		if (!["ArrowUp", "ArrowDown", "Enter"].includes(event.key)) return;
		event.stopPropagation();
		event.preventDefault();
		if (event.key === "Enter") {
			if (active !== undefined) choose(active);
			return;
		}
		if (ids.length)
			setHighlight(
				ids[
					(ids.indexOf(active ?? "") +
						(event.key === "ArrowDown" ? 1 : -1) +
						ids.length) %
						ids.length
				] ?? "",
			);
	}
	const option = (id: string, name: string, provider?: string) => (
		<div
			key={id}
			id={`${list}-${ids.indexOf(id)}`}
			role="option"
			tabIndex={-1}
			aria-label={provider ? `${name} · ${provider}` : name}
			aria-description={id || effective}
			aria-selected={id === value}
			data-model-id={id}
			data-active={id === active}
			className={s.option}
			onPointerDown={(e) => {
				if (e.pointerType === "mouse") e.preventDefault();
			}}
			onClick={() => choose(id)}
			onKeyDown={keys}
		>
			<span className={s.optionText}>
				<span>{name}</span>
				{!id && effective && <small>{effective}</small>}
				{id && id.slice(id.indexOf("/") + 1) !== name && (
					<small>{id.slice(id.indexOf("/") + 1)}</small>
				)}
			</span>
			{id === value && <CheckIcon />}
		</div>
	);
	return (
		<Popover.Root open={open && !disabled} onOpenChange={changeOpen}>
			<Popover.Trigger
				role="combobox"
				className={compact ? `${s.trigger} ${s.compact}` : s.trigger}
				ref={trigger}
				aria-label={label}
				title={current}
				aria-haspopup="listbox"
				aria-controls={open ? list : undefined}
				data-testid={testId}
				data-model-id={value}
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
						data-agent-model-picker=""
						initialFocus={() => {
							requestAnimationFrame(() =>
								document
									.getElementById(`${list}-${ids.indexOf(value)}`)
									?.scrollIntoView({ block: "nearest" }),
							);
							return search.current;
						}}
					>
						<input
							type="search"
							className={s.search}
							ref={search}
							aria-label="모델 검색"
							placeholder="공급자 또는 모델 검색"
							value={query}
							aria-controls={list}
							aria-activedescendant={activeId}
							onChange={(e) => {
								setQuery(e.target.value);
								setHighlight(value);
							}}
							onKeyDown={keys}
						/>
						<div className={s.list} id={list} role="listbox" aria-label={label}>
							{showAuto && option("", automatic)}
							{[...groups].map(([provider, items]) => {
								const { name = provider, chatgpt_plan: plan } =
									providers?.[provider] ?? {};
								return (
									<fieldset
										key={provider}
										aria-label={name}
										className={s.group}
									>
										<legend className={s.provider}>
											{name}
											{plan ? ", ChatGPT 구독 사용 중" : ""}
										</legend>
										{items.map((item) => option(item.id, item.label, name))}
									</fieldset>
								);
							})}
						</div>
						{!ids.length && (
							<p role="status" className={s.empty}>
								검색 결과가 없습니다.
							</p>
						)}
					</Popover.Popup>
				</Popover.Positioner>
			</Popover.Portal>
		</Popover.Root>
	);
}
