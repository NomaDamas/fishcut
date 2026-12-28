import {
	type KeyboardEvent,
	type RefObject,
	useEffect,
	useId,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { SkillPoster, skillThumbnail } from "@/entities/template-card";
import {
	skillDescription,
	skillLabel,
	useSkillCatalog,
} from "@/shared/api/skills.ts";
import { openSettings } from "@/shared/lib";
import { useWorkspacePaneVisible } from "@/shared/lib/workspace-pane.ts";
import {
	ChevronDownIcon,
	LoaderIcon,
	BasePopover as Popover,
	popupLayer,
	SkillIcon,
	thickGlass,
} from "@/shared/ui";
import {
	insertSkill,
	type SkillRange,
	skillPickerTakesKey,
	skillPrefix,
} from "../model/skill-mention.ts";
import s from "./SkillPicker.module.css";

interface Menu extends SkillRange {
	inline: boolean;
	query: string;
	draft: string;
}

const normalize = (text: string) => text.normalize("NFKC").toLowerCase();

export function useSkillPicker(
	field: RefObject<HTMLTextAreaElement | null>,
	draft: string,
	onDraft: (text: string) => void,
	enabled: boolean,
) {
	const catalog = useSkillCatalog();
	const skills = catalog.skills.filter(
		(item) => item.enabled && item.description,
	);
	const [menu, setMenu] = useState<Menu>();
	const [index, setIndex] = useState(0);
	const caret = useRef<number | undefined>(undefined);
	const button = useRef<HTMLButtonElement>(null);
	const search = useRef<HTMLInputElement>(null);
	const id = useId();
	const visible = useWorkspacePaneVisible();
	const open = enabled && visible && !!menu && menu.draft === draft;
	const inline = open && menu.inline;
	const query = normalize(menu?.query.trim() ?? "");
	const matches = !open
		? []
		: skills.filter((item) =>
				inline
					? normalize(item.name).startsWith(query)
					: normalize(
							`${item.name} ${skillLabel(item)} ${skillDescription(item)}`,
						).includes(query),
			);
	const current = matches[index] ? index : 0;
	const active = matches[current];
	const activeId = open && active ? `${id}-${current}` : undefined;

	useEffect(() => {
		if (!open) setMenu(undefined);
	}, [open]);
	useLayoutEffect(() => {
		if (caret.current === undefined || !field.current) return;
		field.current.focus({ preventScroll: true });
		field.current.setSelectionRange(caret.current, caret.current);
		caret.current = undefined;
	});
	useLayoutEffect(() => {
		if (activeId)
			document.getElementById(activeId)?.scrollIntoView({ block: "nearest" });
	}, [activeId]);

	function suggest(target: HTMLTextAreaElement) {
		if (!enabled) return;
		const prefix = skillPrefix(
			target.value,
			target.selectionStart,
			target.selectionEnd,
		);
		setMenu(
			prefix ? { ...prefix, draft: target.value, inline: true } : undefined,
		);
		setIndex(0);
	}
	function toggle(next: boolean) {
		const target = field.current;
		if (!next || !target) {
			setMenu(undefined);
			return;
		}
		const { selectionStart: start, selectionEnd: end } = target;
		setMenu({
			...(skillPrefix(draft, start, end) ?? { start, end }),
			draft,
			inline: false,
			query: "",
		});
		setIndex(0);
	}
	function choose(name: string) {
		if (!menu || !open) return;
		const next = insertSkill(draft, menu, name);
		caret.current = next.caret;
		setMenu(undefined);
		onDraft(next.draft);
	}
	function keys(event: KeyboardEvent) {
		if (
			!open ||
			event.nativeEvent.isComposing ||
			event.keyCode === 229 ||
			event.shiftKey ||
			event.ctrlKey ||
			event.altKey ||
			event.metaKey
		)
			return;
		if (!skillPickerTakesKey(event.key, inline, !!active)) {
			if (inline && event.key === "Tab") setMenu(undefined);
			return;
		}
		event.preventDefault();
		event.stopPropagation();
		if (event.key === "Escape") {
			setMenu(undefined);
			if (!inline) button.current?.focus();
		} else if (event.key === "Enter" || event.key === "Tab") {
			if (active) choose(active.name);
		} else if (matches.length) {
			setIndex(
				(current + (event.key === "ArrowDown" ? 1 : -1) + matches.length) %
					matches.length,
			);
		}
	}
	const controls = {
		"aria-controls": id,
		"aria-activedescendant": activeId,
		"aria-autocomplete": "list" as const,
	};
	const picker = enabled && (
		<Popover.Root open={open} onOpenChange={toggle}>
			<Popover.Trigger
				type="button"
				className={s.trigger}
				ref={button}
				data-testid="ai-skill-picker"
				title="스킬 선택"
				aria-haspopup="listbox"
				aria-controls={open ? id : undefined}
			>
				<SkillIcon size={14} />
				스킬 {skills.length}
				<ChevronDownIcon size={13} />
			</Popover.Trigger>
			<Popover.Portal container={popupLayer(button.current)}>
				<Popover.Positioner
					className={s.positioner}
					anchor={inline ? (field.current?.parentElement ?? field) : button}
					align="start"
					side="bottom"
					collisionAvoidance={{ side: "flip", align: "shift" }}
					sideOffset={6}
					collisionPadding={8}
				>
					<Popover.Popup
						className={`${s.popup} ${thickGlass}`}
						aria-label="스킬 선택"
						initialFocus={inline ? false : search}
						finalFocus={false}
						data-agent-skill-picker=""
					>
						{!inline && (
							<input
								type="search"
								ref={search}
								className={s.search}
								aria-label="스킬 검색"
								placeholder="이름 또는 설명으로 검색"
								{...controls}
								value={menu?.query ?? ""}
								onChange={(e) => {
									if (menu) setMenu({ ...menu, query: e.currentTarget.value });
									setIndex(0);
								}}
								onKeyDown={keys}
							/>
						)}
						<div
							id={id}
							data-testid="ai-skill-list"
							role="listbox"
							aria-label="사용 가능한 스킬"
							className={s.list}
						>
							{matches.map((item, i) => (
								<div
									key={item.name}
									id={`${id}-${i}`}
									role="option"
									tabIndex={-1}
									aria-label={`@${item.name}`}
									aria-description={skillDescription(item)}
									aria-selected={i === current}
									className={s.option}
									onPointerDown={(e) => {
										if (e.pointerType === "mouse") e.preventDefault();
									}}
									onClick={() => choose(item.name)}
									onKeyDown={keys}
								>
									<SkillPoster picture={skillThumbnail(item)} />
									<div className={s.words}>
										<strong>@{item.name}</strong>
										<span>{skillDescription(item)}</span>
									</div>
								</div>
							))}
						</div>
						{!matches.length && (
							<p role="status" className={s.empty}>
								{catalog.loading ? (
									<>
										<LoaderIcon spinning inline size={12} /> 스킬 불러오는 중
									</>
								) : catalog.error ? (
									"스킬 목록을 불러오지 못했습니다."
								) : skills.length ? (
									"일치하는 스킬이 없습니다."
								) : (
									"켜진 스킬이 없습니다."
								)}
							</p>
						)}
						<div className={s.footer}>
							<span>선택하지 않으면 AI가 알아서 고릅니다.</span>
							<button
								type="button"
								onClick={() => {
									setMenu(undefined);
									openSettings("skills");
								}}
							>
								스킬 관리
							</button>
						</div>
					</Popover.Popup>
				</Popover.Positioner>
			</Popover.Portal>
		</Popover.Root>
	);
	return {
		picker,
		suggest,
		keys,
		controls: inline ? controls : {},
		inline,
	};
}
