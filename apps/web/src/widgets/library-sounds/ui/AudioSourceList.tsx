// The 받는 곳 list (#1224, glossary 받는 곳): where a person gets free sounds. One row per source: its name as a link
// that opens in the system browser (a desktop window hands `target="_blank"` to the default browser), and the one-line
// condition. Nothing else (the #1156 exception of docs/decisions.md names exactly these three things). The data is
// packages/core/library/sources.json; the sound panel and the settings dialog's 무료 소리 section both draw it here.
import type { AudioSource } from "@fishcut/core/library/audio-sources";

export function AudioSourceList({
	sources,
	testId,
}: {
	sources: readonly AudioSource[];
	testId: string;
}) {
	return (
		<ul className="source-list" data-testid={testId}>
			{sources.map((s) => (
				<li
					key={s.id}
					className="source-row"
					data-testid={`audio-source-${s.id}`}
				>
					<a
						className="source-link"
						href={s.url}
						target="_blank"
						rel="noreferrer"
						data-testid={`audio-source-${s.id}-link`}
					>
						{s.name}
					</a>
					<small data-testid={`audio-source-${s.id}-condition`}>
						{s.condition}
					</small>
				</li>
			))}
		</ul>
	);
}
