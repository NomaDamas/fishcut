// The 만들기 steps of a frame (docs/glossary.md "만들기 단계", #947 row 53): which steps a short of this frame takes and
// in which order, read from the frame data alone, so the web 만들기 panel, the daemon's template catalog and the CLI
// (`templates steps <frame>`) show the same list. Pure; it names what each step sends and changes nothing.
//   - title: only a frame with title lines (regions.title); "제목과 제목 카드" when it also has a card.
//   - the screen: a frame with a composition renders it (composition); a composition built by a tool from the
//     project's inputs and the measured words (list-card, `composition.tool`) is built and rendered after the
//     narration; a frame with a Manim folder draws it after the narration because the diagram's clock is read from
//     the measured words (manim); any other screen track takes pictures and clips per script line (screen).
//   - narration, subtitles, bgm: only when the frame has that track.
import type { Frame, TrackRole } from "./catalog.ts";

export type FrameStepId =
	| "script"
	| "title"
	| "screen"
	| "composition"
	| "manim"
	| "narration"
	| "subtitles"
	| "bgm";

export interface FrameStep {
	readonly id: FrameStepId;
	/** The step's title in the panel. */
	readonly label: string;
	/** The commands or daemon jobs the step sends (the same ones the CLI sends). */
	readonly sends: readonly string[];
}

const has = (frame: Frame, role: TrackRole) =>
	frame.tracks.some((t) => t.role === role);

export function frameSteps(frame: Frame): FrameStep[] {
	const steps: FrameStep[] = [
		{ id: "script", label: "대본", sends: ["script.set", "script.estimate"] },
	];
	if (frame.regions.title)
		steps.push({
			id: "title",
			label: frame.card ? "제목과 제목 카드" : "제목",
			sends: [
				"frame.set_title",
				...(frame.card && has(frame, "sfx")
					? ["frame.default_sound", "frame.set_card_sfx"]
					: []),
			],
		});
	const screen = has(frame, "screen");
	const built = !!frame.composition?.tool;
	const composition: FrameStep = {
		id: "composition",
		label: "컴포지션",
		sends: [
			...(built ? ["composition.build"] : []),
			"composition.render",
			"composition.rerender",
		],
	};
	if (screen && frame.composition && !built) steps.push(composition);
	else if (screen && !frame.manim && !frame.composition)
		steps.push({
			id: "screen",
			label: "화면 자료",
			sends: ["segment.add", "segment.set_anchors"],
		});
	if (has(frame, "narration"))
		steps.push({
			id: "narration",
			label: "나레이션",
			sends: ["speech.synthesize", "speech.align"],
		});
	if (screen && built) steps.push(composition);
	if (screen && frame.manim)
		steps.push({ id: "manim", label: "Manim 도식", sends: ["manim.render"] });
	if (has(frame, "subtitle"))
		steps.push({ id: "subtitles", label: "자막", sends: ["subtitles.build"] });
	if (has(frame, "bgm"))
		steps.push({
			id: "bgm",
			label: "배경 음악",
			sends: ["frame.default_sound", "frame.set_bgm"],
		});
	return steps;
}
