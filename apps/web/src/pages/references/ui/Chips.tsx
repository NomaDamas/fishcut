// The rows of small buttons under the input: what to look through, the services, and what can be done with the choice.
import type { ShelfPlatform } from "@fishcut/core/discovery/shelf";
import type { ReactNode } from "react";
import { serviceTitle } from "../lib/services.ts";
import s from "./references.module.css";
import { ServiceIcon } from "./ServiceMark.tsx";

export function Chip({
	pressed,
	count,
	hint,
	disabled,
	testId,
	onPress,
	children,
}: {
	/** Left out for a button that does something rather than chooses. */
	pressed?: boolean;
	count?: number | undefined;
	hint?: string | undefined;
	disabled?: boolean;
	testId?: string;
	onPress(): void;
	children: ReactNode;
}) {
	return (
		<button
			type="button"
			className={pressed === undefined ? `${s.chip} ${s.doing}` : s.chip}
			aria-pressed={pressed}
			title={hint}
			// stays in the focus order: a press that waits for the daemon must not drop the focus
			aria-disabled={disabled || undefined}
			data-testid={testId}
			onClick={disabled ? undefined : onPress}
		>
			{children}
			{count === undefined ? null : (
				<span className={s.count}>{count.toLocaleString("ko-KR")}</span>
			)}
		</button>
	);
}

export function ServiceChoices({
	choices,
	value,
	onPick,
}: {
	choices: readonly { id: ShelfPlatform; count: number }[];
	value: ShelfPlatform | undefined;
	onPick(platform: ShelfPlatform | undefined): void;
}) {
	// the pressed one stays when nothing of it is left, or it could not be let go of
	const shown =
		value && !choices.some((c) => c.id === value)
			? [...choices, { id: value, count: 0 }]
			: choices;
	return (
		<fieldset className={s.services} aria-label="서비스">
			{shown.map(({ id, count }) => {
				const words = `${serviceTitle(id)} ${count.toLocaleString("ko-KR")}개`;
				return (
					<button
						key={id}
						type="button"
						className={s.service}
						aria-pressed={value === id}
						aria-label={words}
						title={words}
						data-testid={`references-service-${id}`}
						onClick={() => onPick(value === id ? undefined : id)}
					>
						<ServiceIcon platform={id} />
					</button>
				);
			})}
		</fieldset>
	);
}
