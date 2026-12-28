// One tab part for every tab row of the app (glossary UI 부품, #1234): the tool tabs and a tool's categories
// (ToolTabs.tsx), the inspector's tabs and sub-tabs, the speed and animation kinds, the sound panel's views. Base UI's
// Tabs owns the ARIA tab list: one tab stop (Tab enters at the selected tab and leaves to the panel), the arrow keys
// by orientation (Left/Right, Up/Down for a vertical list), Home and End, wrapping at the ends, and selection that
// follows the focus. The look is a prop; Tabs.module.css draws each look from tokens.css.
import { Tabs as BaseTabs } from "@base-ui/react/tabs";
import type { ReactNode, Ref } from "react";
import s from "./Tabs.module.css";

/** tool: icon over label (도구 탭); category: a vertical list; underline: the inspector's tabs; segmented: a
 * segmented control (sub-tabs); pill: one-line tabs that share the row, with a soft fill (the sound panel's views);
 * page: the tabs of a phone's page, 44px high (#2520). */
export type TabsLook =
	| "tool"
	| "category"
	| "underline"
	| "segmented"
	| "pill"
	| "page";

export interface TabItem<Id extends string> {
	id: Id;
	label: string;
	icon?: ReactNode;
	testId: string;
	/** Read instead of the label, e.g. with a count ("검토, 열린 노트 2개"). */
	ariaLabel?: string;
	/** A small number on the tab (open notes). */
	badge?: number;
	/** Fixed ids when a panel names its tab. */
	tabId?: string;
	controls?: string;
	/** A dot after the label (an animation kind that has a value). */
	marked?: boolean;
}

export interface TabsProps<Id extends string> {
	items: TabItem<Id>[];
	value: Id;
	onValueChange(id: Id): void;
	look: TabsLook;
	ariaLabel: string;
	testId?: string;
	listRef?: Ref<HTMLDivElement>;
}

const LIST: { [look in TabsLook]: string | undefined } = {
	tool: s.toolList,
	category: s.categoryList,
	underline: s.underlineList,
	segmented: s.segmentedList,
	pill: s.pillList,
	page: s.pageList,
};

export function Tabs<Id extends string>({
	items,
	value,
	onValueChange,
	look,
	ariaLabel,
	testId,
	listRef,
}: TabsProps<Id>) {
	return (
		<BaseTabs.Root
			value={value}
			onValueChange={(v) => onValueChange(v as Id)}
			orientation={look === "category" ? "vertical" : "horizontal"}
			className={s.root}
		>
			<BaseTabs.List
				ref={listRef}
				activateOnFocus
				loopFocus
				aria-label={ariaLabel}
				data-testid={testId}
				className={`${s.list} ${LIST[look]}`}
			>
				{items.map((t) => (
					<BaseTabs.Tab
						key={t.id}
						value={t.id}
						id={t.tabId}
						aria-controls={t.controls}
						aria-label={t.ariaLabel}
						data-item={t.id}
						data-testid={t.testId}
						className={`${s.tab} ${s[look]}`}
					>
						{t.icon}
						{look === "tool" ? <span>{t.label}</span> : t.label}
						{t.marked ? <span className={s.mark} /> : null}
						{t.badge ? (
							<small className={s.badge} aria-hidden="true">
								{t.badge}
							</small>
						) : null}
					</BaseTabs.Tab>
				))}
			</BaseTabs.List>
		</BaseTabs.Root>
	);
}
