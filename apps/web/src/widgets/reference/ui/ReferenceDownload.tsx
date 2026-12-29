// 내려받기 of the 레퍼런스 panel (#904, glossary 내려받기): paste a video link, the daemon job `reference.download`
// fetches it with yt-dlp into the project as a reference (one history entry), keeping its title, uploader, channel,
// upload date, views, link, license and the tool version on the asset. The rights notice sits above the link field
// (a reference is for analysis and never goes into the export). The job can be stopped while it runs.
import { REFERENCE_RIGHTS_NOTICE } from "@fishcut/core/document";
import { useState } from "react";
import { DownloadStatus, useReferenceDownload } from "./download.tsx";

export interface ReferenceDownloadProps {
	projectId: string;
	/** The new reference's id, so the panel can show it. */
	onAdded(referenceId: string): void;
}

export function ReferenceDownload({
	projectId,
	onAdded,
}: ReferenceDownloadProps) {
	const [url, setUrl] = useState("");
	const { state, start, stop } = useReferenceDownload(projectId, onAdded);
	const send = async () => {
		const link = url.trim();
		if (link && (await start(link))) setUrl("");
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
							void send();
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
						onClick={() => void send()}
					>
						내려받기
					</button>
				)}
			</div>
			<DownloadStatus state={state} testId="reference-download-status" />
		</div>
	);
}
