// The dialog of a settings row (#2589): a title, a line on what it is about, a short form or a few words, and the
// buttons at its foot. The shared Dialog owns the modal part (focus, Escape, the dimmed area).
import { type ReactNode, useId } from "react";
import { useCli } from "@/shared/api";
import { copyText } from "@/shared/lib";
import { Button, Dialog } from "@/shared/ui";
import s from "./SettingDialog.module.css";

export function SettingDialog({
	title,
	description,
	onClose,
	children,
	footer,
	"data-testid": testId,
}: {
	title: string;
	description?: ReactNode;
	onClose(): void;
	children?: ReactNode;
	/** The buttons; the one that does what the dialog is for comes last. */
	footer: ReactNode;
	"data-testid"?: string;
}) {
	const id = useId();
	return (
		<Dialog
			labelledBy={id}
			className="settings-dialog"
			onClose={onClose}
			{...(testId ? { "data-testid": testId } : {})}
		>
			<div className={s.panel}>
				<h2 id={id}>{title}</h2>
				{description ? <p className={s.description}>{description}</p> : null}
				{children}
				<div className={s.footer}>{footer}</div>
			</div>
		</Dialog>
	);
}

/**
 * What a plain browser tab shows where the app has a form: the daemon takes the change on its socket only, so the person
 * runs the command in a terminal.
 */
export function TerminalCommand({
	help,
	command,
	foreign,
	autoFocus,
	"data-testid": testId,
}: {
	help: string;
	command: string;
	/** Another program's command: the note on where Fishcut's own comes from does not belong to it. */
	foreign?: boolean;
	/** 복사 gets the focus when the dialog opens. */
	autoFocus?: boolean;
	/** On the command; its box has `-box` after it. */
	"data-testid": string;
}) {
	const cli = useCli();
	return (
		<div className="key-command" data-testid={`${testId}-box`}>
			<p>{foreign ? help : cli.withMenuNote(help)}</p>
			<code data-testid={testId}>{command}</code>
			<Button
				{...(autoFocus ? { "data-autofocus": true } : {})}
				onClick={() => void copyText(command)}
			>
				복사
			</Button>
		</div>
	);
}
