// The 배경 음악 step: the frame's default music (기본 소리, DefaultSound.tsx) or a picked file under the whole short, and
// one press that fits it again when the short got longer or shorter. Both lay it with `frame.set_bgm`.
import type { BgmFit } from "@fishcut/core/commands";
import type { VideoDocument } from "@fishcut/core/document";
import type { Frame } from "@fishcut/core/templates";
import { useRef } from "react";
import type { DocumentEditor } from "@/features/edit";
import { Button } from "@/shared/ui";
import { FileInput } from "@/shared/ui/FileInput.tsx";
import {
	assetOf,
	bgmCommands,
	bgmFitCommands,
	playsSound,
	segmentsOfRole,
} from "../lib/short.ts";
import {
	DefaultSoundButton,
	DefaultSoundHint,
	type FrameDefaults,
	useDefaultSound,
} from "./DefaultSound.tsx";

const seconds = (us: number) => `${(us / 1e6).toFixed(1)}초`;

export function MusicStep({
	doc,
	frame,
	editor,
	defaults,
	fit,
	belowVoiceDb,
}: {
	doc: VideoDocument;
	frame: Frame;
	editor: DocumentEditor;
	defaults: FrameDefaults;
	/** Does the music end with the short? Undefined without music. */
	fit: BgmFit | undefined;
	/** How far under the voice this frame's music is, dB. */
	belowVoiceDb: number;
}) {
	const own = useDefaultSound(defaults, "bgm");
	const input = useRef<HTMLInputElement>(null);
	const asset = assetOf(doc, segmentsOfRole(doc, frame, "bgm")[0]);
	const placed = !asset
		? "none"
		: own.sound && playsSound(asset, own.sound.id)
			? "default"
			: "other";

	const pick = async (file: File | null | undefined) => {
		const media = file && (await editor.importMedia(file));
		if (!media) return;
		if (media.kind !== "audio")
			editor.fail(`${file.name}은 오디오 파일이 아닙니다`);
		else await editor.apply(bgmCommands(frame, media), "배경 음악");
	};

	return (
		<>
			<p className="dim step-hint">
				처음부터 끝까지 나레이션 아래({belowVoiceDb}dB 낮게)에 깝니다. 음악이
				짧으면 끝까지 되풀이합니다.
			</p>
			{fit && fit.state !== "fits" ? (
				<div
					className="step-notice"
					role="status"
					data-testid="bgm-fit-notice"
					data-state={fit.state}
				>
					<p className="step-notice-text">
						음악이 영상 끝({seconds(fit.end_us)})보다{" "}
						{seconds(Math.abs(fit.bgm_end_us - fit.end_us))}{" "}
						{fit.state === "short" ? "먼저 끝납니다" : "더 깁니다"}.
					</p>
					{fit.fittable ? (
						<Button
							className="step-primary"
							data-testid="bgm-fit"
							onClick={() =>
								void editor.apply(bgmFitCommands(frame), "음악 길이 맞추기")
							}
						>
							음악 길이 맞추기
						</Button>
					) : null}
				</div>
			) : null}
			<div className="step-row">
				<DefaultSoundButton of={own} testId="bgm-default" placed={placed} />
				<Button
					data-testid="bgm-import"
					disabled={own.run.busy}
					onClick={() => input.current?.click()}
				>
					{asset ? "음악 바꾸기" : "음악 파일 고르기"}
				</Button>
			</div>
			<FileInput
				ref={input}
				accept="audio/*"
				data-testid="bgm-input"
				onFiles={(files) => pick(files?.[0])}
			/>
			<DefaultSoundHint of={own} testId="bgm-hint" />
		</>
	);
}
