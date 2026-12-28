// The voice of the narration that is there, in the 만들기 step (#1623): the voice it was made with (the asset's 출처
// 기록), the voices this project made before it (나레이션 목소리 기록, `voice_history`) with one click to go back to one,
// and 시험 듣기 (glossary): one script line read with a voice to listen to before the narration is made. A 시험 듣기 is
// the daemon's job `speech.sample`: it changes neither the document nor its history and is made of the same cached clips
// as the real run. An API voice (paid) needs the 유료 생성 1회 확인 first, as in the generation panel.
import type { Json } from "@fishcut/core/kernel";
import {
	type VoiceRecord,
	voiceKey,
} from "@fishcut/core/providers/voice-record";
import { useEffect, useRef, useState } from "react";
import { daemon, type ModelSummary, runJob } from "@/shared/api";
import { dropSound, errorMessage, holdsSound, takeSound } from "@/shared/lib";
import { Button, LoaderIcon, PlayIcon, StopIcon } from "@/shared/ui";
import { Check } from "@/shared/ui/Check.tsx";
import { madeWords, modelLacks } from "../lib/narrator.ts";
import {
	type NarrationVoices,
	recordOptions,
	type VoiceOptions,
} from "../lib/short.ts";
import s from "./NarrationVoice.module.css";

/** The one-time confirmation of a paid call (the generation panel's 유료 생성 1회 확인). It is spent when a call starts. */
export function PaidConfirm({
	checked,
	onChange,
}: {
	checked: boolean;
	onChange(next: boolean): void;
}) {
	return (
		<Check
			className={s.paid}
			data-testid="narration-paid"
			checked={checked}
			onCheck={onChange}
		>
			유료 생성 1회 확인
		</Check>
	);
}

/**
 * 시험 듣기 of one voice: makes the sample (a job) the first time, then plays it; a sample that is already made plays
 * again without a job (and without the paid confirmation). A new voice forgets the old sample. One sound at a time
 * in the whole app (`shared/lib/one-sound.ts`).
 */
export function VoiceSample({
	projectId,
	options,
	params,
	api,
	paidOk,
	onPaidUsed,
	onSound,
	label,
	testId,
}: {
	projectId: string;
	options: VoiceOptions;
	/** The job params for this voice (`sampleParams`); null without a script line to read. */
	params(confirmPaid: boolean): { [key: string]: Json } | null;
	/** An API voice: a paid call. */
	api: boolean;
	paidOk: boolean;
	/** The confirmation is spent: a call started. */
	onPaidUsed(): void;
	/** A sound is about to play (the timeline stops). */
	onSound?(): void;
	/** The voice's name, for the control's label. */
	label: string;
	testId: string;
}) {
	const key = [
		options.model,
		options.voice,
		options.voiceMode,
		options.instruct,
		options.rate,
	].join("\u0000");
	const [state, setState] = useState<"idle" | "making" | "playing">("idle");
	const [error, setError] = useState<string | null>(null);
	// the sample made for a voice (its file name), kept for as long as the person stays on that voice
	const [made, setMade] = useState<{ key: string; name: string } | null>(null);
	const stop = useRef<(() => void) | null>(null);
	const latest = useRef(key);
	latest.current = key;
	const alive = useRef(true);
	useEffect(() => {
		alive.current = true;
		return () => {
			alive.current = false;
			stop.current?.();
		};
	}, []);
	// a new voice: the old one stops and its error goes
	// biome-ignore lint/correctness/useExhaustiveDependencies: follow the voice, not the refs
	useEffect(() => {
		stop.current?.();
		setError(null);
	}, [key]);

	const play = async (name: string) => {
		const audio = new Audio(daemon.speechSampleUrl(projectId, name));
		const end = () => {
			audio.pause();
			dropSound(end);
			if (stop.current === end) stop.current = null;
			if (alive.current) setState("idle");
		};
		takeSound(end);
		stop.current = end;
		audio.onended = end;
		audio.onerror = () => {
			if (alive.current) setError("이 소리를 재생하지 못했습니다");
			end();
		};
		onSound?.();
		try {
			await audio.play();
			if (alive.current && holdsSound(end)) setState("playing");
		} catch (e) {
			if (alive.current) setError(errorMessage(e));
			end();
		}
	};

	const toggle = async () => {
		if (state === "playing") {
			stop.current?.();
			return;
		}
		if (state === "making") return;
		setError(null);
		if (made?.key === key) {
			await play(made.name);
			return;
		}
		const body = params(api && paidOk);
		if (!body) return;
		if (api) onPaidUsed();
		setState("making");
		const asked = key;
		try {
			const job = await runJob(projectId, "speech.sample", body, () => {});
			const name = job.result?.sample;
			if (typeof name !== "string")
				throw new Error("시험 듣기가 소리를 내지 않았습니다");
			if (!alive.current) return;
			setMade({ key: asked, name });
			// the person picked another voice while it was made: keep the sample, do not play it
			if (latest.current !== asked) {
				setState("idle");
				return;
			}
			await play(name);
		} catch (e) {
			if (alive.current) {
				setState("idle");
				setError(errorMessage(e));
			}
		}
	};

	const sample = made?.key === key ? made.name : undefined;
	const refused = api && !paidOk && !sample;
	const none = !params(false);
	return (
		<span className={s.sample}>
			<Button
				variant="ghost"
				data-testid={testId}
				data-state={state}
				data-api={api ? "1" : "0"}
				data-sample={sample ?? ""}
				aria-label={
					state === "playing" ? `${label} 시험 듣기 멈춤` : `${label} 시험 듣기`
				}
				aria-pressed={state === "playing"}
				disabled={state === "making" || none || refused}
				title={
					refused
						? "유료 생성 1회 확인이 필요합니다"
						: "대본 첫 줄을 이 목소리로 읽어 들어 봅니다. 문서는 바뀌지 않습니다"
				}
				icon={state === "playing" ? <StopIcon /> : <PlayIcon />}
				onMouseDown={(e) => e.preventDefault()}
				onClick={() => void toggle()}
			/>
			{state === "making" ? (
				<span role="status" className="dim">
					<LoaderIcon spinning inline size={12} /> 만드는 중
				</span>
			) : null}
			{error ? (
				<span role="alert" className="warn">
					{error}
				</span>
			) : null}
		</span>
	);
}

