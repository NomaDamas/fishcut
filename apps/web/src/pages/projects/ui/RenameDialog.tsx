// 이름 바꾸기 of a project on 모든 영상 (#1733): a small dialog with the name in a field. It sends the same command the
// editor's project settings send (`document.set_name`, one history entry), so the rename can be undone in the editor.
// The daemon refuses an empty name; its sentence shows under the field.
import { type FormEvent, useId, useState } from "react";
import { daemon, type ProjectSummary } from "@/shared/api";
import { useWork } from "@/shared/lib/use-work.ts";
import { Button, Dialog } from "@/shared/ui";
import s from "./RenameDialog.module.css";

export function RenameDialog({
	project,
	onDone,
	onClose,
}: {
	project: ProjectSummary;
	/** The new name was saved. */
	onDone(): void;
	onClose(): void;
}) {
	const titleId = useId();
	const [name, setName] = useState(project.name);
	const { busy, error, run } = useWork();
	const trimmed = name.trim();
	const unchanged = trimmed === project.name;

	const submit = async (event: FormEvent) => {
		event.preventDefault();
		if (busy || !trimmed) return;
		// nothing to send for the same name: the dialog just closes
		if (unchanged) {
			onClose();
			return;
		}
		await run(async () => {
			await daemon.renameProject(project.id, trimmed);
			onDone();
		});
	};

	return (
		<Dialog
			labelledBy={titleId}
			onClose={onClose}
			className="settings-dialog"
			data-testid="rename-dialog"
		>
			<form className={s.panel} onSubmit={(e) => void submit(e)}>
				<h2 id={titleId} className={s.title}>
					이름 바꾸기
				</h2>
				<input
					className={`field-input ${s.field}`}
					aria-label="영상 이름"
					data-autofocus
					data-testid="rename-name"
					value={name}
					autoComplete="off"
					spellCheck={false}
					onChange={(e) => setName(e.target.value)}
					onFocus={(e) => e.currentTarget.select()}
					// the dialog leaves Escape to a text field, so the field closes it
					onKeyDown={(e) => {
						if (e.key !== "Escape") return;
						e.preventDefault();
						onClose();
					}}
				/>
				{error ? (
					<p className="warn" role="alert" data-testid="rename-error">
						{error}
					</p>
				) : null}
				<div className={s.actions}>
					<Button onClick={onClose}>취소</Button>
					<Button
						type="submit"
						variant="primary"
						disabled={busy || !trimmed}
						data-testid="rename-save"
					>
						바꾸기
					</Button>
				</div>
			</form>
		</Dialog>
	);
}
