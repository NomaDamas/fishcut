// The labeled controls the 게시 panel's forms are made of: what stands in a line and a choice in a line.
import type { ComponentProps, InputHTMLAttributes } from "react";
import { Select } from "@/shared/ui/Select.tsx";

type InputProps = Omit<InputHTMLAttributes<HTMLInputElement>, "onChange">;

export function Field({
	label,
	onText,
	...input
}: InputProps & { label: string; onText(text: string): void }) {
	return (
		<label className="publish-field">
			<span>{label}</span>
			<input
				className="insp-input"
				{...input}
				onChange={(e) => onText(e.currentTarget.value)}
			/>
		</label>
	);
}

export function Pick<T extends string>({
	label,
	...select
}: ComponentProps<typeof Select<T>> & { label: string }) {
	return (
		<Select
			{...select}
			labelClass="publish-field"
			label={<span>{label}</span>}
		/>
	);
}
