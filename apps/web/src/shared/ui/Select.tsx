import type { ReactNode, SelectHTMLAttributes } from "react";

/**
 * A select of `[value, what it says]` options; `children` are options that stand before them. With `label` it stands
 * in that label, after its words.
 */
export function Select<T extends string>({
	options = [],
	onPick,
	label,
	labelClass,
	children,
	...rest
}: Omit<SelectHTMLAttributes<HTMLSelectElement>, "value" | "onChange"> & {
	value: T;
	options?: readonly (readonly [T, ReactNode])[];
	onPick(value: T): void;
	label?: ReactNode;
	labelClass?: string;
}) {
	const select = (
		<select {...rest} onChange={(e) => onPick(e.currentTarget.value as T)}>
			{children}
			{options.map(([value, says]) => (
				<option key={value} value={value}>
					{says}
				</option>
			))}
		</select>
	);
	if (label === undefined) return select;
	return (
		// biome-ignore lint/a11y/noLabelWithoutControl: its control is the select above
		<label className={labelClass}>
			{label}
			{select}
		</label>
	);
}
