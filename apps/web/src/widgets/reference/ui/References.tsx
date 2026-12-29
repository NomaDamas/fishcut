// The 레퍼런스 panel of the left rail (#904, glossary 레퍼런스): videos put into the project to be watched beside the
// person's own, never placed on a track and never in the export. The panel puts one in (a file, or a link with the rights
// notice, ReferenceDownload), lists them (ReferenceList: 「나란히」 puts one beside the preview, #2991) and shows the chosen
// one as a card (ReferenceCard). It plays none itself: "같이 재생" plays those beside the preview (같이 보기), and "영상
// 분석에서 열기" (OpenAnalysis) opens the analysis of the chosen one's link in the start window, the one screen that analyses
// (#2543). A video started with a template whose source is not here shows that source (TemplateSourceCard).
// The notes an analysis, an agent or the person left on the chosen reference are listed in time order with their 노트 종류:
// pressing a note's time moves that reference alone to it in 같이 보기, the trash deletes the note. They are the same
// document data the CLI reads with `notes --reference <id>`, and the CLI and the AI 작업실 write them.
import {
	type Asset,
	isSpanNote,
	type Note,
	referenceAssets,
	referenceNotes,
	type VideoDocument,
} from "@fishcut/core/document";
import { useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { addReference, type DocumentEditor, deleteNote } from "@/features/edit";
import type { Playback, ReferenceView } from "@/features/playback";
import { daemon } from "@/shared/api";
import { errorMessage, formatTime, useStoreValue } from "@/shared/lib";
import { Button, MediaIcon, PauseIcon, PlayIcon, TrashIcon } from "@/shared/ui";
import { FileInput } from "@/shared/ui/FileInput.tsx";
import { missingSource } from "../lib/analysis-link.ts";
import { lengthOf, noteKind, noteTime } from "../lib/analysis-view.ts";
import { OpenAnalysis, type OpenAnalysisOf } from "./OpenAnalysis.tsx";
import { ReferenceCard } from "./ReferenceCard.tsx";
import { ReferenceDownload } from "./ReferenceDownload";
import { ReferenceList } from "./ReferenceList.tsx";
import { ReferenceSource } from "./ReferenceSource";
import { TemplateSourceCard } from "./TemplateSourceCard.tsx";

export interface ReferencesProps {
	projectId: string;
	doc: VideoDocument;
	editor: DocumentEditor;
	/** The timeline's playhead: 같이 재생 starts it. */
	playback: Playback;
	/** 같이 보기 (#2543, #2991): the references beside the preview, and which reference is the chosen one. */
	together: ReferenceView;
	/** 「영상 분석에서 열기」 (#2543): opens the analysis of a link in the start window. Absent where none can be started. */
	onAnalyse?: OpenAnalysisOf | undefined;
}

export function References({
	projectId,
	doc,
	editor,
	playback,
	together,
	onAnalyse,
}: ReferencesProps) {
	const refs = useMemo(() => referenceAssets(doc), [doc]);
	const source = useMemo(() => missingSource(doc), [doc]);
	const picked = useStoreValue(together.store, (state) => state.chosen_id);
	/** The one put in last from this panel: it is not always chosen, so its row is brought into sight. */
	const [addedId, setAddedId] = useState<string>();
	const added = (id: string) => {
		together.choose(id);
		setAddedId(id);
	};
	const current = refs.find((m) => m.id === picked) ?? refs[0];
	const notes = useMemo(
		() => (current ? referenceNotes(doc, current.id) : []),
		[doc, current],
	);
	const [adding, setAdding] = useState<string | null>(null);
	const fileRef = useRef<HTMLInputElement>(null);

	const add = async (files: FileList | null) => {
		const file = files?.[0];
		if (!file) return;
		setAdding(null);
		try {
			const media = await daemon.importMedia(projectId, file, "reference");
			const { commands, referenceId } = addReference(media);
			const r = await editor.apply(commands, "레퍼런스 넣기");
			if (r) added(referenceId);
		} catch (e) {
			setAdding(errorMessage(e));
		}
	};

	/** The chosen reference alone at this time, beside the preview; nothing starts to play. It stands there already, unless
	 *  none does (ReferenceViewState `chosen_id`), so there is always room for it. */
	const showAt = (reference: Asset, at_us: number) => {
		together.open(reference.id, lengthOf(reference) ?? 0);
		together.move(reference.id, at_us);
	};

	return (
		<section
			className="reference-panel"
			aria-label="레퍼런스"
			data-testid="references"
		>
			<header className="studio-layers-head">
				<b>레퍼런스</b>
				<small>분석할 영상 / 내보내기에 들어가지 않음</small>
			</header>
			<div className="reference-add">
				<FileInput
					ref={fileRef}
					accept="video/*"
					data-testid="reference-file"
					onFiles={add}
				/>
				<button
					type="button"
					data-testid="reference-add"
					onClick={() => fileRef.current?.click()}
				>
					<MediaIcon />
					레퍼런스 넣기
				</button>
				{adding ? (
					<small className="reference-error" role="alert">
						{adding}
					</small>
				) : null}
			</div>
			<ReferenceDownload projectId={projectId} onAdded={added} />
			{source ? (
				<TemplateSourceCard
					projectId={projectId}
					source={source}
					onAdded={added}
					onAnalyse={onAnalyse}
				/>
			) : null}
			{refs.length === 0 ? (
				<p className="review-empty dim">레퍼런스가 없습니다</p>
			) : (
				<>
					<ReferenceList
						references={refs}
						chosenId={current?.id}
						addedId={addedId}
						together={together}
					/>
					{current ? (
						<>
							<PlayTogether
								reference={current}
								playback={playback}
								together={together}
							/>
							<ReferenceCard
								key={`card-${current.id}`}
								projectId={projectId}
								asset={current}
							/>
							<OpenAnalysis
								key={`analyse-${current.id}`}
								link={current.props.source_url}
								onOpen={onAnalyse}
							/>
							<ReferenceSource asset={current} />
							<header className="studio-layers-head">
								<b>노트</b>
								<small data-testid="reference-note-count">
									{notes.length}개 / 레퍼런스 시각
								</small>
							</header>
							<ul
								className="review-notes"
								data-testid="reference-notes"
								aria-label="레퍼런스 노트"
							>
								{notes.map((n: Note) => (
									<li
										key={n.id}
										className={`review-note is-${n.status}${isSpanNote(n) ? " is-span" : ""}`}
										data-testid={`reference-note-${n.id}`}
										data-at-us={n.at_us}
										data-end-us={n.end_us}
										data-author={n.author}
									>
										<button
											type="button"
											className="review-note-time mono"
											aria-label={`레퍼런스 ${formatTime(n.at_us)}로 이동`}
											data-testid={`reference-note-seek-${n.id}`}
											onClick={() => showAt(current, n.at_us)}
										>
											{noteTime(n)}
										</button>
										<span className="review-note-body">
											<span className="review-note-text">{n.text}</span>
											<small className="dim">
												{isSpanNote(n) ? "구간 노트 / " : ""}
												{noteKind(n)}
											</small>
										</span>
										<button
											type="button"
											className="studio-layer-flag"
											aria-label="노트 지우기"
											title="노트 지우기"
											onClick={() =>
												void editor.apply(deleteNote(n.id), "노트 지우기")
											}
										>
											<TrashIcon />
										</button>
									</li>
								))}
							</ul>
						</>
					) : null}
				</>
			)}
		</section>
	);
}

/** 「같이 재생」: what stands beside the preview and the timeline play as one, the chosen reference put there first when
 *  nothing is; pressed again all stop. */
function PlayTogether({
	reference,
	playback,
	together,
}: {
	reference: Asset;
	playback: Playback;
	together: ReferenceView;
}) {
	const open = useStoreValue(
		together.store,
		(state) => state.placed.length > 0,
	);
	const running = useStoreValue(
		playback.store,
		(state) => state.playing || state.preparing,
	);
	return (
		<Button
			className="reference-play-together"
			variant="primary"
			data-testid="reference-play-together"
			onClick={() => {
				if (open) return playback.toggle();
				playback.pause();
				// its player is on screen before the play is asked for, so the play waits until it can start with the video
				flushSync(() => {
					together.open(reference.id, lengthOf(reference) ?? 0);
				});
				playback.play();
			}}
		>
			{open && running ? <PauseIcon /> : <PlayIcon />}
			{open && running ? "멈춤" : "같이 재생"}
		</Button>
	);
}
