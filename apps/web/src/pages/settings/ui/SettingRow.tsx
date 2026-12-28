// The parts every settings section is made of (#2589). A card is a heading, an optional line under it and rows in one
// frame. A row is one line: a name with a short description on the left, one control on the right (Aside study, 설정 화면).
// What a row can do beyond its one control is in its `…` menu (RowMenu), and what is not set up yet is not a row: the
// card's last line (AddRow) opens a menu of it. Every control applies at once; there is no save button.
import { createContext, type ReactNode, useContext } from "react";
import {
	buttonClass,
	MenuButton,
	type MenuEntry,
	MoreIcon,
	PlusIcon,
} from "@/shared/ui";

/** The section's title at the head of the page; a card with the same title leaves its heading out (no "화면" twice). */
export const SettingsSectionTitle = createContext<string | undefined>(
	undefined,
);

type DataAttributes = {
	[name: `data-${string}`]: string | boolean | undefined;
};

export function SettingCard({
	title,
	description,
	action,
	children,
	...rest
}: {
	title?: string;
	description?: ReactNode;
	/** A control for the whole card, at the end of its heading. */
	action?: ReactNode;
	children: ReactNode;
} & DataAttributes) {
	const shown = useContext(SettingsSectionTitle);
	const heading = title && title !== shown ? title : undefined;
	return (
		<section className="setting-card" {...rest}>
			{heading || description || action ? (
				<header className="setting-card-head">
					<div>
						{heading ? <h3>{heading}</h3> : null}
						{description ? <p>{description}</p> : null}
					</div>
					{action}
				</header>
			) : null}
			<div className="setting-rows">{children}</div>
		</section>
	);
}

export function SettingRow({
	icon,
	name,
	description,
	children,
	stacked,
	...rest
}: {
	/** A logo tile before the name. */
	icon?: ReactNode;
	name: ReactNode;
	description?: ReactNode;
	children?: ReactNode;
	/** The control needs the full width under the text (a form or several buttons). */
	stacked?: boolean;
} & DataAttributes) {
	return (
		<div
			className={`setting-row${stacked ? " setting-row-stacked" : ""}`}
			{...rest}
		>
			{icon}
			<div className="setting-text">
				<div className="setting-name">{name}</div>
				{description ? <div className="setting-desc">{description}</div> : null}
			</div>
			{children ? <div className="setting-control">{children}</div> : null}
		</div>
	);
}

/** The tile a row's logo sits on (`icon`), the same size for every logo. */
export function LogoTile({ children }: { children: ReactNode }) {
	return <span className="setting-tile">{children}</span>;
}

interface MenuProps {
	entries: readonly MenuEntry[];
	onPick(id: string): void;
	disabled?: boolean;
	"data-testid"?: string;
}

/** The `…` at the end of a row: everything else the row can do. `label` names the row it is for. */
export function RowMenu({
	label,
	...rest
}: MenuProps & {
	label: string;
}) {
	return (
		<MenuButton
			className={buttonClass({ variant: "ghost", iconOnly: true })}
			aria-label={`${label} 메뉴`}
			title="더 보기"
			menuLabel={label}
			align="end"
			{...rest}
		>
			<MoreIcon size={16} />
		</MenuButton>
	);
}

/** The last line of a card: `+` and what it adds, from a menu. */
export function AddRow({
	children,
	menuLabel,
	...rest
}: MenuProps & {
	children: string;
	menuLabel: string;
}) {
	return (
		<MenuButton className="setting-add" menuLabel={menuLabel} {...rest}>
			<PlusIcon size={14} />
			{children}
		</MenuButton>
	);
}
