import type { Segment, VideoDocument } from "@fishcut/core/document";
import { type MutableRefObject, type RefObject, useMemo } from "react";
import {
	addAssets,
	addImageWatermark,
	addShape,
	addText,
	addTextWatermark,
	type Clipboard,
	type DeleteSide,
	type DocumentEditor,
	deleteSegment,
	deleteSideCommand,
	insertAssets,
	insertFiles,
	splitAt,
	toggleMagnet,
} from "@/features/edit";
import type { Playback } from "@/features/playback";
import type { Selection } from "@/features/select-segment";
import type { CommandJson, ImportAnswer } from "@/shared/api";
import type { MenuDeps, SplitTarget } from "@/widgets/timeline";

type SegmentDialog = { kind: "trim" | "crop"; id: string } | null;
type ExportDialog = {
	cover: string | null;
	at: number;
	segment?: string;
} | null;

export interface EditorActionDependencies {
	projectId: string;
	editor: DocumentEditor;
	playback: Playback;
	selection: Selection;
	clipboard: Clipboard;
	docRef: RefObject<VideoDocument | null>;
	dragRef: RefObject<boolean>;
	restoreRef: MutableRefObject<VideoDocument | null>;
	replaceInput: RefObject<HTMLInputElement | null>;
	replaceTarget: MutableRefObject<string | null>;
	setSegmentDialog(value: SegmentDialog): void;
	setExportDialog(value: ExportDialog): void;
}

export function previewPicture(): string | null {
	try {
		const canvas = document.querySelector<HTMLCanvasElement>(
			'[data-testid="preview-canvas"]',
		);
		return canvas?.toDataURL("image/jpeg", 0.85) ?? null;
	} catch {
		return null;
	}
}

