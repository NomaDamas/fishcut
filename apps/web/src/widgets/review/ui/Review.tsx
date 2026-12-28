// The 검토 panel of the left rail (#766, #680): the review list (glossary 검토 목록) and the project's notes
// (노트). The list reads core reviewRows: one row per script line with its time and the segments bound to its
// words. It is a listbox: focus it and Up/Down (Home/End) move the active row, which seeks the playhead to the
// line and selects its segment when there is exactly one (none or several: nothing is picked, the row says so).
// Reading the list never edits. Notes are document data: leaving, resolving, reopening and deleting a note are
// daemon commands (note.*), one history entry each, and a note left here is the same note the CLI reads.
import {
	findSegment,
	type Note,
	timelineNotes,
	type VideoDocument,
} from "@fishcut/core/document";
import {
	type ReviewFlag,
	type ReviewRow,
	reviewRows,
	rowSeekUs,
} from "@fishcut/core/review";
import {
	type KeyboardEvent as ReactKeyboardEvent,
	useMemo,
	useRef,
	useState,
} from "react";
import { segmentLabel } from "@/entities/project";
import { ScriptText, useScriptReadings } from "@/entities/reading";
import {
	addNote,
	type DocumentEditor,
	deleteNote,
	reopenNote,
	resolveNote,
} from "@/features/edit";
import type { Playback } from "@/features/playback";
import type { Selection } from "@/features/select-segment";
import { ACTOR_LABEL, formatTime, useStore } from "@/shared/lib";
import { CheckIcon, TrashIcon, UndoIcon } from "@/shared/ui";

export interface ReviewProps {
	doc: VideoDocument;
	editor: DocumentEditor;
	playback: Playback;
	selection: Selection;
}

const FLAG_LABEL: { readonly [flag in ReviewFlag]: string } = {
	no_time: "시각 없음",
	estimated: "계획 시각",
	partial_alignment: "일부만 정렬",
	stale_segment: "조각이 옛 시각",
	no_segment: "조각 없음",
	many_segments: "조각 여러 개",
};

/** What a screen reader reads for a row: position, time and how it is known, segments, problems, the words. */
function rowLabel(row: ReviewRow): string {
	const time = row.span
		? `${formatTime(row.span.start_us)}부터 ${formatTime(row.span.end_us)}까지, ${row.span.timing === "measured" ? "정렬 시각" : "계획 시각"}`
		: "시각 없음";
	const segs =
		row.segments.length === 0
			? "조각 없음"
			: `조각 ${row.segments.length}개: ${row.segments.map((s) => `${s.track_name || s.track_id}의 ${s.id}`).join(", ")}`;
	const flags = row.flags
		.filter((f) => f !== "no_time" && f !== "no_segment")
		.map((f) => FLAG_LABEL[f]);
	return [
		`${row.index}번 줄`,
		time,
		segs,
		...flags,
		row.note_ids.length ? `노트 ${row.note_ids.length}개` : "",
		row.text,
	]
		.filter(Boolean)
		.join(", ");
}

/** A segment by what the timeline calls it. */
function segmentName(doc: VideoDocument, id: string): string {
	const found = findSegment(doc, id);
	return found ? `조각 ${segmentLabel(doc, found.segment)}` : "지워진 조각";
}

function anchorLabel(
	note: Note,
	doc: VideoDocument,
	rows: readonly ReviewRow[],
): string {
	if (note.anchor?.segment_id) return segmentName(doc, note.anchor.segment_id);
	const line = note.anchor?.line_id;
	if (line) {
		const row = rows.find((r) => r.line_id === line);
		return row ? `대본 줄 ${row.index}` : "대본 줄";
	}
	return "시각만";
}

