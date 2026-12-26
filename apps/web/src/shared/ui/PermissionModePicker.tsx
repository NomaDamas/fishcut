// 권한 모드 (glossary, #2572): 기본 or YOLO, in the AI dock's prompt for one conversation and in the settings for new ones.
import {
	PI_PERMISSION_MODE_LABELS,
	PI_PERMISSION_MODE_NOTES,
	PI_PERMISSION_MODES,
	type PiPermissionMode,
} from "@fishcut/core/agent";
import { OptionPicker } from "./OptionPicker.tsx";

const OPTIONS = PI_PERMISSION_MODES.map((mode) => ({
	value: mode,
	name: PI_PERMISSION_MODE_LABELS[mode],
	note: PI_PERMISSION_MODE_NOTES[mode],
}));

export function PermissionModePicker({
	label,
	value,
	compact,
	glass,
	disabled,
	busy,
	testId,
	onChange,
}: {
	label: string;
	value: PiPermissionMode;
	compact?: boolean;
	glass?: boolean;
	disabled?: boolean;
	busy?: boolean;
	testId?: string;
	onChange: (mode: PiPermissionMode) => void;
}) {
	const name = PI_PERMISSION_MODE_LABELS[value];
	return (
		<OptionPicker
			label={label}
			options={OPTIONS}
			value={value}
			current={compact ? `권한 ${name}` : name}
			compact={compact}
			glass={glass}
			disabled={disabled}
			busy={busy}
			warning={value === "yolo"}
			testId={testId}
			popupData={{ "data-permission-mode-picker": "" }}
			valueData={(mode) => ({ "data-permission-mode": mode })}
			onChange={(mode) => {
				if (mode !== value) onChange(mode);
			}}
		/>
	);
}
