// CapCut-style tool tabs (glossary 도구 탭, #1146): a horizontal row of tabs (icon over label) across the top of
// the editor's left area, and, for a tool with categories, a vertical category list on the left of its panel.
// Both are the Tabs part (Tabs.tsx, Base UI): one tab stop, the arrow keys (Left/Right for tools, Up/Down for
// categories), Home and End move and select. When the tools do not fit, the row scrolls sideways and a chevron at
// either edge scrolls it (mouse only; the keys scroll the selected tab into view). Which tools and categories there
// are is the page's; this file only draws them.
import { type ReactNode, useEffect, useRef, useState } from "react";
import { type BadgeBox, hiddenBadges } from "@/shared/lib";
import { NextIcon, PrevIcon } from "./icons.tsx";
import { Tabs } from "./Tabs.tsx";
import s from "./ToolTabs.module.css";

export interface ToolTab<Id extends string> {
	id: Id;
	label: string;
	icon: ReactNode;
	testId: string;
	/** Read instead of the label, e.g. with a count ("검토, 열린 노트 2개"). */
	ariaLabel?: string;
	/** A small number on the tab (open notes). */
	badge?: number;
}

export interface ToolCategory<Id extends string> {
	id: Id;
	label: string;
	testId: string;
}

/** The id of a tool's tab and of the panel it controls, so the panel can name its tab. */
export const toolTabId = (id: string) => `tool-tab-${id}`;
export const toolPanelId = (id: string) => `tool-panel-${id}`;

export interface ToolTabsProps<Id extends string> {
	tools: ToolTab<Id>[];
	selected: Id;
	onSelect(id: Id): void;
}

/** The person asked for less motion: the system setting, or the page's own switch (tokens.css `data-motion`). */
const reducedMotion = () =>
	document.documentElement.dataset.motion === "reduced" ||
	(typeof matchMedia === "function" &&
		matchMedia("(prefers-reduced-motion: reduce)").matches);

/** Where the row hides tabs, and the badged tabs it hides there (their names, for the chevron's label). */
interface Edges {
	before: boolean;
	after: boolean;
	beforeDot: boolean;
	afterDot: boolean;
	beforeNames: string[];
	afterNames: string[];
}
const NO_EDGES: Edges = {
	before: false,
	after: false,
	beforeDot: false,
	afterDot: false,
	beforeNames: [],
	afterNames: [],
};
const sameEdges = (a: Edges, b: Edges) =>
	a.before === b.before &&
	a.after === b.after &&
	a.beforeNames.join() === b.beforeNames.join() &&
	a.afterNames.join() === b.afterNames.join();

export function ToolTabs<Id extends string>({
	tools,
	selected,
	onSelect,
}: ToolTabsProps<Id>) {
	const listRef = useRef<HTMLDivElement>(null);
	const [edges, setEdges] = useState<Edges>(NO_EDGES);
	// the tabs that carry a badge, with the name read for each: the dots are worked out again when one changes
	const badged = tools
		.filter((t) => t.badge)
		.map((t) => `${t.id}\t${t.ariaLabel ?? t.label}`)
		.join("\n");

	// which edges have hidden tabs: the chevrons show only there; and which of them hide a badged tab
	useEffect(() => {
		const list = listRef.current;
		if (!list) return;
		const measure = () => {
			const before = list.scrollLeft > 1;
			const after = list.scrollLeft + list.clientWidth < list.scrollWidth - 1;
			// what a person can see of the row: the chevrons lie over its ends, as wide as the stylesheet says
			const box = list.getBoundingClientRect();
			const chevron =
				Number.parseFloat(
					getComputedStyle(list).getPropertyValue("--tool-tabs-chevron"),
				) || 0;
			const badges: BadgeBox[] = [];
			for (const line of badged ? badged.split("\n") : []) {
				const [id = "", name = ""] = line.split("\t");
				const at = list
					.querySelector(`[data-item="${id}"] small`)
					?.getBoundingClientRect();
				if (at) badges.push({ left: at.left, right: at.right, name });
			}
			const hidden = hiddenBadges(
				{
					left: box.left + (before ? chevron : 0),
					right: box.right - (after ? chevron : 0),
				},
				badges,
			);
			const next: Edges = {
				before,
				after,
				beforeDot: hidden.before.length > 0,
				afterDot: hidden.after.length > 0,
				beforeNames: hidden.before,
				afterNames: hidden.after,
			};
			setEdges((was) => (sameEdges(was, next) ? was : next));
		};
		measure();
		const ro = new ResizeObserver(measure);
		ro.observe(list);
		list.addEventListener("scroll", measure, { passive: true });
		return () => {
			ro.disconnect();
			list.removeEventListener("scroll", measure);
		};
	}, [badged]);

	// the selected tab stays in view (a tool picked by key, or a project that opens on a far tab)
	useEffect(() => {
		listRef.current
			?.querySelector<HTMLElement>(`[data-item="${selected}"]`)
			?.scrollIntoView({ block: "nearest", inline: "nearest" });
	}, [selected]);

	const scroll = (dir: -1 | 1) => {
		const list = listRef.current;
		if (list)
			list.scrollBy({
				left: dir * list.clientWidth * 0.6,
				// the same two switches as the transitions in tokens.css: the system setting and data-motion
				behavior: reducedMotion() ? "auto" : "smooth",
			});
	};

	return (
		<div
			className={s.toolTabs}
			data-testid="tool-tabs"
			data-focus-model="roving"
		>
			{edges.before ? (
				<button
					type="button"
					className={`${s.scroll} ${s.before}`}
					tabIndex={-1}
					aria-label={
						edges.beforeDot
							? `이전 도구 보기, ${edges.beforeNames.join(", ")}`
							: "이전 도구 보기"
					}
					data-testid="tool-tabs-before"
					onClick={() => scroll(-1)}
				>
					<PrevIcon />
					{edges.beforeDot ? (
						<span
							className={s.dot}
							aria-hidden="true"
							data-testid="tool-tabs-before-dot"
						/>
					) : null}
				</button>
			) : null}
			<Tabs<Id>
				look="tool"
				ariaLabel="도구"
				testId="tool-tabs-list"
				listRef={listRef}
				value={selected}
				onValueChange={onSelect}
				items={tools.map((t) => ({
					...t,
					tabId: toolTabId(t.id),
					controls: toolPanelId(t.id),
				}))}
			/>
			{edges.after ? (
				<button
					type="button"
					className={`${s.scroll} ${s.after}`}
					tabIndex={-1}
					aria-label={
						edges.afterDot
							? `다음 도구 보기, ${edges.afterNames.join(", ")}`
							: "다음 도구 보기"
					}
					data-testid="tool-tabs-after"
					onClick={() => scroll(1)}
				>
					<NextIcon />
					{edges.afterDot ? (
						<span
							className={s.dot}
							aria-hidden="true"
							data-testid="tool-tabs-after-dot"
						/>
					) : null}
				</button>
			) : null}
		</div>
	);
}

export interface ToolCategoriesProps<Id extends string> {
	/** The tool's name, for the list's label ("미디어 분류"). */
	tool: string;
	categories: ToolCategory<Id>[];
	selected: Id;
	onSelect(id: Id): void;
}

export function ToolCategories<Id extends string>({
	tool,
	categories,
	selected,
	onSelect,
}: ToolCategoriesProps<Id>) {
	return (
		<Tabs<Id>
			look="category"
			ariaLabel={`${tool} 분류`}
			testId="tool-categories"
			value={selected}
			onValueChange={onSelect}
			items={categories}
		/>
	);
}
