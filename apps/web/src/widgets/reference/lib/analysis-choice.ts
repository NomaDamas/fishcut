// The 분석 작업면 remembers its 분석 모델 and 전사 per project (#2198): the next analysis of the same project starts from
// what was picked last. 전사 starts on (#2420, the same default as the daemon and the CLI); a person's off choice is
// kept like any other pick. It is this device's view setting (localStorage, like the other `fishcut.*` view settings), not
// document data, so the CLI and another device keep their own defaults. The paid confirmation of rea-video is never
// kept: it covers one run (ReaVideoOptions).
import { readViewSetting, writeViewSetting } from "@/shared/lib";

export interface AnalysisChoice {
	/** The model id; "" is 기본 (no `model` param). */
	readonly model: string;
	readonly transcript: boolean;
}

/** Before anything is picked: 기본 and 전사 on (#2420; it started off from #1210 to #2420 because 전사 is slow). */
export const FIRST_CHOICE: AnalysisChoice = { model: "", transcript: true };

const key = (projectId: string) => `fishcut.reference-analysis.${projectId}`;

export function readAnalysisChoice(projectId: string): AnalysisChoice {
	const raw = readViewSetting(key(projectId));
	if (!raw) return FIRST_CHOICE;
	try {
		const v = JSON.parse(raw) as Partial<AnalysisChoice>;
		return {
			model: typeof v.model === "string" ? v.model : FIRST_CHOICE.model,
			transcript:
				typeof v.transcript === "boolean"
					? v.transcript
					: FIRST_CHOICE.transcript,
		};
	} catch {
		return FIRST_CHOICE;
	}
}

export function writeAnalysisChoice(
	projectId: string,
	choice: AnalysisChoice,
): void {
	writeViewSetting(
		key(projectId),
		JSON.stringify({ model: choice.model, transcript: choice.transcript }),
	);
}
