import type { PiThinkingLevel } from "@fishcut/core/agent";
import { OptionPicker } from "./OptionPicker.tsx";

export const THINKING_LEVEL_LABELS: Record<PiThinkingLevel, string> = {
	off: "끔",
	minimal: "최소",
	low: "낮음",
	medium: "보통",
	high: "높음",
	xhigh: "매우 높음",
	max: "최대",
};

interface Props {
	label: string;
	levels: readonly PiThinkingLevel[];
	value: PiThinkingLevel | "";
	automatic: string;
	effective?: PiThinkingLevel | null | undefined;
	disabled?: boolean | undefined;
	testId?: string;
	compact?: boolean;
	/** Its list is glass (over a conversation). */
	glass?: boolean;
	onChange: (level: PiThinkingLevel | "") => void;
}

export function AgentThinkingPicker({
	label,
	levels,
	value,
	automatic,
	effective,
	disabled,
	testId,
	compact = false,
	glass = false,
	onChange,
}: Props) {
	const effectiveText = effective
		? THINKING_LEVEL_LABELS[effective]
		: undefined;
	const current = value
		? compact
			? `추론 · ${THINKING_LEVEL_LABELS[value]}`
			: THINKING_LEVEL_LABELS[value]
		: compact
			? effectiveText
				? `추론 · ${effectiveText}`
				: "추론 · 기본"
			: effectiveText
				? `${automatic} · ${effectiveText}`
				: automatic;
	return (
		<OptionPicker<PiThinkingLevel | "">
			label={label}
			options={[
				{ value: "", name: automatic, note: effectiveText },
				...levels.map((level) => ({
					value: level,
					name: THINKING_LEVEL_LABELS[level],
					note: level,
				})),
			]}
			value={value}
			current={current}
			disabled={disabled}
			testId={testId}
			compact={compact}
			glass={glass}
			popupData={{ "data-agent-thinking-picker": "" }}
			valueData={(level) => ({ "data-thinking-level": level || "default" })}
			onChange={onChange}
		/>
	);
}
