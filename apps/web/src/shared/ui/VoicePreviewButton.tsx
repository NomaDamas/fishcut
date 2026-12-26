import { useEffect, useRef, useState } from "react";
import { daemon } from "../api/daemon.ts";
import { errorMessage } from "../lib/error-message.ts";
import { dropSound, holdsSound, takeSound } from "../lib/one-sound.ts";
import { Button } from "./Button.tsx";
import { PlayIcon, StopIcon } from "./icons.tsx";

// 미리듣기 (glossary): one sample plays at a time in the whole app (`shared/lib/one-sound.ts`); starting another one
// stops the first.
type Stop = () => void;

/** The play/stop control of one voice. The daemon serves the sample from its cache (the service's free sample, never a synthesis). */
export function VoicePreviewButton({
	provider,
	voice,
	label,
	disabled = false,
}: {
	provider: string;
	voice: string;
	/** The voice's name, for the control's label. */
	label: string;
	disabled?: boolean;
}) {
	const [state, setState] = useState<"idle" | "loading" | "playing">("idle");
	const [error, setError] = useState<string | null>(null);
	const stop = useRef<Stop | null>(null);
	// a sample stops when its voice changes or the control goes away
	useEffect(() => {
		void provider;
		void voice;
		return () => stop.current?.();
	}, [provider, voice]);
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
			const res = await fetch(daemon.voicePreviewUrl(provider, voice), {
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
						: "미리듣기를 가져오지 못했습니다",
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
				data-testid="voice-preview"
				data-state={state}
				aria-label={
					state === "idle" ? `${label} 미리듣기` : `${label} 미리듣기 멈춤`
				}
				aria-pressed={state !== "idle"}
				disabled={disabled}
				icon={state === "idle" ? <PlayIcon /> : <StopIcon />}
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
