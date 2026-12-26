import {
	createAsset,
	createDocument,
	createSegment,
	createTrack,
} from "@fishcut/core/document";
import { createDefaultKinds } from "@fishcut/core/kinds";
import { createRoot } from "react-dom/client";
import {
	ExportDialog,
	exportCover,
	selectedExportParams,
} from "../src/features/export-video";
import { FrameRenderer } from "../src/shared/lib/compositor/frame-renderer";

declare global {
	interface Window {
		exported?: Record<string, import("@fishcut/core/kernel").Json>;
		renderVideo(swap?: boolean): Promise<{
			doc: import("@fishcut/core/document").VideoDocument;
			pixels: number[][];
		}>;
	}
}
const kinds = createDefaultKinds();
const base = createDocument({
	id: "d",
	name: "selected",
	canvas: { width: 320, height: 180, fps: { num: 30, den: 1 } },
});
const solid = (id: string, color: string) =>
	createAsset(kinds, {
		id,
		kind: "solid",
		props: { width: 320, height: 180, color },
	});
const doc = {
	...base,
	assets: [
		solid("red", "#ff0000"),
		solid("blue", "#0000ff"),
		createAsset(kinds, {
			id: "cover",
			kind: "image",
			source: { root: "project", path: "cover.png", sha256: "0".repeat(64) },
			props: { width: 320, height: 180 },
		}),
	],
	tracks: [
		createTrack({
			id: "selected-track",
			type: "visual",
			layer: 0,
			segments: [
				createSegment(kinds, {
					id: "selected",
					kind: "solid",
					asset_id: "red",
					at_us: 10000000,
					duration_us: 2000000,
				}),
			],
		}),
		createTrack({
			id: "overlay",
			type: "visual",
			layer: 1,
			segments: [
				createSegment(kinds, {
					id: "overlay",
					kind: "solid",
					asset_id: "blue",
					at_us: 0,
					duration_us: 60000000,
				}),
			],
		}),
	],
};
const root = document.getElementById("root");
if (!root) throw new Error("fixture root missing");
createRoot(root).render(
	<ExportDialog
		doc={doc}
		outputDir="/fixture-results/selected"
		cover={null}
		playheadUs={11000000}
		segmentId="selected"
		only="selected"
		coverAt={(time, snapshot) =>
			exportCover(snapshot, time, {}, [], (id) => `/${id}.png`)
		}
		imageUrl={() => "/cover.png"}
		onCancel={() => {}}
		onExport={(params) => {
			window.exported = selectedExportParams(params, "selected");
		}}
	/>,
);
window.renderVideo = async (swap = false) => {
	const video = createAsset(kinds, {
		id: "clip",
		kind: "video",
		source: { root: "project", path: "clip.mp4", sha256: "0".repeat(64) },
		props: { width: 160, height: 180, duration_us: 1000000, has_audio: false },
	});
	const videoDoc = {
		...base,
		assets: [video],
		tracks: [0, 1].map((i) =>
			createTrack({
				id: `t${i}`,
				type: "visual",
				layer: i,
				segments: [
					createSegment(kinds, {
						id: `s${i}`,
						kind: "video",
						asset_id: "clip",
						at_us: 0,
						duration_us: 500000,
						source: {
							in_us: (swap ? 1 - i : i) * 20000,
							out_us: 500000 + i * 20000,
						},
						props: { x: i === 0 ? -0.5 : 0.5 },
					}),
				],
			}),
		),
	};
	const canvas = document.createElement("canvas");
	document.body.append(canvas);
	const renderer = new FrameRenderer({ canvas, mediaUrl: () => "/clip.mp4" });
	try {
		renderer.setDocument(videoDoc, {});
		await renderer.draw(0);
		const ctx = canvas.getContext("2d");
		if (!ctx) throw new Error("fixture canvas missing");
		return {
			doc: videoDoc,
			pixels: [
				Array.from(ctx.getImageData(80, 90, 1, 1).data),
				Array.from(ctx.getImageData(240, 90, 1, 1).data),
			],
		};
	} finally {
		renderer.dispose();
	}
};
