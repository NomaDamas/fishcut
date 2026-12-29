// The grid of cards, and what it shows while its first answer is on the way.
import type { ReactNode } from "react";
import { Skeleton, SkeletonCards } from "@/shared/ui";
import s from "./references.module.css";

/** The narrowest card (the grid's own value in references.module.css). */
const MIN_CARD = 160;

export function Wall({ children }: { children: ReactNode }) {
	return <div className={s.wall}>{children}</div>;
}

export function WallWait({
	label,
	count = 12,
}: {
	label: string;
	count?: number;
}) {
	return (
		<Skeleton label={label}>
			<SkeletonCards min={MIN_CARD} count={count} />
		</Skeleton>
	);
}

export function SectionHead({
	title,
	count,
	children,
}: {
	title: ReactNode;
	count?: number | undefined;
	children?: ReactNode;
}) {
	return (
		<div className={s.sectionHead}>
			<h2>{title}</h2>
			{count === undefined ? null : (
				<span className={s.count}>{count.toLocaleString("ko-KR")}개</span>
			)}
			{children}
		</div>
	);
}
