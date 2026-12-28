// The 조정 tab of a picture clip (CapCut식, #1160): 자동 조정, 색 보정 and 색상 맞춤 read the clip's picture at the
// playhead (a small frame, the timeline's own thumbnail) and set the 조정 sliders from it in one entry; no model is
// involved. The 조정 section has the 15 sliders in three groups (색상, 명도, 편집효과) with the section's 초기화 and
// < ◇ >; 전체 적용 gives every other picture clip the same values.

import { isCapCutPhoto } from "@fishcut/core/capcut/photo-source";
import { MAX_CUBE_BYTES } from "@fishcut/core/compositor";
import type { Segment, VideoDocument } from "@fishcut/core/document";
import { sourceTime } from "@fishcut/core/planner";
import { type ReactNode, useRef, useState } from "react";
import { findAsset } from "@/entities/project";
import {
	ADJUST_FIELDS,
	ADJUST_GROUPS,
	adjustValuesCommand,
	applyAdjustToAllCommands,
	autoAdjustValues,
	balanceValues,
	type DocumentEditor,
	localTime,
	matchValues,
	type PictureStats,
	pictureStats,
	useDraftCheck,
} from "@/features/edit";
import { daemon } from "@/shared/api";
import { thumbnail } from "@/shared/lib";
import { Button, LoaderIcon } from "@/shared/ui";
import { FileInput } from "@/shared/ui/FileInput.tsx";
import { Select } from "@/shared/ui/Select.tsx";
import { Section } from "./Section.tsx";

/** The picture of a clip at segment-local `t` (the timeline thumbnail), as stats; undefined when it cannot be read. */
async function statsAt(
	projectId: string,
	doc: VideoDocument,
	segment: Segment,
	t: number,
): Promise<PictureStats | undefined> {
	const asset = findAsset(doc, segment.asset_id);
	if (!asset || (asset.kind !== "video" && asset.kind !== "image"))
		return undefined;
	const url = daemon.mediaUrl(projectId, asset.id);
	const seconds = segment.source ? sourceTime(segment, t) / 1e6 : 0;
	const picture = await thumbnail(
		url,
		asset.kind,
		seconds,
		isCapCutPhoto(asset),
	);
	if (!picture) return undefined;
	const img = new Image();
	img.src = picture;
	await img.decode();
	const canvas = document.createElement("canvas");
	canvas.width = img.naturalWidth;
	canvas.height = img.naturalHeight;
	const g = canvas.getContext("2d");
	if (!g) return undefined;
	g.drawImage(img, 0, 0);
	return pictureStats(g.getImageData(0, 0, canvas.width, canvas.height).data);
}

const PICTURE = new Set(["video", "image"]);

