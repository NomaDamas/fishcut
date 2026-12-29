// 「영상 분석에서 열기」 (#2543): the analysis of a reference's link, in the start window. An analysis that is there is
// opened and nothing more; a new one starts with the link as its first request. The wait and the failure stay at the
// button, since the analysis may open in another window. Off with one line of why where there is no such link.
import { useId, useState } from "react";
import { ANALYSIS_NOT_HERE, errorMessage } from "@/shared/lib";
import { AnalysisIcon, Button, LoaderIcon } from "@/shared/ui";
import { analysisLink } from "../lib/analysis-link.ts";
import s from "./OpenAnalysis.module.css";

/** Resolves once the start window is asked to show the analysis; rejects with why it could not be opened. */
export type OpenAnalysisOf = (url: string) => Promise<void>;

export function OpenAnalysis({
	link,
	onOpen,
}: {
	/** The reference's link as the document holds it. */
	link: unknown;
	/** Absent where no analysis can be started: the remote address. */
	onOpen: OpenAnalysisOf | undefined;
}) {
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string>();
	const why = useId();
	const to = analysisLink(link);
	const off =
		"refused" in to ? to.refused : onOpen ? undefined : ANALYSIS_NOT_HERE;
	const open = async () => {
		if (!("url" in to) || !onOpen) return;
		setBusy(true);
		setError(undefined);
		try {
			await onOpen(to.url);
		} catch (e) {
			setError(errorMessage(e));
		} finally {
			setBusy(false);
		}
	};
	return (
		<div className={s.open}>
			<Button
				data-testid="reference-analyse"
				icon={busy ? <LoaderIcon spinning /> : <AnalysisIcon />}
				disabled={busy || off !== undefined}
				focusableWhenDisabled
				aria-describedby={off || error ? why : undefined}
				onClick={() => void open()}
			>
				{busy ? "분석 여는 중" : "영상 분석에서 열기"}
			</Button>
			{off ? (
				<small id={why} className="dim" data-testid="reference-analyse-off">
					{off}
				</small>
			) : error ? (
				<small
					id={why}
					className="reference-error"
					role="alert"
					data-testid="reference-analyse-error"
				>
					{error}
				</small>
			) : null}
		</div>
	);
}
