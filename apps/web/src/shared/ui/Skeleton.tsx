// The skeleton (glossary 스켈레톤, #2619): the shape of content that an area waits for the first time. A screen reader
// reads the words (`role="status"`); the shapes are not read. A small place (a button, one status line) takes
// `LoaderIcon spinning` before its words instead.
import type { ReactNode } from "react";
import s from "./Skeleton.module.css";

const keys = (count: number) => Array.from({ length: count }, (_, i) => i);

export function Skeleton({
	label,
	children,
	className,
	testId = "skeleton",
}: {
	/** What the area waits for, in words. */
	label: string;
	/** The shapes: the parts below. */
	children: ReactNode;
	/** The room round the shapes; the area's own. */
	className?: string;
	testId?: string;
}) {
	return (
		<div
			role="status"
			className={className ? `${s.root} ${className}` : s.root}
			data-testid={testId}
		>
			<span className={s.words}>{label}</span>
			<div className={s.shapes} aria-hidden="true">
				{children}
			</div>
		</div>
	);
}

export function SkeletonLine({ width = "100%" }: { width?: string }) {
	return <span className={`${s.bone} ${s.line}`} style={{ width }} />;
}

export function SkeletonBlock({
	height,
	width = "100%",
	end = false,
}: {
	height: number;
	width?: string;
	/** At the end of the line, as a person's own message in a conversation. */
	end?: boolean;
}) {
	return (
		<span
			className={end ? `${s.bone} ${s.end}` : s.bone}
			style={{ width, height }}
		/>
	);
}

/** A 9:16 picture. */
export function SkeletonPoster({ width = "100%" }: { width?: string }) {
	return <span className={`${s.bone} ${s.poster}`} style={{ width }} />;
}

/** Shapes beside each other, sharing the width. */
export function SkeletonAcross({ children }: { children: ReactNode }) {
	return <span className={s.across}>{children}</span>;
}

/** A list's rows: two lines each, after a small 9:16 picture when the rows have one. */
export function SkeletonRows({
	count = 3,
	picture = false,
}: {
	count?: number;
	picture?: boolean;
}) {
	return keys(count).map((n) => (
		<span key={n} className={s.row}>
			{picture ? <SkeletonPoster width="32px" /> : null}
			<span className={s.lines}>
				<SkeletonLine width="70%" />
				<SkeletonLine width="40%" />
			</span>
		</span>
	));
}

/** A wall of cards: a 9:16 picture and its name. `min` is the narrowest card, as the wall's own grid has it. */
export function SkeletonCards({
	count = 6,
	min = 150,
}: {
	count?: number;
	min?: number;
}) {
	return (
		<span
			className={s.cards}
			style={{
				gridTemplateColumns: `repeat(auto-fill, minmax(${min}px, 1fr))`,
			}}
		>
			{keys(count).map((n) => (
				<span key={n} className={s.card}>
					<SkeletonPoster />
					<SkeletonLine width="70%" />
				</span>
			))}
		</span>
	);
}

/** The wait for one video's screen: the 9:16 preview with the tracks under it, in the middle of the room given. */
export function SkeletonScreen({ label }: { label: string }) {
	return (
		<Skeleton label={label} className={s.screen}>
			<SkeletonPoster width="min(240px, 60vw, 22dvh)" />
			<SkeletonBlock height={32} />
			<SkeletonBlock height={32} />
		</Skeleton>
	);
}
