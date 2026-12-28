// A folding section of the inspector (chevron headers): `closed` starts it folded. `tools` sit at the right of the
// header (CapCut식: the section's 초기화 and its < ◇ > keyframe buttons). A <summary> is itself the control that folds,
// so the tools are not inside it: they come before the <details> in a wrapper and are laid over the header's right
// end, which keeps pressing a tool from folding the section without a click handler.
import type { ReactNode } from "react";
import { type DocumentEditor, DraftButton } from "@/features/edit";
import type { CommandJson } from "@/shared/api";
import { ResetIcon } from "@/shared/ui";

export function Section({
	title,
	children,
	closed,
	testId,
	tools,
}: {
	title: string;
	children: ReactNode;
	closed?: boolean;
	testId?: string;
	tools?: ReactNode;
}) {
	const details = (
		<details className="insp-section" open={!closed} data-testid={testId}>
			<summary>{title}</summary>
			<div className="insp-section-body">{children}</div>
		</details>
	);
	if (!tools) return details;
	return (
		<div className="insp-section-wrap">
			<span className="insp-section-tools">{tools}</span>
			{details}
		</div>
	);
}

export function SectionReset({
	editor,
	name,
	testId,
	commands,
	disabled = commands.length === 0,
}: {
	editor: DocumentEditor;
	name: string;
	testId: string;
	commands: CommandJson[];
	disabled?: boolean;
}) {
	const label = `${name} 초기화`;
	return (
		<DraftButton
			className="insp-section-reset"
			data-testid={testId}
			aria-label={label}
			title={label}
			disabled={disabled}
			commands={disabled ? null : commands}
			onPress={() => void editor.apply(commands, label)}
		>
			<ResetIcon size={14} />
		</DraftButton>
	);
}
