// 기본 소리 (glossary, #2812) in the title step (the card's sound) and the music step: one press lays the sound the frame
// is made with. The daemon picks it (`GET .../default-sounds`), fetches it once when this machine does not have it and
// lays it with one history entry (the job `frame.default_sound`), the same as the CLI and the built-in AI.
import { useEffect, useState } from "react";
import {
	type DefaultSounds,
	daemon,
	type FrameSound,
	runJob,
} from "@/shared/api";
import { whileLive } from "@/shared/lib/while-live.ts";
import { Button } from "@/shared/ui";
import { type Run, useRun } from "./use-run.ts";

export interface FrameDefaults {
	readonly projectId: string;
	readonly sounds: DefaultSounds | null;
	/** One was fetched, or failed to be: ask again what is here. */
	readonly reload: () => void;
}

/** What each default sound of the video's frame is now; null until the daemon has said. */
export function useDefaultSounds(
	projectId: string,
	frameId: string | undefined,
): FrameDefaults {
	const [sounds, setSounds] = useState<DefaultSounds | null>(null);
	const [revision, setRevision] = useState(0);
	useEffect(() => {
		void revision;
		if (frameId === undefined) return;
		return whileLive(daemon.defaultSounds(projectId), setSounds, () =>
			setSounds(null),
		);
	}, [projectId, frameId, revision]);
	return { projectId, sounds, reload: () => setRevision((n) => n + 1) };
}

const NAMES = { bgm: "기본 음악", card_sfx: "기본 효과음" } as const;

const megabytes = (bytes: number) =>
	`${Math.max(0.1, bytes / 1e6).toFixed(1)}MB`;

/** One of the frame's default sounds: what it is, and the job that lays it. */
export function useDefaultSound(
	{ projectId, sounds, reload }: FrameDefaults,
	role: keyof DefaultSounds,
) {
	const { run, start } = useRun();
	const sound = sounds?.[role] ?? null;
	const name = NAMES[role];
	const lay = () => {
		const doing = sound?.available
			? `${name} 넣는 중`
			: `${name} 받는 중(${sound?.name ?? ""})`;
		void start(doing, "", async () => {
			await runJob(projectId, "frame.default_sound", { role }, () => {});
		}).finally(reload);
	};
	return { name, sound, run, lay };
}

/** The button itself. `placed` is what the step has now; with the default already in there is nothing to press. */
export function DefaultSoundButton({
	of: { name, sound, run, lay },
	testId,
	placed,
	disabled,
}: {
	of: ReturnType<typeof useDefaultSound>;
	testId: string;
	placed: "none" | "other" | "default";
	disabled?: boolean;
}) {
	if (!sound || placed === "default") return null;
	return (
		<Button data-testid={testId} disabled={disabled || run.busy} onClick={lay}>
			{placed === "none" ? `${name} 넣기` : `${name}으로 바꾸기`}
		</Button>
	);
}

/** Which sound the button lays, whether it is fetched first, and how its last press went. */
export function DefaultSoundHint({
	of: { name, sound, run },
	testId,
	children,
}: {
	of: ReturnType<typeof useDefaultSound>;
	testId: string;
	/** What else the step says about its sound, in the same line. */
	children?: string;
}) {
	return (
		<>
			{sound || children ? (
				<p className="dim step-hint" data-testid={testId}>
					{sound ? soundLine(name, sound) : ""}
					{children}
				</p>
			) : null}
			<RunLine run={run} testId={testId} />
		</>
	);
}

const soundLine = (name: string, sound: FrameSound): string =>
	`${name}은 ${sound.name}입니다. ${
		sound.available
			? ""
			: `처음 한 번 인터넷에서 받습니다(${megabytes(sound.bytes ?? 0)}). `
	}`;

function RunLine({ run, testId }: { run: Run; testId: string }) {
	if (run.busy)
		return (
			<p className="dim step-hint" role="status" data-testid={`${testId}-run`}>
				{run.message}
			</p>
		);
	return run.error ? (
		<p className="warn step-hint" role="alert" data-testid={`${testId}-error`}>
			{run.error}
		</p>
	) : null;
}
