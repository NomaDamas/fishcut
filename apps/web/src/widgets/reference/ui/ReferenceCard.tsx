// The chosen reference as the 레퍼런스 panel shows it (#2543): its first picture, standing still, with its title, channel,
// length and the way to the page it came from. It is watched beside the preview (같이 보기), never here. The picture is the
// project's own file, read by the daemon. The title and the channel are a stranger's words: drawn as text.
import type { Asset } from "@fishcut/core/document";
import { sourceLine } from "@fishcut/core/templates";
import { useState } from "react";
import { webAddress } from "@/entities/project";
import { daemon } from "@/shared/api";
import { lengthLabel } from "@/shared/lib";
import { AnalysisIcon } from "@/shared/ui";
import { lengthOf } from "../lib/analysis-view.ts";
import { referenceRatio } from "./Beside.tsx";
import s from "./ReferenceCard.module.css";

export function ReferenceCard({
	projectId,
	asset,
}: {
	projectId: string;
	asset: Asset;
}) {
	const [unread, setUnread] = useState(false);
	const { title, channel, uploader, source_url } = asset.props;
	const link =
		typeof source_url === "string" ? webAddress(source_url) : undefined;
	const who =
		sourceLine(channel) ??
		sourceLine(uploader) ??
		(source_url === undefined ? "파일로 넣은 영상" : undefined);
	const length = lengthLabel((lengthOf(asset) ?? 0) / 1e6);
	return (
		<div
			className={s.card}
			data-testid="reference-card"
			data-reference-id={asset.id}
		>
			<span className={s.picture} aria-hidden="true">
				{unread ? (
					<AnalysisIcon size={20} />
				) : (
					<video
						src={`${daemon.mediaUrl(projectId, asset.id)}#t=0.1`}
						style={{ aspectRatio: referenceRatio(asset) }}
						preload="metadata"
						muted
						playsInline
						tabIndex={-1}
						data-testid="reference-picture"
						onError={() => setUnread(true)}
					/>
				)}
			</span>
			<div className={s.facts}>
				<b data-testid="reference-title">
					{sourceLine(title) ?? asset.name ?? asset.id}
				</b>
				{who ? <span data-testid="reference-channel">{who}</span> : null}
				{length ? <span>{length}</span> : null}
				{link ? (
					<a
						href={link}
						target="_blank"
						rel="noopener noreferrer"
						data-testid="reference-link"
					>
						원본 열기
					</a>
				) : null}
			</div>
		</div>
	);
}
