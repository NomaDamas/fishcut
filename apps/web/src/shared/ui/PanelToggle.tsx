// The icon button that opens and closes a side panel (#2116): the start window's sidebar on the left, the AI 작업실
// column on the right. One button for both, as Aside draws them: a ghost tool in the muted ink with the panel as its
// glyph, outline while the panel is shut and with that side's column filled while it is open; the two glyphs
// cross-fade. The state is told by the glyph and `aria-expanded`, not by a pressed background.
import type { ReactNode, Ref } from "react";
import {
	SidebarLeftFilledIcon,
	SidebarLeftIcon,
	SidebarRightFilledIcon,
	SidebarRightIcon,
} from "./icons.tsx";
import s from "./PanelToggle.module.css";

export function PanelToggle({
	side,
	open,
	label,
	shortcut,
	keys,
	controls,
	onToggle,
	testId,
	className,
	children,
	ref,
}: {
	/** Which edge the panel is on: the glyph's filled column is on that side. */
	side: "left" | "right";
	open: boolean;
	/** The button's name, the same open or shut (the state is `aria-expanded`'s). */
	label: string;
	/** The keys as a person reads them (`⌥⌘S`), for the tooltip. */
	shortcut?: string;
	/** The same keys for `aria-keyshortcuts` (`Meta+Alt+S Control+Alt+S`). */
	keys?: string;
	/** The panel's id, while it is in the page. */
	controls?: string | undefined;
	onToggle(): void;
	testId?: string;
	className?: string;
	/** A word beside the glyph (the editor's toolbar names the panel). */
	children?: ReactNode;
	ref?: Ref<HTMLButtonElement>;
}) {
	const Outline = side === "left" ? SidebarLeftIcon : SidebarRightIcon;
	const Filled =
		side === "left" ? SidebarLeftFilledIcon : SidebarRightFilledIcon;
	return (
		<button
			ref={ref}
			type="button"
			className={`chrome-button ${s.toggle}${className ? ` ${className}` : ""}`}
			aria-label={label}
			aria-expanded={open}
			aria-controls={controls}
			aria-keyshortcuts={keys}
			title={shortcut ? `${label} (${shortcut})` : label}
			data-testid={testId}
			data-side={side}
			onClick={onToggle}
		>
			<span className={s.glyphs} aria-hidden="true">
				<span className={s.shut}>
					<Outline />
				</span>
				<span className={s.open}>
					<Filled />
				</span>
			</span>
			{children}
		</button>
	);
}
