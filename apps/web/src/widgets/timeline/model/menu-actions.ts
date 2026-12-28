// What a picked timeline menu item does (glossary 타임라인 메뉴, #1168). Every item that changes the document is one
// command or one job that ends in one command batch, so it is one history entry and the CLI can send the same. The
// editor's keys (Cmd+C, Cmd+X, Cmd+V, Shift+Cmd+C, Shift+Cmd+V, V, Shift+X, Ctrl+Shift+S) call the same function.

import type { Segment, VideoDocument } from "@fishcut/core/document";
import { findAsset, findSegment } from "@fishcut/core/document";
import { SPEED_EFFECT_IDS } from "@fishcut/core/kinds";
import {
	type Clipboard,
	closeGapsCommand,
	type DocumentEditor,
	deleteSegment,
	extractAudioCommand,
	mirrorCommand,
	newSegmentId,
	pasteAttributesCommand,
	pasteCommand,
	rotateCommand,
	SPEED_EFFECT_LABELS,
	setDisabledCommand,
	speedEffectCommand,
} from "@/features/edit";
import type { Selection } from "@/features/select-segment";
import type { CommandJson } from "@/shared/api";
import { errorMessage } from "@/shared/lib";
import { showAsset } from "@/shared/lib/desktop";
import { type MenuTarget, nearestSegment } from "../lib/menu.ts";
import { timelineRange } from "./range.ts";
import { toggleValueGraph } from "./value-graph.ts";

export interface MenuDeps {
	readonly projectId: string;
	readonly editor: DocumentEditor;
	readonly selection: Selection;
	readonly clipboard: Clipboard;
	readonly doc: () => VideoDocument | undefined;
	readonly playheadUs: () => number;
	/** Dialogs and pickers the page owns: 고른 조각 내보내기, 조각 다듬기, 화면 자르기, 조각 교체. */
	readonly openExport: (segmentId: string) => void;
	readonly openTrim: (segmentId: string) => void;
	readonly openCrop: (segmentId: string) => void;
	readonly replace: (segmentId: string) => void;
}

/**
 * The one batch a segment menu item sends when it is a plain edit (no job, dialog, picker or clipboard read), with its
 * history label; undefined for any other item. `runMenuAction` sends exactly this, and the menu asks a CapCut draft
 * project's daemon about exactly this before the item is picked (#1534).
 */
export function segmentItemEdit(
	id: string,
	segment: Segment,
	attributes: Clipboard["state"]["attributes"],
): { commands: CommandJson | CommandJson[]; label: string } | undefined {
	if (id.startsWith("speed-effect-")) {
		const effect = id.slice("speed-effect-".length);
		if (effect === "none")
			return {
				commands: speedEffectCommand(segment.id, null),
				label: "속도 효과 없애기",
			};
		const known = SPEED_EFFECT_IDS.find((x) => x === effect);
		return known
			? {
					commands: speedEffectCommand(segment.id, known),
					label: `속도 효과: ${SPEED_EFFECT_LABELS[known]}`,
				}
			: undefined;
	}
	switch (id) {
		case "paste-attributes":
			return attributes
				? {
						commands: pasteAttributesCommand(attributes, segment.id),
						label: "특성 붙여넣기",
					}
				: undefined;
		case "delete":
			return { commands: deleteSegment(segment.id), label: "조각 지우기" };
		case "mirror":
			return { commands: mirrorCommand(segment), label: "좌우 반전" };
		case "rotate":
			return { commands: rotateCommand(segment), label: "회전" };
		case "extract-audio":
			return {
				commands: extractAudioCommand(segment.id),
				label: "오디오 추출",
			};
		case "disable":
			return {
				commands: setDisabledCommand(segment.id, segment.disabled !== true),
				label: segment.disabled ? "조각 켜기" : "조각 끄기",
			};
	}
	return undefined;
}

