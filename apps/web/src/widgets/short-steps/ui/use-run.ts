import { useState } from "react";
import type { JobRecord } from "@/shared/api";
import { errorMessage } from "@/shared/lib";

/** What a step's long work says under its button: what it does now, how far it is, why it failed. */
export interface Run {
	busy: boolean;
	message: string;
	progress: number;
	error: string | null;
	/** What was thrown, for a step that can do more about it than say it. */
	failure?: unknown;
}
/** A job's progress listener that says `label: the job's message`; its part of the bar is `share`, from `from`. */
export type SayProgress = (
	label: string,
	from?: number,
	share?: number,
) => (job: JobRecord) => void;

/** One step's long work: `start` runs it, saying `first` at once and `done` at its end. */
export function useRun() {
	const [run, setRun] = useState<Run>({
		busy: false,
		message: "",
		progress: 0,
		error: null,
	});
	const say: SayProgress =
		(label, from = 0, share = 1) =>
		(j) =>
			setRun((r) => ({
				...r,
				message: `${label}${j.message ? `: ${j.message}` : ""}`,
				progress: from + j.progress * share,
			}));
	const start = async (
		first: string,
		done: string,
		work: (say: SayProgress) => Promise<void>,
	) => {
		setRun({ busy: true, message: first, progress: 0, error: null });
		try {
			await work(say);
			setRun({ busy: false, message: done, progress: 1, error: null });
		} catch (e) {
			setRun((r) => ({
				...r,
				busy: false,
				error: errorMessage(e),
				failure: e,
			}));
		}
	};
	return { run, start };
}
