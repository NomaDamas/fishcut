// What the Mac editor lays over the preview's picture as pictures only (the 보기 menu): a 플랫폼 화면 in a 9:16 screen
// around the picture (#2499), the document's 미리보기 격자 on the picture itself, and in full screen its 안내선 too
// (#2595; in the editor GuideLayer draws the lines a person can grab). They take no pointer, and they stand before
// CanvasOverlay in the page, so its selection box and handles are drawn over them. Preview.module.css places the
// screen and fits the canvas inside it (the area's data-app-screen).
import {
	type GuideGrid,
	gridBands,
	gridLines,
	gridPresetOf,
	guideSide,
} from "@fishcut/core/document";
import type { SafeZonePlatform } from "@fishcut/core/templates/safe-zones";
import type { RefObject } from "react";
import type { GuideLines } from "@/features/guides";
import type { CanvasSize } from "../lib/canvas-geometry.ts";
import { useCanvasFrame } from "../lib/use-canvas-frame.ts";
import { AppScreen } from "./PlatformView.tsx";
import styles from "./Preview.module.css";

export function PreviewOverlays({
	app,
	zone,
	lines,
	grid,
	guides,
	canvasRef,
}: {
	app: SafeZonePlatform | null;
	zone: boolean;
	lines: GuideLines;
	/** Draw the grid; draw the placed lines. */
	grid: boolean;
	guides: boolean;
	canvasRef: RefObject<HTMLCanvasElement | null>;
}) {
	const { canvas } = lines;
	const placed = guides ? (lines.guides ?? []) : [];
	return (
		<>
			{app ? (
				<div className={styles.screen} data-testid="preview-screen">
					<AppScreen app={app} zone={zone} />
				</div>
			) : null}
			{grid && lines.grid ? (
				<Grid grid={lines.grid} canvas={canvas} canvasRef={canvasRef} />
			) : null}
			{placed.length > 0 ? (
				<OnPicture
					canvasRef={canvasRef}
					testId="preview-guides"
					className={styles.guides}
				>
					{placed.map((g) => (
						<Line key={g.id} axis={g.axis} at={g.at} canvas={canvas} />
					))}
				</OnPicture>
			) : null}
		</>
	);
}

/** A layer laid exactly on the picture. */
function OnPicture({
	canvasRef,
	testId,
	kind,
	className,
	children,
}: {
	canvasRef: RefObject<HTMLCanvasElement | null>;
	testId: string;
	kind?: string;
	className?: string | undefined;
	children: React.ReactNode;
}) {
	return (
		<div
			className={`${styles.grid}${className ? ` ${className}` : ""}`}
			style={useCanvasFrame(canvasRef)}
			aria-hidden="true"
			data-testid={testId}
			data-grid={kind}
		>
			{children}
		</div>
	);
}

function Line({
	axis,
	at,
	canvas,
}: {
	axis: "x" | "y";
	at: number;
	canvas: CanvasSize;
}) {
	return (
		<i
			data-axis={axis}
			style={{
				[axis === "x" ? "left" : "top"]:
					`${(at / guideSide(axis, canvas)) * 100}%`,
			}}
		/>
	);
}

/** Lines across the whole picture; columns and rows that stand apart or inside a margin are drawn as their cells. */
function Grid({
	grid,
	canvas,
	canvasRef,
}: {
	grid: GuideGrid;
	canvas: CanvasSize;
	canvasRef: RefObject<HTMLCanvasElement | null>;
}) {
	const { width, height } = canvas;
	const apart =
		grid.kind === "cells" &&
		(grid.gap > 0 || Object.values(grid.margin).some((side) => side > 0));
	return (
		<OnPicture
			canvasRef={canvasRef}
			testId="preview-grid"
			kind={gridPresetOf(grid, canvas) ?? grid.kind}
		>
			{apart
				? gridBands(grid, "y", canvas).flatMap(([top, bottom]) =>
						gridBands(grid, "x", canvas).map(([left, right]) => (
							<b
								key={`${left}:${top}`}
								style={{
									left: `${(left / width) * 100}%`,
									top: `${(top / height) * 100}%`,
									width: `${((right - left) / width) * 100}%`,
									height: `${((bottom - top) / height) * 100}%`,
								}}
							/>
						)),
					)
				: (["x", "y"] as const).flatMap((axis) =>
						gridLines(grid, axis, canvas).map((at) => (
							<Line key={`${axis}${at}`} axis={axis} at={at} canvas={canvas} />
						)),
					)}
		</OnPicture>
	);
}
