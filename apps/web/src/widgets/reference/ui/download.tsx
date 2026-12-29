// One `reference.download` job of the 레퍼런스 panel (glossary 내려받기): started for a link, followed and stopped the same
// way by the link field (ReferenceDownload) and the card of the template's source (TemplateSourceCard).
import { useRef, useState } from "react";
import { daemon, jobProgressText, runJob } from "@/shared/api";
import { errorMessage } from "@/shared/lib";
import { LoaderIcon } from "@/shared/ui";

export interface DownloadState {
	busy: boolean;
	message: string;
	error: string | null;
}

export function useReferenceDownload(
	projectId: string,
	/** The new reference's id, so the panel can show it. */
	onAdded: (referenceId: string) => void,
) {
	const [state, setState] = useState<DownloadState>({
		busy: false,
		message: "",
		error: null,
	});
	const jobId = useRef<string | null>(null);
	const stopped = useRef(false);

	/** True once the video is in the project. */
	const start = async (link: string): Promise<boolean> => {
		if (state.busy) return false;
		stopped.current = false;
		jobId.current = null;
		setState({ busy: true, message: "시작", error: null });
		try {
			const job = await runJob(
				projectId,
				"reference.download",
				{ url: link },
				(j) => {
					jobId.current = j.id;
					setState({
						busy: true,
						message: jobProgressText(j),
						error: null,
					});
				},
			);
			const id = (job.result as { reference_id?: string } | null)?.reference_id;
			setState({ busy: false, message: "내려받음", error: null });
			if (id) onAdded(id);
			return true;
		} catch (e) {
			setState({
				busy: false,
				message: "",
				error: stopped.current ? "멈췄습니다" : errorMessage(e),
			});
			return false;
		}
	};

	const stop = async () => {
		const id = jobId.current;
		if (!id) return;
		stopped.current = true;
		setState((current) => ({
			...current,
			message: "멈추는 중",
			error: null,
		}));
		try {
			await daemon.cancelJob(id);
		} catch (e) {
			stopped.current = false;
			setState((current) => ({
				...current,
				message: "계속 실행 중",
				error: `멈추지 못했습니다: ${errorMessage(e)}`,
			}));
		}
	};

	return { state, start, stop };
}

export function DownloadStatus({
	state,
	testId,
}: {
	state: DownloadState;
	testId: string;
}) {
	return (
		<small
			className={state.error ? "reference-error" : "dim"}
			data-testid={testId}
			role="status"
		>
			{state.busy ? (
				<>
					<LoaderIcon spinning inline size={12} />{" "}
				</>
			) : null}
			{state.error ?? state.message}
		</small>
	);
}
