// The one button look (glossary UI 부품, #1234): Base UI's Button styled by Button.module.css, which reads only
// tokens.css. `btn` stays on the element as a hook for a page's layout tweaks in styles.css (a taller button in a
// row); it carries no look. `buttonClass` gives the same look to a link that acts as a button.
import { Button as BaseButton } from "@base-ui/react/button";
import type { ButtonHTMLAttributes, ReactNode } from "react";
import s from "./Button.module.css";

export type ButtonVariant = "default" | "primary" | "ghost";

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
	variant?: ButtonVariant;
	icon?: ReactNode;
	/** A disabled button stays in the focus order (`aria-disabled`), so pressing it does not drop the focus. */
	focusableWhenDisabled?: boolean;
}

/** The classes of the button look, for an element that is not a Button (a link to a page). */
export function buttonClass({
	variant = "default",
	iconOnly = false,
	className,
}: {
	variant?: ButtonVariant;
	iconOnly?: boolean;
	className?: string;
} = {}): string {
	return [
		"btn",
		s.button,
		variant === "default" ? undefined : s[variant],
		iconOnly ? s.icon : undefined,
		className,
	]
		.filter(Boolean)
		.join(" ");
}

export function Button({
	variant = "default",
	icon,
	children,
	className,
	type = "button",
	...rest
}: ButtonProps) {
	return (
		<BaseButton
			type={type}
			className={buttonClass({
				variant,
				iconOnly: !!icon && !children,
				className,
			})}
			{...rest}
		>
			{icon}
			{children}
		</BaseButton>
	);
}
