// 내려받기 of the 레퍼런스 panel (#904, glossary 내려받기): paste a video link, the daemon job `reference.download`
// fetches it with yt-dlp into the project as a reference (one history entry), keeping its title, uploader, channel,
// upload date, views, link, license and the tool version on the asset. The rights notice sits above the link field
// (a reference is for analysis and never goes into the export). The job can be stopped while it runs.
import { REFERENCE_RIGHTS_NOTICE } from "@fishcut/core/document";
import { useRef, useState } from "react";
import { daemon, jobProgressText, runJob } from "@/shared/api";
import { errorMessage } from "@/shared/lib";
import { LoaderIcon } from "@/shared/ui";

export interface ReferenceDownloadProps {
	projectId: string;
	/** The new reference's id, so the panel can show it. */
	onAdded(referenceId: string): void;
}

interface State {
	busy: boolean;
	message: string;
	error: string | null;
}

export function ReferenceDownload({
	projectId,
	onAdded,
}: ReferenceDownloadProps) {
	const [url, setUrl] = useState("");
	const [state, setState] = useState<State>({
		busy: false,
		message: "",
		error: null,
	});
	const jobId = useRef<string | null>(null);
	const stopped = useRef(false);

	const start = async () => {
		const link = url.trim();
		if (!link || state.busy) return;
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
			setUrl("");
			setState({ busy: false, message: "내려받음", error: null });
			if (id) onAdded(id);
		} catch (e) {
			setState({
				busy: false,
				message: "",
				error: stopped.current ? "멈췄습니다" : errorMessage(e),
			});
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

	return (
		<div className="reference-download" data-testid="reference-download-box">
			<small className="dim" data-testid="reference-rights">
				{REFERENCE_RIGHTS_NOTICE}
			</small>
			<div className="reference-download-row">
				<input
					type="url"
					inputMode="url"
					aria-label="내려받을 영상 링크"
					placeholder="영상 링크(https://...)"
					data-testid="reference-url"
					value={url}
					disabled={state.busy}
					onChange={(e) => setUrl(e.currentTarget.value)}
					onKeyDown={(e) => {
						if (e.key === "Enter") {
							e.preventDefault();
							void start();
						}
					}}
				/>
				{state.busy ? (
					<button
						type="button"
						data-testid="reference-download-cancel"
						onClick={() => void stop()}
					>
						멈추기
					</button>
				) : (
					<button
						type="button"
						data-testid="reference-download"
						disabled={!url.trim()}
						onClick={() => void start()}
					>
						내려받기
					</button>
				)}
			</div>
			<small
				className={state.error ? "reference-error" : "dim"}
				data-testid="reference-download-status"
				role="status"
			>
				{state.busy ? (
					<>
						<LoaderIcon spinning inline size={12} />{" "}
					</>
				) : null}
				{state.error ?? state.message}
			</small>
		</div>
	);
}
