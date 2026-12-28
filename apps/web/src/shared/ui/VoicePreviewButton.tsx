import { useEffect, useRef, useState } from "react";
import { daemon } from "../api/daemon.ts";
import { errorMessage } from "../lib/error-message.ts";
import { dropSound, holdsSound, takeSound } from "../lib/one-sound.ts";
import { Button } from "./Button.tsx";
import { LoaderIcon, PlayIcon, StopIcon } from "./icons.tsx";

// One sample plays at a time in the whole app (`shared/lib/one-sound.ts`); starting another one stops the first.
type Stop = () => void;

/**
 * The play/stop control of a voice's sample that the daemon answers with at `url`. Stopped while the daemon still reads
 * it, the request ends, and with it the reading.
 */
export function SampleButton({
	url,
	what,
	label,
	disabled = false,
	title,
	testId,
}: {
	url: string;
	/** 미리듣기 (the service's own free sample) or 시험 듣기 (a local model reads a line). */
	what: "미리듣기" | "시험 듣기";
	/** The voice's name, for the control's label. */
	label: string;
	disabled?: boolean;
	/** Why it is off. */
	title?: string | undefined;
	testId: string;
}) {
	const [state, setState] = useState<"idle" | "loading" | "playing">("idle");
	const [error, setError] = useState<string | null>(null);
	const stop = useRef<Stop | null>(null);
	// a sample stops when its voice changes or the control goes away
	useEffect(() => {
		void url;
		return () => stop.current?.();
	}, [url]);
	const toggle = async () => {
		if (state !== "idle") {
			stop.current?.();
			return;
		}
		setError(null);
		setState("loading");
		const controller = new AbortController();
		let audio: HTMLAudioElement | null = null;
		let object = "";
		const end = () => {
			controller.abort();
			audio?.pause();
			if (object) URL.revokeObjectURL(object);
			dropSound(end);
			stop.current = null;
			setState("idle");
		};
		takeSound(end);
		stop.current = end;
		try {
			const res = await fetch(url, {
				signal: controller.signal,
				credentials: "same-origin",
			});
			if (!res.ok) {
				const body = (await res.json().catch(() => null)) as {
					error?: { code?: string; message?: string };
				} | null;
				throw new Error(
					body?.error
						? errorMessage(body.error)
						: `${what}의 소리를 가져오지 못했습니다`,
				);
			}
			object = URL.createObjectURL(await res.blob());
			audio = new Audio(object);
			audio.onended = end;
			audio.onerror = () => {
				setError("이 소리를 재생하지 못했습니다");
				end();
			};
			await audio.play();
			if (holdsSound(end)) setState("playing");
		} catch (e) {
			if (!controller.signal.aborted) {
				setError(errorMessage(e));
				end();
			}
		}
	};
	return (
		<span className="voice-preview">
			<Button
				variant="ghost"
				data-testid={testId}
				data-state={state}
				aria-label={
					state === "idle"
						? `${label} ${what}`
						: state === "loading"
							? `${label} ${what} 불러오는 중`
							: `${label} ${what} 멈춤`
				}
				aria-pressed={state !== "idle"}
				aria-busy={state === "loading" || undefined}
				disabled={disabled}
				title={title}
				icon={
					state === "idle" ? (
						<PlayIcon />
					) : state === "loading" ? (
						<LoaderIcon spinning />
					) : (
						<StopIcon />
					)
				}
				onMouseDown={(e) => e.preventDefault()}
				onClick={(e) => {
					e.stopPropagation();
					void toggle();
				}}
			/>
			{error ? (
				<span role="alert" className="warn voice-preview-error">
					{error}
				</span>
			) : null}
		</span>
	);
}

/** 미리듣기 (glossary) of a service's voice: the service's free sample, never a synthesis. */
export function VoicePreviewButton({
	provider,
	voice,
	...rest
}: {
	provider: string;
	voice: string;
	label: string;
	disabled?: boolean;
}) {
	return (
		<SampleButton
			url={daemon.voicePreviewUrl(provider, voice)}
			what="미리듣기"
			testId="voice-preview"
			{...rest}
		/>
	);
}
