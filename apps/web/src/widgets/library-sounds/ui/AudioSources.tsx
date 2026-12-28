// The 받는 곳 view of the 오디오 tool (#1224): the sources a person downloads from by hand. A file they download goes in
// through 가져오기 (a file picker, or dropped on the timeline). The search sources (keys, search) are in the settings
// dialog's 무료 소리 section.
import { audioSourcesOf } from "@fishcut/core/library/audio-sources";
import { AudioSourceList } from "./AudioSourceList.tsx";

export function AudioSources({ category }: { category: string }) {
	return (
		<section
			className="library-sounds audio-sources"
			aria-label="받는 곳"
			data-testid={`audio-sources-${category}`}
		>
			<AudioSourceList
				sources={audioSourcesOf("manual")}
				testId={`audio-sources-list-${category}`}
			/>
		</section>
	);
}
