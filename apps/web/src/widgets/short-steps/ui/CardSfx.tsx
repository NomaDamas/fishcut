// The title card's sound, inside the title step once the title is placed: the frame's default one (기본 소리,
// DefaultSound.tsx) or a picked file, on the title line's first word + the frame's offset (`frame.set_card_sfx`, #830).
import type { VideoDocument } from "@fishcut/core/document";
import type { Frame } from "@fishcut/core/templates";
import { useRef } from "react";
import type { DocumentEditor } from "@/features/edit";
import { useWork } from "@/shared/lib/use-work.ts";
import { Button } from "@/shared/ui";
import { FileInput } from "@/shared/ui/FileInput.tsx";
import {
	assetOf,
	cardSfxCommands,
	cardSfxSegment,
	playsSound,
} from "../lib/short.ts";
import {
	DefaultSoundButton,
	DefaultSoundHint,
	type FrameDefaults,
	useDefaultSound,
} from "./DefaultSound.tsx";

export function CardSfx({
	doc,
	frame,
	editor,
	defaults,
}: {
	doc: VideoDocument;
	frame: Frame;
	editor: DocumentEditor;
	defaults: FrameDefaults;
}) {
	const offsetUs = frame.audio.card_sfx?.offset_us ?? 0;
	const own = useDefaultSound(defaults, "card_sfx");
	const { busy, error, setError, run } = useWork();
	const input = useRef<HTMLInputElement>(null);

	if (!frame.tracks.some((t) => t.role === "sfx")) return null;
	const asset = assetOf(doc, cardSfxSegment(doc, frame));
	const state = !asset
		? "none"
		: own.sound && playsSound(asset, own.sound.id)
			? "default"
			: "other";
	const waits = busy || own.run.busy;

	const pick = async (file: File | null | undefined) => {
		if (!file) return;
		await run(async () => {
			const media = await editor.importMedia(file);
			if (!media) return;
			if (media.kind !== "audio")
				setError(`${file.name}은 오디오 파일이 아닙니다`);
			else await editor.apply(cardSfxCommands(frame, media), "카드 효과음");
		});
	};

	return (
		<div
			className="step-sub"
			data-testid="card-sfx"
			data-state={state}
			data-library={
				own.sound ? (own.sound.available ? "available" : "missing") : ""
			}
		>
			<div className="step-sub-head">
				<span>카드 효과음</span>
				<span className="dim" data-testid="card-sfx-status">
					{asset
						? `${asset.name ?? "효과음"}, 제목 첫 단어 + ${(offsetUs / 1e6).toFixed(1)}초`
						: "없음"}
				</span>
			</div>
			<div className="step-row">
				<DefaultSoundButton
					of={own}
					testId="card-sfx-library"
					placed={state}
					disabled={waits}
				/>
				<Button
					data-testid="card-sfx-import"
					disabled={waits}
					onClick={() => input.current?.click()}
				>
					파일 고르기
				</Button>
			</div>
			<FileInput
				ref={input}
				accept="audio/*"
				data-testid="card-sfx-input"
				onFiles={(files) => pick(files?.[0])}
			/>
			<DefaultSoundHint of={own} testId="card-sfx-hint">
				카드가 튀어나올 때 울립니다.
			</DefaultSoundHint>
			{error ? <p className="warn step-hint">{error}</p> : null}
		</div>
	);
}
