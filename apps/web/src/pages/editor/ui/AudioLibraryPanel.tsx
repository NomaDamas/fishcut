import { type ComponentProps, type ReactNode, useState } from "react";
import { Tabs } from "@/shared/ui";
import { GenerationPanel } from "@/widgets/generation";
import {
	AudioSources,
	LibrarySounds,
	OnlineSounds,
} from "@/widgets/library-sounds";

type Props = Omit<ComponentProps<typeof GenerationPanel>, "kind"> & {
	category: "music" | "sfx";
	active: boolean;
	onInsert(file: File): Promise<void>;
};
type View = "library" | "generate" | "online" | "sources";
const VIEWS: readonly View[] = ["library", "generate", "online", "sources"];

/** Library browsing, generation, 온라인 (소리 검색) and 받는 곳; the generation view stays mounted while a job runs. */
export function AudioLibraryPanel({
	category,
	active,
	onInsert,
	...generation
}: Props) {
	const [view, setView] = useState<View>("library");
	const labels = {
		library: "라이브러리",
		generate: category === "music" ? "AI 음악" : "AI 효과음",
		online: "온라인",
		sources: "받는 곳",
	};
	const tab = (id: string) => `audio-${category}-${id}`;
	const panel = (id: View, content: ReactNode) => (
		<div
			className="tool-category-view"
			id={`${tab(id)}-panel`}
			role="tabpanel"
			aria-labelledby={tab(id)}
			hidden={view !== id}
		>
			{content}
		</div>
	);
	return (
		<div className="audio-library-panel">
			<Tabs<View>
				look="pill"
				ariaLabel={
					category === "music" ? "음악 가져오는 방법" : "효과음 가져오는 방법"
				}
				value={view}
				onValueChange={setView}
				items={VIEWS.map((id) => ({
					id,
					label: labels[id],
					testId: tab(id),
					tabId: tab(id),
					controls: `${tab(id)}-panel`,
				}))}
			/>
			{panel(
				"library",
				active ? (
					<LibrarySounds
						category={category}
						projectId={generation.projectId}
						onInsert={onInsert}
					/>
				) : null,
			)}
			{panel("generate", <GenerationPanel {...generation} kind={category} />)}
			{panel(
				"online",
				active && view === "online" ? (
					<OnlineSounds {...generation} category={category} />
				) : null,
			)}
			{panel("sources", <AudioSources category={category} />)}
		</div>
	);
}
