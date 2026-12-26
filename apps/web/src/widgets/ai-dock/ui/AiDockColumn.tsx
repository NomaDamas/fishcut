// The dock as a column beside the page (#2116): it opens and shuts by sliding. The column's width goes between 0 and the
// dock's width, and the dock's own content slides toward the edge and fades; a column that is shut leaves the page
// after its slide (a closed dock reads nothing from the daemon) and is `inert` while it slides. A narrow window has
// no column, only the drawer, which `AiDock` draws as a dialog; the drawer is not a slide.
import { type ReactNode, type RefObject, useRef } from "react";
import { usePresence } from "@/shared/lib";
import { AiDock, type AiDockProps } from "./AiDock.tsx";
import s from "./AiDockColumn.module.css";

export function AiDockColumn({
	className,
	paneRef,
	edge,
	...props
}: AiDockProps & {
	/** The page's own class on the column (where it sits in the page). */
	className?: string;
	/** The column's box, for what sets its width (the editor's splitter). */
	paneRef?: RefObject<HTMLDivElement | null>;
	/** What sits on the column's edge, outside the slide's clip (the splitter). */
	edge?: ReactNode;
}) {
	const { dock } = props;
	const own = useRef<HTMLDivElement>(null);
	const pane = paneRef ?? own;
	const column = !dock.drawer;
	const slide = usePresence(dock.open && column, pane);
	if (!column) return <AiDock {...props} />;
	if (!slide.mounted) return null;
	return (
		<div
			ref={pane}
			className={className ? `${s.column} ${className}` : s.column}
			data-open={slide.shown}
			data-moving={slide.moving}
			inert={!dock.open}
		>
			<div className={s.clip}>
				<AiDock {...props} closing={!dock.open} />
			</div>
			{edge}
		</div>
	);
}
