import type { InputHTMLAttributes, ReactNode } from "react";

/** A checkbox in its label, before what it says. */
export function Check({
	children,
	onCheck,
	className = "reference-check",
	title,
	...input
}: Omit<InputHTMLAttributes<HTMLInputElement>, "onChange"> & {
	children: ReactNode;
	onCheck(checked: boolean): void;
}) {
	return (
		<label className={className} title={title}>
			<input
				type="checkbox"
				{...input}
				onChange={(e) => onCheck(e.currentTarget.checked)}
			/>
			{children}
		</label>
	);
}
