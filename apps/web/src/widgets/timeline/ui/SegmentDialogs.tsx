// The two small windows the timeline menu opens (#1168): 조각 다듬기 (the asset range a video or audio segment plays,
// `segment.set_source`) and 화면 자르기 (the four crop edges, `segment.set_crop`). 화면 자르기 shows each change in the
// preview at once (one gesture) and 확인 makes it one history entry; 취소 and Escape leave the document as it was.
import {
	findAsset,
	type Segment,
	type VideoDocument,
} from "@fishcut/core/document";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
	type DocumentEditor,
	type Gesture,
	trimSourceCommand,
} from "@/features/edit";
import type { CommandJson } from "@/shared/api";
import { useWorkspacePaneVisible } from "@/shared/lib";
import { Button, rangeFill } from "@/shared/ui";

const EDGES = [
	["crop_left", "왼쪽"],
	["crop_top", "위"],
	["crop_right", "오른쪽"],
	["crop_bottom", "아래"],
] as const;

type Edge = (typeof EDGES)[number][0];

const seconds = (us: number) => Math.round(us / 10_000) / 100;

function useModal(onClose: () => void) {
	const ref = useRef<HTMLDialogElement>(null);
	const visible = useWorkspacePaneVisible();
	useLayoutEffect(() => {
		const d = ref.current;
		if (!d) return;
		if (visible && !d.open) d.showModal();
		else if (!visible && d.open) d.close();
	}, [visible]);
	return {
		ref,
		onClose: () => {
			if (visible && !ref.current?.open) onClose();
		},
		onCancel: (e: { preventDefault(): void }) => {
			e.preventDefault();
			onClose();
		},
	};
}

/** 조각 다듬기: where in its file a video or audio segment starts and ends (seconds of the file). */
export function TrimDialog({
	doc,
	segment,
	editor,
	onClose,
}: {
	doc: VideoDocument;
	segment: Segment;
	editor: DocumentEditor;
	onClose: () => void;
}) {
	const modal = useModal(onClose);
	const src = segment.source ?? { in_us: 0, out_us: segment.duration_us };
	const length = Number(
		findAsset(doc, segment.asset_id)?.props.duration_us ?? src.out_us,
	);
	const [from, setFrom] = useState(seconds(src.in_us));
	const [to, setTo] = useState(seconds(src.out_us));
	const fromUs = Math.round(from * 1_000_000);
	const toUs = Math.min(length, Math.round(to * 1_000_000));
	const ok = fromUs >= 0 && toUs > fromUs;
	const ends = [
		["시작(초)", from, setFrom, "trim-from"],
		["끝(초)", to, setTo, "trim-to"],
	] as const;
	return (
		<dialog
			ref={modal.ref}
			className="project-settings segment-dialog"
			aria-labelledby="trim-dialog-title"
			data-testid="trim-dialog"
			onClose={modal.onClose}
			onCancel={modal.onCancel}
		>
			<header className="project-settings-head">
				<h2 id="trim-dialog-title">조각 다듬기</h2>
			</header>
			<form
				className="project-settings-body"
				onSubmit={(e) => {
					e.preventDefault();
					if (!ok) return;
					void editor
						.apply(trimSourceCommand(segment.id, fromUs, toUs), "조각 다듬기")
						.then(onClose);
				}}
			>
				<p className="segment-dialog-note">
					파일 길이 {seconds(length)}초 가운데 이 조각이 재생하는 구간입니다.
					길이는 같은 속도로 따라갑니다.
				</p>
				{ends.map(([name, value, set, testId]) => (
					<label className="project-settings-row" key={testId}>
						<span>{name}</span>
						<input
							className="field-input"
							type="number"
							min={0}
							max={seconds(length)}
							step={0.01}
							value={value}
							data-testid={testId}
							onChange={(e) => set(Number(e.currentTarget.value))}
						/>
					</label>
				))}
				<div className="segment-dialog-actions">
					<Button onClick={onClose}>취소</Button>
					<Button
						type="submit"
						variant="primary"
						disabled={!ok}
						data-testid="trim-ok"
					>
						확인
					</Button>
				</div>
			</form>
		</dialog>
	);
}

/** 화면 자르기: four edges in percent of the picture; each change shows at once, 확인 keeps it as one entry. */
export function CropDialog({
	segment,
	editor,
	onClose,
}: {
	segment: Segment;
	editor: DocumentEditor;
	onClose: () => void;
}) {
	const start = Object.fromEntries(
		EDGES.map(([f]) => [f, Math.round(Number(segment.props[f] ?? 0) * 100)]),
	) as Record<Edge, number>;
	const [edges, setEdges] = useState(start);
	const gesture = useRef<Gesture | null>(null);
	const done = useRef(false);
	const finish = (keep: boolean) => {
		if (done.current) return;
		done.current = true;
		const g = gesture.current;
		gesture.current = null;
		if (g) void (keep ? g.commit() : g.cancel());
		onClose();
	};
	const modal = useModal(() => finish(false));
	// a window closed some other way (the page leaves) drops the open gesture
	useEffect(
		() => () => {
			if (!done.current) void gesture.current?.cancel();
		},
		[],
	);
	const command = (next: Record<Edge, number>): CommandJson => ({
		type: "segment.set_crop",
		params: {
			segment_id: segment.id,
			props: Object.fromEntries(EDGES.map(([f]) => [f, next[f] / 100])),
		},
	});
	/** Shows `next` in the preview; the window's one gesture opens with the first change. */
	const show = (next: Record<Edge, number>) => {
		setEdges(next);
		gesture.current ??= editor.gesture("화면 자르기");
		gesture.current.update(command(next));
	};
	return (
		<dialog
			ref={modal.ref}
			className="project-settings segment-dialog"
			aria-labelledby="crop-dialog-title"
			data-testid="crop-dialog"
			onClose={modal.onClose}
			onCancel={modal.onCancel}
		>
			<header className="project-settings-head">
				<h2 id="crop-dialog-title">화면 자르기</h2>
			</header>
			<form
				className="project-settings-body"
				onSubmit={(e) => {
					e.preventDefault();
					finish(true);
				}}
			>
				<p className="segment-dialog-note">
					가장자리마다 잘라 낼 몫입니다. 남은 부분은 제자리에 있고 미리보기에
					바로 보입니다.
				</p>
				{EDGES.map(([f, label]) => (
					<label className="project-settings-row" key={f}>
						<span>{label}</span>
						<span className="segment-dialog-range">
							<input
								className="insp-range"
								style={rangeFill(edges[f], 0, 90)}
								type="range"
								min={0}
								max={90}
								step={1}
								value={edges[f]}
								aria-label={`${label} 자르기`}
								data-testid={`crop-${f.slice(5)}`}
								onChange={(e) =>
									show({ ...edges, [f]: Number(e.currentTarget.value) })
								}
							/>
							<output>{edges[f]}%</output>
						</span>
					</label>
				))}
				<div className="segment-dialog-actions">
					<Button
						data-testid="crop-reset"
						onClick={() =>
							show({ crop_left: 0, crop_top: 0, crop_right: 0, crop_bottom: 0 })
						}
					>
						초기화
					</Button>
					<Button onClick={() => finish(false)}>취소</Button>
					<Button type="submit" variant="primary" data-testid="crop-ok">
						확인
					</Button>
				</div>
			</form>
		</dialog>
	);
}
