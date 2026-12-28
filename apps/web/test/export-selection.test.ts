import { expect, test } from "bun:test";
import {
	createAsset,
	createDocument,
	createSegment,
	createTrack,
	documentDuration,
} from "@fishcut/core/document";
import type { Json } from "@fishcut/core/kernel";
import { createDefaultKinds } from "@fishcut/core/kinds";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
	exportSelection,
	selectedExportParams,
} from "../src/features/export-video/model/export-selection.ts";
import { ExportDialog } from "../src/features/export-video/ui/ExportDialog.tsx";

const kinds = createDefaultKinds();
test("the export dialog shows the daemon's folder and uses a label if the path is unknown", () => {
	const props = {
		doc: createDocument({ name: "short" }),
		cover: null,
		playheadUs: 0,
		coverAt: async () => null,
		imageUrl: () => "",
		onCancel: () => {},
		onExport: () => {},
	};
	for (const [outputDir, label] of [
		["/custom/short/renders", "/custom/short/renders"],
		[undefined, "기본 결과물 폴더"],
	] as const) {
		const html = renderToStaticMarkup(
			createElement(ExportDialog, { ...props, outputDir }),
		);
		expect(html).toContain(
			`data-testid="export-folder" title="${label}">${label}<`,
		);
	}
});

test("selected export uses its two-second document, relative cover time, and preserves cover/other choices", () => {
	const asset = createAsset(kinds, {
		id: "solid",
		kind: "solid",
		props: { width: 320, height: 180, color: "#000" },
	});
	const doc = {
		...createDocument({
			id: "d",
			name: "whole",
			canvas: { width: 320, height: 180, fps: { num: 30, den: 1 } },
		}),
		assets: [asset],
		tracks: [
			createTrack({
				id: "t",
				type: "visual",
				layer: 0,
				segments: [
					createSegment(kinds, {
						id: "selected",
						kind: "solid",
						asset_id: "solid",
						at_us: 10000000,
						duration_us: 2000000,
					}),
					createSegment(kinds, {
						id: "tail",
						kind: "solid",
						asset_id: "solid",
						at_us: 59000000,
						duration_us: 1000000,
					}),
				],
			}),
		],
	};
	const selection = exportSelection(doc, "selected", 11000000);
	expect(documentDuration(selection.doc)).toBe(2000000);
	expect(selection.playheadUs).toBe(1000000);
	expect(selection.doc.tracks[0]?.segments.map((s) => [s.id, s.at_us])).toEqual(
		[["selected", 0]],
	);
	expect(documentDuration(doc)).toBe(60000000);
	const covers: Record<string, Json>[] = [
		{ cover_asset: "picked-image" },
		{ cover_us: 1500000 },
	];
	for (const cover of covers) {
		const params = {
			...cover,
			resolution: "720p",
			fps: "60",
			audio: "wav",
			folder_grant: "grant",
			name: "selected",
		};
		expect(selectedExportParams(params, "selected")).toEqual({
			...params,
			segment_id: "selected",
		});
	}
	expect(exportSelection(doc, "missing", 0).available).toBe(false);
});