/** Run a menu item (or its key) on a target. Unknown and switched-off ids do nothing. */
export async function runMenuAction(
	id: string,
	target: MenuTarget,
	deps: MenuDeps,
): Promise<void> {
	const doc = deps.doc();
	if (!doc) return;
	const { editor, clipboard, selection } = deps;
	if (target.kind === "empty") {
		const trackId = target.trackId;
		const track = trackId
			? doc.tracks.find((t) => t.id === trackId)
			: undefined;
		switch (id) {
			case "close-gap":
				if (trackId)
					await editor.apply(
						closeGapsCommand(trackId, target.at_us),
						"틈 닫기",
					);
				return;
			case "close-gaps":
				if (trackId)
					await editor.apply(closeGapsCommand(trackId), "모든 틈 닫기");
				return;
			case "select": {
				const s = track ? nearestSegment(track, target.at_us) : undefined;
				if (s) selection.select(s.id);
				return;
			}
			case "paste":
				return paste(deps, doc, target.at_us, trackId);
			case "range-segment": {
				// 조각으로 범위 정하기 from the empty area: the selected segment
				const chosen = selection.current
					? findSegment(doc, selection.current)?.segment
					: undefined;
				if (chosen)
					timelineRange.set({
						in_us: chosen.at_us,
						out_us: chosen.at_us + chosen.duration_us,
					});
				return;
			}
			case "range-clear":
				timelineRange.set(null);
				return;
		}
		return;
	}
	const found = findSegment(doc, target.segmentId);
	if (!found) return;
	const { segment } = found;
	const edit = segmentItemEdit(id, segment, clipboard.state.attributes);
	if (edit) {
		await editor.apply(edit.commands, edit.label);
		return;
	}
	switch (id) {
		case "copy":
			clipboard.copySegment(doc, segment.id);
			return;
		case "cut":
			if (clipboard.copySegment(doc, segment.id))
				await editor.apply(deleteSegment(segment.id), "잘라내기");
			return;
		case "copy-attributes":
			clipboard.copyAttributes(doc, segment.id);
			return;
		case "freeze":
			await editor.job("media.freeze_frame", {
				segment_id: segment.id,
				at_us: freezeAt(segment, deps.playheadUs()),
			});
			return;
		case "reverse":
			await editor.job("media.reverse", { segment_id: segment.id });
			return;
		case "crop":
			deps.openCrop(segment.id);
			return;
		case "split-cuts":
			await editor.job("media.split_cuts", { segment_id: segment.id });
			return;
		case "export-segment":
			deps.openExport(segment.id);
			return;
		case "trim":
			deps.openTrim(segment.id);
			return;
		case "replace":
			deps.replace(segment.id);
			return;
		case "reveal": {
			const asset = findAsset(doc, segment.asset_id);
			if (!asset?.source) return;
			try {
				if (!(await showAsset(deps.projectId, asset.id)))
					editor.fail("파일 위치를 열지 못했습니다");
			} catch (error) {
				editor.fail(`파일 위치를 열지 못했습니다: ${errorMessage(error)}`);
			}
			return;
		}
		case "value-graph":
			selection.select(segment.id);
			toggleValueGraph(segment.id);
			return;
		case "range-segment":
			timelineRange.set({
				in_us: segment.at_us,
				out_us: segment.at_us + segment.duration_us,
			});
			return;
		case "range-clear":
			timelineRange.set(null);
			return;
	}
}

/** 정지 화면 takes the frame at the playhead when it is inside the segment, else the segment's first frame. */
function freezeAt(
	segment: { at_us: number; duration_us: number },
	playhead: number,
): number {
	return playhead >= segment.at_us &&
		playhead < segment.at_us + segment.duration_us
		? playhead
		: segment.at_us;
}

/** 붙여넣기 at `at` on `trackId` (the empty area's row), else on the copy's own track (CapCut식: the playhead). */
async function paste(
	deps: MenuDeps,
	doc: VideoDocument,
	at: number,
	trackId?: string,
): Promise<void> {
	const copy = deps.clipboard.state.segment;
	if (!copy) return;
	const row = trackId ? doc.tracks.find((t) => t.id === trackId) : undefined;
	// a row of the other type cannot take the copy: it goes where segment.insert puts that kind
	const to =
		row && row.type === copy.track_type
			? row.id
			: doc.tracks.some((t) => t.id === copy.track_id)
				? copy.track_id
				: copy.track_type === "audio"
					? "audio"
					: "overlay";
	const id = newSegmentId();
	const r = await deps.editor.apply(pasteCommand(copy, at, to, id), "붙여넣기");
	if (r) deps.selection.select(id);
}

/** 붙여넣기 by Cmd+V: at the playhead on the copy's track. */
export const pasteAtPlayhead = (deps: MenuDeps) => {
	const doc = deps.doc();
	return doc ? paste(deps, doc, deps.playheadUs()) : Promise.resolve();
};
