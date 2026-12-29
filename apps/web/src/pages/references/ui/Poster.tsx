// The 9:16 face of a card: the post's picture, or a writing's words. The picture opens the original outside the app; the
// bookmark keeps it, and the one button of the card comes up when the card is pointed at or has the focus. It is always
// there for a screen reader and the keyboard.
import type { DiscoveryPreview } from "@fishcut/core/discovery";
import { useRef, useState } from "react";
import { useAskOnScreen } from "@/entities/reference";
import { BookmarkIcon, BookmarkSolidIcon, Button } from "@/shared/ui";
import s from "./references.module.css";

export interface KeepButton {
	saved: boolean;
	/** False for one that is in 보관함 because a video was made from it. */
	removable: boolean;
	busy: boolean;
	/** Why it cannot be pressed for now, said in its hint: its name stays what a press would do. */
	why?: string | undefined;
	onToggle(): void;
}

export interface PosterProps {
	id: string;
	/** Empty or null: there is no page to open. */
	url: string | null;
	creator: string | null;
	title: string | null;
	preview?: DiscoveryPreview | undefined;
	/** A writing shows its words where a video has its picture. */
	writing: boolean;
	keep?: KeepButton | undefined;
	action?: { label: string; hint?: string; onPress(): void } | undefined;
	/** Asks for the picture of a card that has none, once it is on screen. */
	onSeen?: (() => void) | null | undefined;
}

const KEPT_BY_VIDEO = "이걸로 만든 영상이 있어 보관함에 남습니다";

export function Poster({
	id,
	url,
	creator,
	title,
	preview,
	writing,
	keep,
	action,
	onSeen,
}: PosterProps) {
	const face = useRef<HTMLDivElement>(null);
	useAskOnScreen(face, onSeen, id);
	// the address that failed, so a card that gets another picture later is tried again
	const [failed, setFailed] = useState<string | null>(null);
	const shown = preview && failed !== preview.url ? preview : undefined;
	const content = writing ? (
		<span className={s.writing}>
			<strong>{creator}</strong>
			<span>{title}</span>
		</span>
	) : !shown ? (
		<span className={s.noPicture}>미리보기 없음</span>
	) : shown.kind === "video" ? (
		<video
			src={`${shown.url}#t=0.1`}
			data-testid="card-picture"
			preload="metadata"
			muted
			playsInline
			tabIndex={-1}
			aria-hidden="true"
			onError={() => setFailed(shown.url)}
		/>
	) : (
		<img
			src={shown.url}
			alt=""
			data-testid="card-picture"
			loading="lazy"
			referrerPolicy="no-referrer"
			onError={() => setFailed(shown.url)}
		/>
	);
	const what = [creator, title?.slice(0, 60)].filter(Boolean).join(", ");
	const keepTaken = !!keep && (keep.busy || (keep.saved && !keep.removable));
	const keepWords = !keep?.saved
		? "보관함에 담기"
		: keep.removable
			? "보관함에서 빼기"
			: KEPT_BY_VIDEO;
	return (
		<div className={s.poster} ref={face}>
			{url ? (
				<a
					className={s.original}
					href={url}
					target="_blank"
					rel="noopener noreferrer"
					aria-label={`원본 보기: ${what}`}
				>
					{content}
				</a>
			) : (
				<span className={s.original}>{content}</span>
			)}
			{keep && (
				<button
					type="button"
					className={s.keep}
					data-testid="card-keep"
					aria-label={keepWords}
					title={keep.why ?? keepWords}
					// its name says which way a press goes; taken, it stays in the focus order
					aria-disabled={keepTaken || undefined}
					onClick={keepTaken ? undefined : keep.onToggle}
				>
					{keep.saved ? <BookmarkSolidIcon /> : <BookmarkIcon />}
				</button>
			)}
			{action && (
				<Button
					variant="primary"
					className={s.act}
					data-testid="card-action"
					title={action.hint}
					onClick={action.onPress}
				>
					{action.label}
				</Button>
			)}
		</div>
	);
}