export function Review({ doc, editor, playback, selection }: ReviewProps) {
	const rows = useMemo(() => reviewRows(doc), [doc]);
	// 읽기 (#2168): the words read differently, shown over the row's text (read only: the listbox is one control)
	const readings = useScriptReadings(doc);
	const [active, setActive] = useState(-1);
	const [draft, setDraft] = useState("");
	const selected = useStore(selection.store);
	const { time_us } = useStore(playback.store);
	const listRef = useRef<HTMLDivElement>(null);
	// the timeline's notes; notes on a reference's own time are in the 레퍼런스 panel
	const notes = useMemo(
		() => timelineNotes(doc).sort((a, b) => a.at_us - b.at_us),
		[doc],
	);
	const open = notes.filter((n) => n.status === "open").length;
	const current = active >= 0 && active < rows.length ? active : -1;

	const go = (index: number) => {
		const row = rows[index];
		if (!row) return;
		setActive(index);
		const at = rowSeekUs(row);
		if (at !== undefined) playback.seek(at);
		selection.select(
			row.segments.length === 1 ? (row.segments[0]?.id ?? null) : null,
		);
		listRef.current
			?.querySelector(`[data-review-index="${index}"]`)
			?.scrollIntoView({ block: "nearest" });
	};

	const onListKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
		if (rows.length === 0) return;
		const last = rows.length - 1;
		let next: number | undefined;
		if (e.key === "ArrowDown") next = Math.min(last, current + 1);
		else if (e.key === "ArrowUp") next = Math.max(0, current - 1);
		else if (e.key === "Home") next = 0;
		else if (e.key === "End") next = last;
		else if (e.key === "Enter" && current >= 0) next = current;
		if (next === undefined) return;
		// the editor's own shortcuts (frame steps on the arrows) leave a handled key alone
		e.preventDefault();
		go(next);
	};

	// the line under the playhead, for a note that follows a line when no segment is selected
	const lineAtPlayhead = rows.find(
		(r) => r.span && r.span.start_us <= time_us && time_us < r.span.end_us,
	);
	const leave = () => {
		const text = draft.trim();
		if (!text) return;
		const { commands } = addNote(doc, text, time_us, {
			segmentId: selected,
			lineId: lineAtPlayhead?.line_id ?? null,
		});
		void editor.apply(commands, "노트 남기기").then((r) => {
			if (r) setDraft("");
		});
	};
	const follows = selected
		? segmentName(doc, selected)
		: lineAtPlayhead
			? `대본 줄 ${lineAtPlayhead.index}`
			: "시각만";

	return (
		<section className="review-panel" aria-label="검토" data-testid="review">
			<header className="studio-layers-head">
				<b>검토 목록</b>
				<small>대본 줄과 조각</small>
			</header>
			{rows.length === 0 ? (
				<p className="review-empty dim">대본 줄이 없습니다</p>
			) : (
				<div
					ref={listRef}
					className="review-list"
					role="listbox"
					aria-label="검토 목록: 대본 줄과 조각"
					title="↑↓로 이동"
					tabIndex={0}
					aria-activedescendant={
						current >= 0 ? `review-row-${current}` : undefined
					}
					data-testid="review-list"
					onKeyDown={onListKey}
					onFocus={() => {
						if (current < 0) go(0);
					}}
				>
					{rows.map((row, i) => (
						// biome-ignore lint/a11y/useKeyWithClickEvents: the listbox owns the keys (Up/Down/Home/End/Enter); a click only picks a row with the mouse
						<div
							key={row.line_id}
							id={`review-row-${i}`}
							role="option"
							tabIndex={-1}
							aria-selected={i === current}
							aria-label={rowLabel(row)}
							className={`review-row${i === current ? " is-active" : ""}${row.flags.length ? " has-flags" : ""}`}
							data-review-index={i}
							data-line-id={row.line_id}
							data-testid={`review-row-${row.line_id}`}
							// a row never takes the focus itself: the listbox keeps it (and with it the arrow keys)
							onMouseDown={(e) => e.preventDefault()}
							onClick={() => {
								listRef.current?.focus({ preventScroll: true });
								go(i);
							}}
						>
							<span className="review-row-head">
								<b>{row.index}</b>
								<span className="mono">
									{row.span ? formatTime(row.span.start_us) : "--:--.--"}
								</span>
								{row.flags.map((f) => (
									<span key={f} className={`review-flag flag-${f}`}>
										{FLAG_LABEL[f]}
									</span>
								))}
								{row.note_ids.length ? (
									<span className="review-flag flag-note">
										노트 {row.note_ids.length}
									</span>
								) : null}
							</span>
							<ScriptText
								className="review-row-text"
								text={row.text}
								readings={readings}
								readOnly
							/>
							{row.segments.length ? (
								<span className="review-row-segments">
									{row.segments.map((s) => (
										<span
											key={s.id}
											className={`review-seg${s.id === selected ? " is-selected" : ""}`}
											title={`${s.track_name || s.track_id} / ${s.id} / ${formatTime(s.at_us)}`}
										>
											{s.label}
										</span>
									))}
								</span>
							) : null}
						</div>
					))}
				</div>
			)}
			<header className="studio-layers-head">
				<b>노트</b>
				<small data-testid="notes-open">열린 노트 {open}개</small>
			</header>
			<div className="review-note-form">
				<textarea
					data-testid="note-text"
					aria-label="노트 내용"
					placeholder="재생 위치에 남길 노트"
					rows={2}
					value={draft}
					onChange={(e) => setDraft(e.currentTarget.value)}
					onKeyDown={(e) => {
						if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
							e.preventDefault();
							leave();
						}
					}}
				/>
				<div className="review-note-actions">
					<small className="dim">
						{formatTime(time_us)} / 따라갈 것: {follows}
					</small>
					<button
						type="button"
						data-testid="note-add"
						disabled={!draft.trim()}
						onClick={leave}
					>
						노트 남기기
					</button>
				</div>
			</div>
			<ul className="review-notes" data-testid="note-list" aria-label="노트">
				{notes.map((n) => {
					const [toggle, id, command, ToggleIcon] =
						n.status === "open"
							? (["해결", "resolve", resolveNote, CheckIcon] as const)
							: (["다시 열기", "reopen", reopenNote, UndoIcon] as const);
					return (
						<li
							key={n.id}
							className={`review-note is-${n.status}`}
							data-testid={`note-${n.id}`}
							data-note-id={n.id}
							data-status={n.status}
						>
							<button
								type="button"
								className="review-note-time mono"
								aria-label={`${formatTime(n.at_us)}로 이동`}
								onClick={() => playback.seek(n.at_us)}
							>
								{formatTime(n.at_us)}
							</button>
							<span className="review-note-body">
								<span className="review-note-text">{n.text}</span>
								<small className="dim">
									{ACTOR_LABEL[n.author] ?? n.author} /{" "}
									{anchorLabel(n, doc, rows)} /{" "}
									{n.status === "open" ? "열림" : "해결"}
								</small>
								{n.resolution ? (
									<small
										className="review-note-resolution"
										data-testid={`note-resolution-${n.id}`}
									>
										{ACTOR_LABEL[n.resolution.by] ?? n.resolution.by}가 해결
										{n.resolution.text ? `: ${n.resolution.text}` : ""}
										{n.resolution.entry_id
											? ` (기록 ${n.resolution.entry_id})`
											: ""}
									</small>
								) : null}
							</span>
							<button
								type="button"
								className="studio-layer-flag"
								aria-label={toggle}
								title={toggle}
								data-testid={`note-${id}-${n.id}`}
								onClick={() =>
									void editor.apply(command(n.id), `노트 ${toggle}`)
								}
							>
								<ToggleIcon />
							</button>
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
					);
				})}
			</ul>
		</section>
	);
}
