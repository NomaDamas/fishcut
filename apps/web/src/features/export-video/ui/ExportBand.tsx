// The band under the toolbar while an export runs and after it: progress with 멈추기 (cancels the job; nothing is
// left at the path), then the finished file with what a person does next. In the desktop app "Finder에서 보기"
// reveals the file (the preload's showFile, checked in main); everywhere "경로 복사" puts the path on the clipboard.
import { useState } from "react";
import { canShowFile, copyText, showFile } from "@/shared/lib";
import { Button } from "@/shared/ui";
import type { ExportState } from "../model/export-video.ts";

export function ExportBand({
	state,
	onStop,
}: {
	state: ExportState;
	/** The 멈추기 button while an export runs. */
	onStop?: () => void;
}) {
	const [copied, setCopied] = useState<string | null>(null);
	const [revealError, setRevealError] = useState(false);
	if (state.status === "idle") return null;
	const file = state.file;
	return (
		<div
			className={`export-band is-${state.status}`}
			data-testid="export-status"
			data-status={state.status}
			data-file={file ?? ""}
			data-job-id={state.jobId ?? ""}
			role="status"
		>
			{state.status === "done" || state.status === "canceled" ? null : (
				<progress max={1} value={state.progress} />
			)}
			<span className="export-band-text">
				{state.status === "done" ? (
					<>
						내보냄:{" "}
						<span className="mono" title={file ?? ""}>
							{file}
						</span>
						{state.audioFile ? (
							<>
								{" "}
								/ 소리:{" "}
								<span
									className="mono"
									title={state.audioFile}
									data-testid="export-audio-path"
								>
									{state.audioFile}
								</span>
							</>
						) : null}
					</>
				) : state.status === "failed" ? (
					`내보내기 실패: ${state.error ?? ""}`
				) : state.status === "canceled" ? (
					"내보내기를 멈췄습니다. 파일은 만들지 않았습니다"
				) : (
					(state.message ?? "내보내는 중")
				)}
			</span>
			{state.status === "running" && onStop ? (
				<Button data-testid="export-stop" onClick={onStop}>
					멈추기
				</Button>
			) : null}
			{state.status === "done" && file ? (
				<span className="export-band-actions">
					{canShowFile() ? (
						<Button
							data-testid="export-reveal"
							onClick={() =>
								void showFile(file).then((ok) => setRevealError(!ok))
							}
						>
							Finder에서 보기
						</Button>
					) : null}
					<Button
						data-testid="export-copy"
						data-copied={copied === file ? "1" : "0"}
						onClick={() =>
							void copyText(file).then((ok) => setCopied(ok ? file : null))
						}
					>
						{copied === file ? "복사함" : "경로 복사"}
					</Button>
					{revealError ? (
						<span className="warn">파일을 찾지 못했습니다</span>
					) : null}
				</span>
			) : null}
		</div>
	);
}
