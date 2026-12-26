// Starting a project from the start window (#1017 #774 #1732): one path for every button that makes or opens one.
// The "새 영상" tile, a template card and the toolbar's "새 영상" all call `create`, so the same
// words do the same thing: the daemon picks the folder and the name, a card adds
// its frame and style in the same call `create --frame --style` sends, and the editor opens. One run at a time.
import { startCommands, startsComposition } from "@fishcut/core/templates";
import { useCallback, useRef, useState } from "react";
import type { TemplateCard } from "@/entities/template-card";
import { type CommandJson, daemon, runJob } from "@/shared/api";
import { errorMessage } from "@/shared/lib";

export interface ProjectStarter {
	/** A start is running: every start button waits. */
	busy: boolean;
	/** Why the last start failed (the sentence `errorMessage` gives), or null. */
	error: string | null;
	/** A new project: a card's frame and style, or null for an empty document. Opens the editor on it. */
	create(card: TemplateCard | null): Promise<void>;
	/** An existing project folder. Opens the editor on it. */
	open(folder: string): Promise<void>;
	clearError(): void;
}

export function useProjectStarter(
	onOpen: (id: string) => void,
): ProjectStarter {
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	// state lags a render behind a second click; the ref is what stops it
	const running = useRef(false);

	const run = useCallback(
		async (work: () => Promise<string>) => {
			if (running.current) return;
			running.current = true;
			setBusy(true);
			setError(null);
			try {
				onOpen(await work());
			} catch (err) {
				setError(errorMessage(err));
			} finally {
				running.current = false;
				setBusy(false);
			}
		},
		[onOpen],
	);

	// #1017: a new video needs no folder; the daemon makes one in its projects folder and answers where.
	// #774: one template card is one step: frame.apply (the card's frame), and with a typed line the script's first
	// line and its planned times in the same history entry (the same commands `create --frame` and `script.set` send).
	const create = useCallback(
		(card: TemplateCard | null) =>
			run(async () => {
				const r = await daemon.createProject();
				if (card) {
					const { frame, style } = card;
					const start = startCommands(frame, style);
					await daemon.apply(
						r.project.id,
						start.commands as CommandJson[],
						start.label,
					);
					// a HyperFrames frame's picture is a composition: its starter goes into the project folder, as
					// `create --frame` does (job composition.start, no history entry)
					if (startsComposition(frame))
						await runJob(
							r.project.id,
							"composition.start",
							{ frame: frame.id },
							() => {},
						);
				}
				return r.project.id;
			}),
		[run],
	);

	const open = useCallback(
		(folder: string) =>
			run(async () => (await daemon.openProject(folder, {})).project.id),
		[run],
	);

	const clearError = useCallback(() => setError(null), []);

	return { busy, error, create, open, clearError };
}
