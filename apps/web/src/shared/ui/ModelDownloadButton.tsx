import { useEffect, useRef, useState } from "react";
import { daemon, type ModelDownload } from "@/shared/api";
import { CLIENT_FAILURE_SENTENCES, errorMessage } from "@/shared/lib";
import { useFocusRevision } from "@/shared/lib/use-focus-revision.ts";
import { Button } from "./Button.tsx";
import s from "./ModelDownloadButton.module.css";

function pending(job: ModelDownload | null): boolean {
	return job?.status === "queued" || job?.status === "running";
}

export function ModelDownloadButton({
	provider,
	model,
	onComplete,
}: {
	provider: string;
	model: string;
	onComplete?(): void;
}) {
	const [job, setJob] = useState<ModelDownload | null>(null);
	const [error, setError] = useState<string | null>(null);
	const live = useRef(true);
	useEffect(
		() => () => {
			live.current = false;
		},
		[],
	);
	// why it could not start (uv is not installed) is put right in another window: coming back takes the sentence away
	const focusRevision = useFocusRevision();
	useEffect(() => {
		if (focusRevision > 0) setError(null);
	}, [focusRevision]);
	const follow = async (id: string) => {
		let next = await daemon.modelDownload(id);
		while (pending(next)) {
			if (!live.current) return;
			setJob(next);
			await new Promise((resolve) => window.setTimeout(resolve, 600));
			if (!live.current) return;
			next = await daemon.modelDownload(id);
		}
		if (!live.current) return;
		setJob(next);
		if (next.status === "done") onComplete?.();
	};
	const start = async () => {
		if (pending(job)) return;
		setError(null);
		try {
			const started = await daemon.startModelDownload(provider, model);
			setJob(started);
			if (pending(started)) await follow(started.id);
			else if (started.status === "done") onComplete?.();
		} catch (e) {
			setError(errorMessage(e));
		}
	};
	const cancel = async () => {
		if (!job || !pending(job)) return;
		try {
			setJob(await daemon.cancelModelDownload(job.id));
		} catch (e) {
			setError(errorMessage(e));
		}
	};
	return (
		<div className={s.root} data-testid={`model-download-${model}`}>
			{job?.status === "done" ? (
				<span className={s.status} role="status">
					모델 준비 완료
				</span>
			) : pending(job) ? (
				<>
					<progress
						className={s.progress}
						max={1}
						value={job?.progress ?? 0}
						aria-label="모델 받기 진행률"
					/>
					<span className={s.status} role="status">
						{job?.message ?? "모델 받는 중"}
					</span>
					<Button onClick={() => void cancel()}>멈추기</Button>
				</>
			) : (
				<Button variant="primary" onClick={() => void start()}>
					모델 받기
				</Button>
			)}
			{/* the downloader's own words (`job.error`, its last log lines) stay in the daemon's job record */}
			{job?.status === "failed" ? (
				<>
					<span className={s.error} role="alert">
						{CLIENT_FAILURE_SENTENCES.model_download_failed}
					</span>
					<Button onClick={() => void start()}>다시 시도</Button>
				</>
			) : null}
			{job?.status === "canceled" ? (
				<Button onClick={() => void start()}>다시 받기</Button>
			) : null}
			{error ? (
				<span className={s.error} role="alert">
					{error}
				</span>
			) : null}
		</div>
	);
}