export function useEditorActions({
	projectId,
	editor,
	playback,
	selection,
	clipboard,
	docRef,
	dragRef,
	restoreRef,
	replaceInput,
	replaceTarget,
	setSegmentDialog,
	setExportDialog,
}: EditorActionDependencies) {
	// biome-ignore lint/correctness/useExhaustiveDependencies: mutable refs are read when an action runs, not when the action object is created.
	const actions = useMemo(
		() => ({
			undo: () => {
				if (dragRef.current) return;
				restoreRef.current = docRef.current ?? null;
				void editor.undo().then((r) => {
					if (!r) restoreRef.current = null;
				});
			},
			redo: () => {
				if (!dragRef.current) void editor.redo();
			},
			split: (target?: SplitTarget) => {
				const doc = docRef.current;
				if (!doc) return;
				const chosen = target?.segmentId ?? selection.current;
				const commands = splitAt(
					doc,
					target?.atUs ?? playback.state.time_us,
					chosen,
				);
				const right =
					chosen && commands.length === 1
						? commands[0]?.params.new_id
						: undefined;
				void editor
					.apply(commands, "조각 나누기")
					.then(
						(r) => r && typeof right === "string" && selection.select(right),
					);
			},
			splitAll: () => {
				const doc = docRef.current;
				if (!doc || dragRef.current) return;
				void editor.apply(
					splitAt(doc, playback.state.time_us, null),
					"모든 트랙 분할",
				);
			},
			magnet: () => {
				const doc = docRef.current;
				const toggle = doc && !dragRef.current ? toggleMagnet(doc) : null;
				if (toggle) void editor.apply(toggle.command, toggle.label);
			},
			remove: () => {
				const id = selection.current;
				if (id) void editor.apply(deleteSegment(id), "조각 지우기");
			},
			removeSide: (side: DeleteSide) => {
				const doc = docRef.current;
				if (!doc) return;
				const command = deleteSideCommand(
					doc,
					selection.current,
					side,
					playback.state.time_us,
				);
				if (command)
					void editor.apply(
						command,
						side === "left" ? "왼쪽 지우기" : "오른쪽 지우기",
					);
			},
			text: (
				subtitle: boolean,
				at?: number,
				made?: { commands: CommandJson[]; segmentId: string },
			) => {
				const doc = docRef.current;
				if (!doc) return;
				const { commands, segmentId } =
					made ?? addText(doc, at ?? playback.state.time_us, { subtitle });
				void editor
					.apply(commands, subtitle ? "자막 넣기" : "글자 넣기")
					.then((r) => r && selection.select(segmentId));
			},
			shape: (at?: number) => {
				const doc = docRef.current;
				if (!doc) return;
				const { commands, segmentId } = addShape(
					doc,
					at ?? playback.state.time_us,
				);
				void editor
					.apply(commands, "도형 넣기")
					.then((r) => r && selection.select(segmentId));
			},
			shapeTextWatermark: (
				shape: Segment,
				made?: ReturnType<typeof addTextWatermark>,
			) => {
				const doc = docRef.current;
				if (!doc) return;
				const result = made ?? addTextWatermark(doc, shape);
				if (!result) return;
				void editor
					.apply(result.commands, "글자 워터마크 넣기")
					.then((r) => r && selection.select(result.segmentId));
			},
			shapeImageWatermark: async (shape: Segment, file: File) => {
				const doc = docRef.current;
				if (!doc) return;
				const media = await editor.importMedia(file);
				if (!media) return;
				const result = addImageWatermark(doc, media, shape);
				if (!result) return;
				void editor
					.apply(result.commands, "이미지 워터마크 넣기")
					.then((r) => r && selection.select(result.segmentId));
			},
			insertBin: async (
				ids: string[],
				at: number,
				where: { trackId?: string; newOverlay?: boolean },
			) => {
				const doc = docRef.current;
				if (!doc) return;
				const { commands, showId } = insertAssets(doc, ids, at, where);
				if (commands.length === 0) return;
				const r = await editor.apply(
					commands,
					ids.length === 1
						? "보관함에서 넣기"
						: `보관함에서 ${ids.length}개 넣기`,
				);
				if (r && showId) selection.select(showId);
			},
			importToBin: async (files: FileList | readonly File[] | null) => {
				const imported: ImportAnswer[] = [];
				for (const file of Array.from(files ?? [])) {
					const media = await editor.importMedia(file);
					if (media) imported.push(media);
				}
				if (imported.length === 0) return;
				await editor.apply(
					addAssets(imported).commands,
					`파일 ${imported.length}개 가져오기`,
				);
			},
			importFiles: async (
				files: FileList | readonly File[] | null,
				at?: number,
				where: { newOverlay?: boolean; bind?: boolean } = {},
			) => {
				const imported: ImportAnswer[] = [];
				for (const file of Array.from(files ?? [])) {
					const media = await editor.importMedia(file);
					if (media) imported.push(media);
				}
				const doc = docRef.current;
				if (!doc || imported.length === 0) return;
				const { commands, segmentIds } = insertFiles(
					doc,
					imported,
					at ?? playback.state.time_us,
					at !== undefined,
					where,
				);
				const r = await editor.apply(
					commands,
					imported.length === 1
						? `Insert ${imported[0]?.kind}`
						: `Insert ${imported.length} files`,
				);
				const last = segmentIds.at(-1);
				if (r && last) selection.select(last);
			},
		}),
		[editor, playback, selection],
	);

	// biome-ignore lint/correctness/useExhaustiveDependencies: menu callbacks intentionally read mutable refs and stable React setters at invocation time.
	const menuDeps = useMemo(
		(): MenuDeps => ({
			projectId,
			editor,
			selection,
			clipboard,
			doc: () => docRef.current ?? undefined,
			playheadUs: () => playback.state.time_us,
			openExport: (id) => {
				playback.pause();
				setExportDialog({
					cover: previewPicture(),
					at: playback.state.time_us,
					segment: id,
				});
			},
			openTrim: (id) => setSegmentDialog({ kind: "trim", id }),
			openCrop: (id) => setSegmentDialog({ kind: "crop", id }),
			replace: (id) => {
				replaceTarget.current = id;
				replaceInput.current?.click();
			},
		}),
		[projectId, editor, selection, clipboard, playback],
	);

	return { actions, menuDeps };
}
