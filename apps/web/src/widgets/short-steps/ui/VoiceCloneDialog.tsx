import { useEffect, useId, useRef, useState } from "react";
import { daemon } from "@/shared/api";
import { CLIENT_FAILURE_SENTENCES, errorMessage, withKind } from "@/shared/lib";
import {
	Button,
	CloseIcon,
	Dialog,
	LoaderIcon,
	ModelDownloadButton,
	StopIcon,
} from "@/shared/ui";
import s from "./VoiceCloneDialog.module.css";

const REFERENCE_TEXT: Record<string, string> = {
	ko: "안녕하세요. 이 문장을 자연스럽게 읽으면 내 목소리를 로컬 음성 생성에 사용할 수 있습니다.",
	en: "Hello. Read this sentence naturally so your voice can be used by the local speech model.",
};
const FALLBACK_TEXT =
	REFERENCE_TEXT.en ?? "Hello. Read this sentence naturally.";

type RecordingState = "idle" | "recording" | "recorded" | "saving";

export function VoiceCloneDialog({
	language,
	provider,
	model,
	modelReady,
	onModelReady,
	onClose,
	onRegistered,
}: {
	language: string;
	provider: string;
	model: string;
	modelReady: boolean;
	onModelReady(): void;
	onClose(): void;
	onRegistered(name: string): void;
}) {
	const titleId = useId();
	const [state, setState] = useState<RecordingState>("idle");
	const [blob, setBlob] = useState<Blob | null>(null);
	const [audioUrl, setAudioUrl] = useState<string | null>(null);
	const [name, setName] = useState("");
	const [text, setText] = useState(REFERENCE_TEXT[language] ?? FALLBACK_TEXT);
	const [error, setError] = useState<string | null>(null);
	const recorder = useRef<MediaRecorder | null>(null);
	const stream = useRef<MediaStream | null>(null);
	const chunks = useRef<Blob[]>([]);

	useEffect(() => {
		setText(REFERENCE_TEXT[language] ?? FALLBACK_TEXT);
	}, [language]);
	useEffect(
		() => () => {
			stream.current?.getTracks().forEach((track) => {
				track.stop();
			});
			if (audioUrl) URL.revokeObjectURL(audioUrl);
		},
		[audioUrl],
	);

	const stopTracks = () => {
		stream.current?.getTracks().forEach((track) => {
			track.stop();
		});
		stream.current = null;
		recorder.current = null;
	};

	const start = async () => {
		setError(null);
		if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {
			setError(CLIENT_FAILURE_SENTENCES.microphone_unsupported);
			return;
		}
		try {
			const input = await navigator.mediaDevices.getUserMedia({ audio: true });
			stream.current = input;
			setBlob(null);
			setAudioUrl((old) => {
				if (old) URL.revokeObjectURL(old);
				return null;
			});
			chunks.current = [];
			const mimeType = [
				"audio/webm;codecs=opus",
				"audio/webm",
				"audio/ogg",
			].find((value) => MediaRecorder.isTypeSupported(value));
			const next = mimeType
				? new MediaRecorder(input, { mimeType })
				: new MediaRecorder(input);
			recorder.current = next;
			next.ondataavailable = (event) => {
				if (event.data.size > 0) chunks.current.push(event.data);
			};
			next.onstop = () => {
				const made = new Blob(chunks.current, {
					type: next.mimeType || "audio/webm",
				});
				setBlob(made);
				setAudioUrl((old) => {
					if (old) URL.revokeObjectURL(old);
					return URL.createObjectURL(made);
				});
				setState("recorded");
				stopTracks();
			};
			next.start(200);
			setState("recording");
		} catch (e) {
			stopTracks();
			setError(
				e instanceof DOMException && e.name === "NotAllowedError"
					? CLIENT_FAILURE_SENTENCES.microphone_denied
					: withKind(CLIENT_FAILURE_SENTENCES.microphone_failed, e),
			);
		}
	};

	const stop = () => {
		if (recorder.current?.state === "recording") recorder.current.stop();
	};

	const save = async () => {
		if (!blob || !name.trim() || !text.trim()) return;
		setState("saving");
		setError(null);
		try {
			await daemon.registerVoice({
				name: name.trim(),
				language,
				text,
				audio: blob,
			});
			onRegistered(name.trim());
		} catch (e) {
			setState("recorded");
			setError(errorMessage(e));
		}
	};

	const close = () => {
		const active = recorder.current;
		if (active?.state === "recording") {
			active.onstop = null;
			active.stop();
		} else stopTracks();
		onClose();
	};
	const captionUrl = `data:text/vtt;charset=utf-8,${encodeURIComponent(
		`WEBVTT\n\n00:00.000 --> 00:30.000\n${text}`,
	)}`;

	return (
		<Dialog
			labelledBy={titleId}
			onClose={close}
			data-testid="voice-clone-dialog"
		>
			<div className={s.panel}>
				<header className={s.head}>
					<h2 id={titleId}>내 목소리 등록</h2>
					<button
						type="button"
						className={s.close}
						aria-label="닫기"
						onClick={close}
					>
						<CloseIcon />
					</button>
				</header>
				{!modelReady ? (
					<div className={s.fields}>
						<p className={s.status} role="status">
							이 기기에 로컬 음성 생성 모델이 없습니다.
						</p>
						<ModelDownloadButton
							provider={provider}
							model={model}
							onComplete={onModelReady}
						/>
					</div>
				) : (
					<>
						<p className={s.guide}>
							<strong>조용한 곳에서 한 번 읽어 주세요</strong>
							<q>{text}</q>
						</p>
						<div className={s.fields}>
							<label className={s.field}>
								<span>목소리 이름</span>
								<input
									data-testid="voice-clone-name"
									value={name}
									placeholder="예: my-voice"
									onChange={(event) => setName(event.target.value)}
								/>
							</label>
							<label className={s.field}>
								<span>실제로 읽은 문장</span>
								<textarea
									data-testid="voice-clone-text"
									value={text}
									onChange={(event) => setText(event.target.value)}
								/>
							</label>
						</div>
						<div className={s.actions}>
							{state === "recording" ? (
								<Button variant="primary" onClick={stop}>
									<span className={s.recording}>
										<StopIcon />
									</span>{" "}
									녹음 멈추기
								</Button>
							) : (
								<Button
									onClick={() => void start()}
									disabled={state === "saving"}
								>
									{blob ? "다시 녹음" : "녹음 시작"}
								</Button>
							)}
							{audioUrl ? (
								<audio controls src={audioUrl} aria-label="녹음 미리듣기">
									<track
										kind="captions"
										src={captionUrl}
										srcLang={language}
										label="전사문"
										default
									/>
								</audio>
							) : null}
							<Button
								variant="primary"
								disabled={
									!blob || !name.trim() || !text.trim() || state === "saving"
								}
								icon={state === "saving" ? <LoaderIcon spinning /> : undefined}
								onClick={() => void save()}
							>
								{state === "saving" ? "등록하는 중" : "목소리 등록"}
							</Button>
						</div>
					</>
				)}
				{error ? (
					<p className={s.error} role="alert">
						{error}
					</p>
				) : null}
			</div>
		</Dialog>
	);
}
