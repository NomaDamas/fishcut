// The waveform of one sound clip (#1005): a canvas over the part of the clip that is on screen (plus a margin),
// so a long clip at a high zoom never needs a canvas wider than a few screens. Nothing is drawn until the daemon
// has the peaks; a clip whose file has no sound keeps its plain colour.
import type { Asset, Segment } from "@fishcut/core/document";
import { useEffect, useRef, useState } from "react";
import { loadPeaks, type Peaks } from "@/shared/lib";
import { whileLive } from "@/shared/lib/while-live.ts";
import { LoaderIcon } from "@/shared/ui";
import { waveColumns } from "../lib/waveform.ts";

/** Visible range of the lanes in lane px (0 = time 0), as the timeline scroll shows it. */
export interface LaneView {
	from: number;
	to: number;
}

/** The drawn span is rounded out to this many px, so a small scroll does not redraw. */
const SPAN_PX = 512;

export function Waveform({
	projectId,
	asset,
	segment,
	pxPerSecond,
	left,
	width,
	view,
	strip,
}: {
	projectId: string;
	asset: Asset;
	segment: Segment;
	pxPerSecond: number;
	/** The clip's left edge in lane px. */
	left: number;
	/** The clip's width in px. */
	width: number;
	view: LaneView;
	/** A strip along the bottom (a video's sound under its frame previews). */
	strip?: boolean;
}) {
	const [peaks, setPeaks] = useState<Peaks | null>(null);
	const [peakState, setPeakState] = useState<"loading" | "ready" | "empty">(
		"loading",
	);
	const canvas = useRef<HTMLCanvasElement>(null);
	const sha = asset.source?.sha256;
	useEffect(() => {
		setPeaks(null);
		setPeakState("loading");
		return whileLive(loadPeaks(projectId, asset.id, sha), (p) => {
			// a file without a sound stream answers no peaks: nothing to draw
			const next = p && p.values.length > 0 ? p : null;
			setPeaks(next);
			setPeakState(next ? "ready" : "empty");
		});
	}, [projectId, asset.id, sha]);

	const margin = view.to - view.from;
	const from = Math.max(
		0,
		Math.floor((view.from - margin - left) / SPAN_PX) * SPAN_PX,
	);
	const to = Math.min(
		width,
		Math.ceil((view.to + margin - left) / SPAN_PX) * SPAN_PX,
	);
	const span = Math.max(0, Math.round(to - from));

	useEffect(() => {
		const el = canvas.current;
		if (!el || !peaks || span <= 0) return;
		const ratio = window.devicePixelRatio || 1;
		const height = el.clientHeight;
		el.width = Math.round(span * ratio);
		el.height = Math.round(height * ratio);
		const g = el.getContext("2d");
		if (!g) return;
		g.setTransform(ratio, 0, 0, ratio, 0, 0);
		g.clearRect(0, 0, span, height);
		g.fillStyle = getComputedStyle(el).color;
		const columns = waveColumns(segment, peaks, pxPerSecond, from, span);
		const mid = strip ? height : height / 2;
		const reach = strip ? height - 1 : height / 2 - 2;
		for (let c = 0; c < columns.length; c++) {
			const h = Math.max(0.5, (columns[c] ?? 0) * reach);
			g.fillRect(c, mid - h, 1, strip ? h : h * 2);
		}
	}, [peaks, segment, pxPerSecond, from, span, strip]);

	if (span <= 0) return null;
	if (!peaks) {
		return peakState === "loading" ? (
			<span
				className={`tl-wave-loading${strip ? " is-strip" : ""}`}
				role="status"
				aria-label="파형 불러오는 중"
				data-testid="waveform-loading"
				style={{ left: from, width: span }}
			>
				<LoaderIcon spinning inline size={12} />
			</span>
		) : null;
	}
	return (
		<canvas
			ref={canvas}
			className={`tl-wave${strip ? " is-strip" : ""}`}
			data-testid="waveform"
			data-asset-id={asset.id}
			data-peaks={peaks.values.length}
			style={{ left: from, width: span }}
		/>
	);
}
