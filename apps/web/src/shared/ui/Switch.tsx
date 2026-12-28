// The one on/off switch (glossary UI 부품, #1234): Base UI's Switch, rendered as a native button because the rows
// that hold it name it with aria-label beside a <dt>, not with an enclosing <label>. Base UI owns role="switch",
// aria-checked, Space and Enter, and the [data-checked] mark; Switch.module.css draws it from tokens.css.
import { Switch as BaseSwitch } from "@base-ui/react/switch";
import s from "./Switch.module.css";

export interface SwitchProps {
	checked: boolean;
	onCheckedChange(checked: boolean): void;
	disabled?: boolean;
	title?: string;
	className?: string;
	"aria-label"?: string;
	"data-testid"?: string;
}

export function Switch({
	checked,
	onCheckedChange,
	className,
	...rest
}: SwitchProps) {
	return (
		<BaseSwitch.Root
			nativeButton
			render={<button type="button" />}
			checked={checked}
			onCheckedChange={(on) => onCheckedChange(on)}
			className={className ? `${s.switch} ${className}` : s.switch}
			{...rest}
		>
			<BaseSwitch.Thumb className={s.thumb} />
		</BaseSwitch.Root>
	);
}
