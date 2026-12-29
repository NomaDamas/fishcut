// The source of the template a video was started with (#2543), while the project does not have that video: a template
// another person made holds no video file, and one's own may have lost its analysis. Its title, channel and link are
// shown as the text they are, and the video is fetched only when 내려받기 is pressed (`reference.download`, as for a
// pasted link). Once a reference is that video the card goes and the panel shows the reference.
import { Button, DownloadIcon } from "@/shared/ui";
import type { TemplateSource } from "../lib/analysis-link.ts";
import { DownloadStatus, useReferenceDownload } from "./download.tsx";
import { OpenAnalysis, type OpenAnalysisOf } from "./OpenAnalysis.tsx";
import s from "./TemplateSourceCard.module.css";

export function TemplateSourceCard({
	projectId,
	source: { name, title, channel, url },
	onAdded,
	onAnalyse,
}: {
	projectId: string;
	source: TemplateSource;
	onAdded(referenceId: string): void;
	onAnalyse: OpenAnalysisOf | undefined;
}) {
	const { state, start, stop } = useReferenceDownload(projectId, onAdded);
	return (
		<section
			className={s.card}
			aria-label="템플릿의 출처"
			data-testid="template-source"
		>
			<small className="dim">
				{name ? `템플릿 「${name}」의 출처` : "템플릿의 출처"}
			</small>
			{title ? <b>{title}</b> : null}
			{channel ? <span>{channel}</span> : null}
			{url ? (
				<>
					<a href={url} target="_blank" rel="noopener noreferrer">
						{url}
					</a>
					{state.busy ? (
						<Button
							data-testid="template-source-stop"
							onClick={() => void stop()}
						>
							멈추기
						</Button>
					) : (
						<Button
							variant="primary"
							data-testid="template-source-download"
							icon={<DownloadIcon />}
							onClick={() => void start(url)}
						>
							내려받기
						</Button>
					)}
					<DownloadStatus state={state} testId="template-source-status" />
					<OpenAnalysis link={url} onOpen={onAnalyse} />
				</>
			) : (
				<small className="dim">링크가 없어 내려받을 수 없습니다.</small>
			)}
		</section>
	);
}