export function AdjustTab({
	projectId,
	doc,
	segment,
	editor,
	playheadUs,
	row,
	tools,
}: {
	projectId: string;
	doc: VideoDocument;
	segment: Segment;
	editor: DocumentEditor;
	playheadUs: number;
	/** The inspector's slider row of a field. */
	row: (field: string) => ReactNode;
	/** A section header's 초기화 and < ◇ > for these fields. */
	tools: (fields: readonly string[], testId: string, name: string) => ReactNode;
}) {
	const [busy, setBusy] = useState<string | null>(null);
	const picker = useRef<HTMLInputElement>(null);
	const [lutError, setLutError] = useState("");
	const lookup = (lut: string | null) => ({
		type: "segment.set_lut",
		params: {
			segment_id: segment.id,
			props: { lut, lut_intensity: lut ? 1 : null },
		},
	});
	const importCheck = useDraftCheck([lookup("luts/sample.cube")]);
	const removeCheck = useDraftCheck(segment.props.lut ? [lookup(null)] : null);
	async function loadCube(file: File) {
		setBusy("lut");
		setLutError("");
		try {
			if (
				!file.name.toLowerCase().endsWith(".cube") ||
				file.size > MAX_CUBE_BYTES
			)
				throw new Error("24 MiB 이하의 3D .cube 파일을 선택하세요.");
			const { path } = await daemon.importLut(projectId, await file.text());
			await editor.apply(lookup(path), "LUT 적용");
		} catch (error) {
			setLutError(error instanceof Error ? error.message : String(error));
		} finally {
			setBusy(null);
		}
	}
	const others = doc.tracks.flatMap((track) =>
		track.segments.filter((s) => s.id !== segment.id && PICTURE.has(s.kind)),
	);
	const [reference, setReference] = useState<string>("");
	const ref = others.find((s) => s.id === reference) ?? others[0];
	const here = localTime(doc, segment, playheadUs) ?? 0;
	const toAll = applyAdjustToAllCommands(doc, segment, here);
	const allCheck = useDraftCheck(others.length === 0 ? null : toAll);
	/** Reads the picture (and the reference's), then sets the values the function gives, one entry. */
	const run = async (
		id: string,
		label: string,
		values: (s: PictureStats, r?: PictureStats) => { [field: string]: number },
		withRef = false,
	) => {
		setBusy(id);
		try {
			const s = await statsAt(projectId, doc, segment, here);
			const r =
				withRef && ref
					? await statsAt(projectId, doc, ref, ref.duration_us / 2)
					: undefined;
			if (!s || (withRef && !r)) return;
			await editor.apply(
				[adjustValuesCommand(segment.id, values(s, r))],
				label,
			);
		} finally {
			setBusy(null);
		}
	};
	const action = (
		id: string,
		text: string,
		go: () => void,
		disabled = false,
	) => (
		<Button
			className="insp-action"
			data-testid={id}
			disabled={disabled || busy !== null}
			data-busy={busy === id ? "true" : undefined}
			icon={busy === id ? <LoaderIcon spinning /> : undefined}
			onClick={go}
		>
			{busy === id ? "읽는 중" : text}
		</Button>
	);
	return (
		<div data-testid="inspector-adjust" className="insp-adjust">
			<Section title="LUT" testId="inspector-lut">
				<div className="insp-action-row">
					<FileInput
						ref={picker}
						accept=".cube"
						aria-label="LUT 파일"
						onFiles={async (files) => {
							const file = files?.[0];
							if (file) await loadCube(file);
						}}
					/>
					<Button
						className="insp-action"
						data-testid="lut-import"
						disabled={busy !== null}
						icon={busy === "lut" ? <LoaderIcon spinning /> : undefined}
						{...importCheck.dimmed}
						onClick={() => {
							if (!importCheck.blocked()) picker.current?.click();
						}}
					>
						{busy === "lut"
							? "읽는 중"
							: segment.props.lut
								? "LUT 교체"
								: "LUT 불러오기"}
					</Button>
					{segment.props.lut ? (
						<Button
							className="insp-action"
							data-testid="lut-remove"
							disabled={busy !== null}
							{...removeCheck.dimmed}
							onClick={() => {
								if (!removeCheck.blocked()) {
									setLutError("");
									void editor.apply(lookup(null), "LUT 제거");
								}
							}}
						>
							제거
						</Button>
					) : null}
				</div>
				{segment.props.lut ? (
					<dl className="insp-group">{row("lut_intensity")}</dl>
				) : null}
				{lutError ? <p role="alert">{lutError}</p> : null}
			</Section>
			<Section title="자동 조정" testId="inspector-adjust-auto">
				<div className="insp-action-row">
					{action(
						"adjust-auto",
						"적용",
						() => void run("adjust-auto", "자동 조정", autoAdjustValues),
					)}
				</div>
			</Section>
			<Section title="색 보정" testId="inspector-adjust-balance">
				<div className="insp-action-row">
					{action(
						"adjust-balance",
						"적용",
						() => void run("adjust-balance", "색 보정", balanceValues),
					)}
				</div>
			</Section>
			<Section title="색상 맞춤" testId="inspector-adjust-match">
				<div className="insp-action-row">
					<Select
						className="insp-input"
						aria-label="맞출 조각"
						data-testid="adjust-match-ref"
						value={ref?.id ?? ""}
						disabled={others.length === 0}
						onPick={setReference}
					>
						{others.length === 0 ? (
							<option value="">다른 조각 없음</option>
						) : null}
						{others.map((s) => {
							const a = findAsset(doc, s.asset_id);
							return (
								<option key={s.id} value={s.id}>
									{a?.name ?? a?.source?.path.split("/").at(-1) ?? s.id}
								</option>
							);
						})}
					</Select>
					{action(
						"adjust-match",
						"맞추기",
						() =>
							void run(
								"adjust-match",
								"색상 맞춤",
								(s, r) => matchValues(s, r as PictureStats),
								true,
							),
						!ref,
					)}
				</div>
			</Section>
			<Section
				title="조정"
				testId="inspector-adjust-basic"
				tools={tools(ADJUST_FIELDS, "adjust", "조정")}
			>
				{ADJUST_GROUPS.map((g) => (
					<div key={g.id} className="insp-adjust-group" data-group={g.id}>
						<h4 className="insp-group-title">{g.label}</h4>
						<dl className="insp-group">{g.fields.map(row)}</dl>
					</div>
				))}
			</Section>
			<div className="insp-tab-foot">
				<Button
					data-testid="adjust-apply-all"
					disabled={others.length === 0}
					{...allCheck.dimmed}
					onClick={() => {
						if (!allCheck.blocked()) void editor.apply(toAll, "조정 전체 적용");
					}}
				>
					전체 적용
				</Button>
			</div>
		</div>
	);
}
