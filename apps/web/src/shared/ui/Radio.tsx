// The one radio part (glossary UI 부품, #1234): Base UI's RadioGroup and Radio. The group owns role="radiogroup", one
// tab stop (Tab enters at the picked radio), the arrow keys that move the pick and wrap at the ends, and
// aria-checked; Radio.module.css draws each look from tokens.css. Look "dot" is a radio circle that goes inside an
// enclosing <label> beside its text; look "chip" is a rounded button that carries its own label (배경 채우기).
import { Radio as BaseRadio } from "@base-ui/react/radio";
import { RadioGroup as BaseRadioGroup } from "@base-ui/react/radio-group";
import type { HTMLAttributes, ReactNode } from "react";
import s from "./Radio.module.css";

export type RadioLook = "dot" | "chip";

export interface RadioGroupProps<V>
	extends Omit<HTMLAttributes<HTMLDivElement>, "onChange" | "defaultValue"> {
	value: V;
	onValueChange(value: V): void;
	/** chip: the chips sit in a wrapping row. */
	look?: RadioLook;
}

export function RadioGroup<V>({
	value,
	onValueChange,
	look = "dot",
	className,
	children,
	...rest
}: RadioGroupProps<V>) {
	return (
		<BaseRadioGroup
			value={value}
			onValueChange={(v) => onValueChange(v as V)}
			className={join(
				s.group,
				look === "chip" ? s.chips : undefined,
				className,
			)}
			{...rest}
		>
			{children}
		</BaseRadioGroup>
	);
}

export interface RadioProps<V> {
	value: V;
	look?: RadioLook;
	disabled?: boolean;
	title?: string;
	className?: string;
	/** The chip's label; a dot takes its label from the <label> around it. */
	children?: ReactNode;
	"data-testid"?: string;
	"aria-label"?: string;
}

export function Radio<V>({
	value,
	look = "dot",
	className,
	children,
	...rest
}: RadioProps<V>) {
	if (look === "chip")
		return (
			<BaseRadio.Root
				value={value}
				nativeButton
				render={<button type="button" />}
				className={join(s.chip, className)}
				{...rest}
			>
				{children}
			</BaseRadio.Root>
		);
	return (
		<BaseRadio.Root value={value} className={join(s.dot, className)} {...rest}>
			<BaseRadio.Indicator className={s.indicator} />
		</BaseRadio.Root>
	);
}

function join(...names: (string | undefined)[]): string | undefined {
	return names.filter(Boolean).join(" ") || undefined;
}