/** The narration that is there: whose voice it has, and whose a new one would have. */
export function MadeNarration({
	voices: { now },
	nameOf,
	next,
}: {
	voices: NarrationVoices;
	nameOf(voice: VoiceRecord): string;
	/** The name of the voice that would read a new one, when it is known. */
	next: string | undefined;
}) {
	if (!now) return null;
	const name = nameOf(now);
	return (
		<p
			className={`${s.made} ${next && next !== name ? "warn" : "dim"}`}
			data-testid="narration-voice"
			data-model={now.model}
			data-voice={now.voice.name ?? ""}
			data-api={now.runs === "api" ? "1" : "0"}
		>
			{madeWords(name, next)}
			{now.runs === "api" ? <span className="badge">API, 유료</span> : null}
		</p>
	);
}

/**
 * The voices this project's narration had before, each with a 시험 듣기 and "이 목소리로" (the narration again with that
 * voice: model and voice together, then the words are measured again). Nothing shows when there are none.
 */
export function UsedVoices({
	projectId,
	models,
	voices: { now, made },
	nameOf,
	busy,
	paidOk,
	onPaidUsed,
	sampleParams,
	onRun,
	onSound,
}: {
	projectId: string;
	models: readonly ModelSummary[] | null;
	voices: NarrationVoices;
	nameOf(voice: VoiceRecord): string;
	/** A narration is being made. */
	busy: boolean;
	paidOk: boolean;
	onPaidUsed(): void;
	sampleParams(
		o: VoiceOptions,
		confirmPaid: boolean,
	): { [key: string]: Json } | null;
	onRun(o: VoiceOptions, api: boolean): void;
	onSound?(): void;
}) {
	const nowKey = now ? voiceKey(now) : "";
	const before = made.filter((r) => voiceKey(r) !== nowKey);
	if (before.length === 0) return null;
	return (
		<ul
			className={s.list}
			aria-label="이 프로젝트에서 쓴 목소리"
			data-testid="narration-voices"
		>
			{before.map((r, i) => {
				const name = nameOf(r);
				const api = r.runs === "api";
				const model = models?.find((m) => m.id === r.model);
				// a model that lost its key or is gone cannot make the narration now
				const reason = !models
					? "모델 목록을 읽는 중"
					: !model
						? "이 모델은 목록에 없습니다"
						: (modelLacks(model) ?? null);
				const options = recordOptions(r);
				return (
					<li
						key={voiceKey(r)}
						className={s.row}
						data-testid={`narration-voice-${i}`}
						data-model={r.model}
						data-voice={r.voice.name ?? ""}
					>
						<span className={s.name} title={name}>
							{name}
						</span>
						{api ? <span className="badge">API, 유료</span> : null}
						<VoiceSample
							projectId={projectId}
							options={options}
							params={(confirm) => sampleParams(options, confirm)}
							api={api}
							paidOk={paidOk}
							onPaidUsed={onPaidUsed}
							{...(onSound ? { onSound } : {})}
							label={name}
							testId={`narration-voice-sample-${i}`}
						/>
						<Button
							data-testid={`narration-voice-use-${i}`}
							icon={!models ? <LoaderIcon spinning /> : undefined}
							disabled={busy || reason !== null || (api && !paidOk)}
							title={
								reason ??
								(api && !paidOk ? "유료 생성 1회 확인이 필요합니다" : "")
							}
							onClick={() => onRun(options, api)}
						>
							이 목소리로
						</Button>
					</li>
				);
			})}
		</ul>
	);
}
