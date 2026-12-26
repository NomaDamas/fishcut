// The 워터마크 section of a selected 도형 (glossary 워터마크): add a 글자 or 이미지 워터마크 on it, and the ones it has.
import type { Segment, VideoDocument } from "@fishcut/core/document";
import { useMemo } from "react";
import { findAsset } from "@/entities/project";
import { addTextWatermark, useDraftCheck } from "@/features/edit";
import { Button, buttonClass } from "@/shared/ui";

/** The batch 글자 추가 sends: built once per document, so the asked commands are the sent ones (#1534). */
export type TextWatermarkBatch = ReturnType<typeof addTextWatermark>;

export function ShapeWatermarkFields({
	doc,
	segment,
	onAddText,
	onAddImage,
}: {
	doc: VideoDocument;
	segment: Segment;
	onAddText?(shape: Segment, made: TextWatermarkBatch): void;
	onAddImage?(shape: Segment, file: File): void;
}) {
	const made = useMemo(() => addTextWatermark(doc, segment), [doc, segment]);
	const check = useDraftCheck(onAddText ? (made?.commands ?? null) : null);
	const attached = doc.tracks
		.flatMap((track) => track.segments)
		.filter((item) => item.props.watermark_owner_id === segment.id);
	return (
		<details className="insp-section" open data-testid="shape-watermark">
			<summary>워터마크</summary>
			<div className="insp-section-body">
				<div className="insp-action-row">
					<Button
						className="insp-action"
						data-testid="add-shape-text-watermark"
						disabled={!onAddText}
						{...check.dimmed}
						onClick={() => {
							if (!check.blocked()) onAddText?.(segment, made);
						}}
					>
						글자 추가
					</Button>
					<label
						className={buttonClass({ className: "insp-action" })}
						data-testid="add-shape-image-watermark"
						data-disabled={onAddImage ? undefined : ""}
						aria-disabled={onAddImage ? undefined : true}
					>
						이미지 추가
						<input
							type="file"
							accept="image/*"
							className="insp-file-input"
							aria-label="이미지 워터마크 파일"
							data-testid="shape-image-watermark-input"
							disabled={!onAddImage}
							onChange={(event) => {
								const file = event.currentTarget.files?.[0];
								if (file) onAddImage?.(segment, file);
								event.currentTarget.value = "";
							}}
						/>
					</label>
				</div>
				{attached.length > 0 ? (
					<ul className="insp-watermark-list" aria-label="이 도형의 워터마크">
						{attached.map((item) => {
							const asset = findAsset(doc, item.asset_id);
							return (
								<li key={item.id}>
									{asset?.kind === "text"
										? `글자: ${String(asset.props.text ?? "")}`
										: `이미지: ${asset?.name ?? item.id}`}
								</li>
							);
						})}
					</ul>
				) : (
					<p className="insp-hint">워터마크 없음</p>
				)}
			</div>
		</details>
	);
}
