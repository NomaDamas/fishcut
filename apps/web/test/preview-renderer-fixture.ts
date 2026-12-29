// Synthetic preview fixtures: real planner/drawPlan, no real media, browser, daemon or decoder.
import {
	createAsset,
	createDocument,
	createSegment,
	createTrack,
	type VideoDocument,
} from "@fishcut/core/document";
import { createDefaultKinds } from "@fishcut/core/kinds";

const kinds = createDefaultKinds();
export function previewDocument(
	count: number,
	image?: { path: string; sha?: string },
): VideoDocument {
	const active = createAsset(kinds, {
		id: "shown",
		kind: image ? "image" : "solid",
		...(image
			? {
					source: {
						root: "project",
						path: image.path,
						sha256: (image.sha ?? "0").repeat(64),
					},
				}
			: {}),
		props: image
			? { width: 320, height: 180 }
			: { width: 320, height: 180, color: "#123456" },
	});
	return {
		...createDocument({
			id: "preview-fixture",
			name: "preview fixture",
			canvas: { width: 320, height: 180, fps: { num: 30, den: 1 } },
		}),
		assets: [
			active,
			...Array.from({ length: Math.max(0, count - 1) }, (_, i) => ({
				...active,
				id: `unused-${i}`,
			})),
		],
		tracks: [
			createTrack({
				id: "visual",
				type: "visual",
				layer: 0,
				segments: [
					createSegment(kinds, {
						id: "shown-segment",
						kind: active.kind,
						asset_id: active.id,
						at_us: 0,
						duration_us: 2_000_000,
					}),
				],
			}),
		],
	};
}
export function countedAssets(doc: VideoDocument) {
	let visits = 0;
	const assets = new Proxy(doc.assets, {
		get(target, key, receiver) {
			if (typeof key === "string" && /^\d+$/.test(key)) visits++;
			return Reflect.get(target, key, receiver);
		},
	});
	return {
		doc: { ...doc, assets },
		reset() {
			visits = 0;
		},
		get visits() {
			return visits;
		},
	};
}
export function recordingCanvas() {
	const pictures: unknown[] = [];
	let read = 0;
	const ctx = {
		save() {},
		restore() {},
		transform() {},
		fillRect() {},
		fillText() {},
		strokeText() {},
		createImageData(width: number, height: number) {
			return { data: new Uint8ClampedArray(width * height * 4) };
		},
		putImageData() {},
		getImageData(_x: number, _y: number, width: number, height: number) {
			read++;
			return { data: new Uint8ClampedArray(width * height * 4) };
		},
		drawImage(p: unknown) {
			pictures.push(p);
		},
	};
	const canvas = {
		width: 0,
		height: 0,
		getContext() {
			return ctx;
		},
	} as unknown as HTMLCanvasElement;
	return {
		canvas,
		pictures,
		/** Times the canvas was read back. */ reads: () => read,
	};
}
