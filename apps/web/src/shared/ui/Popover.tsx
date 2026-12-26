// A button that opens a small, non-modal dialog under it. Base UI owns popup focus, dismissal and positioning; `float`
// keeps the established toolbar contract that scrolling the surrounding workspace closes the popup.

import { Popover as BasePopover } from "@base-ui/react/popover";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { useWorkspacePaneVisible } from "../lib/workspace-pane.ts";
import { thickGlass } from "./glass.ts";
import { popupLayer } from "./popup-layer.ts";

/** The gap between the button and the panel, and the panel's least distance from the window's edge (px). */
const GAP = 6;
const EDGE = 8;

export interface PopoverProps {
	/** The button's face (an icon, or words). */
	face: ReactNode;
	label: string;
	className?: string;
	align?: "start" | "end";
	/** Position the panel against the window (inside a scrolling box). */
	float?: boolean;
	/** The panel is glass (over a conversation). */
	glass?: boolean;
	"data-testid"?: string;
	/** A sign on the button only (a CapCut draft project's refused value, #1534); it still opens. */
	"aria-disabled"?: true;
	title?: string;
	"data-draft-refused"?: string;
	children: (close: () => void) => ReactNode;
}

export function Popover({
	face,
	label,
	className,
	align = "end",
	float = false,
	glass = false,
	children,
	...rest
}: PopoverProps) {
	const [open, setOpen] = useState(false);
	const visible = useWorkspacePaneVisible();
	const id = useId();
	const root = useRef<HTMLDivElement>(null);
	const button = useRef<HTMLButtonElement>(null);
	const close = () => setOpen(false);

	useEffect(() => {
		if (!visible) {
			setOpen(false);
			return;
		}
		if (!open || !float) return;
		const onScroll = (e: Event) => {
			const target = e.target;
			// Keep a popup-local scroll from dismissing the anchored panel.
			if (
				(target instanceof Node && root.current?.contains(target)) ||
				(target instanceof Element && target.closest(".popover"))
			)
				return;
			setOpen(false);
		};
		window.addEventListener("scroll", onScroll, true);
		return () => window.removeEventListener("scroll", onScroll, true);
	}, [float, open, visible]);

	// Native dialogs occupy the top layer. Keeping the portal inside the nearest shell lets the popup share that layer,
	// while the workspace root escapes timeline and panel overflow without losing its theme or stacking context.
	const portalContainer = popupLayer(button.current);

	return (
		<div className="popover-root" ref={root}>
			<BasePopover.Root
				open={open && visible}
				onOpenChange={(next) => setOpen(next)}
				modal={false}
			>
				<BasePopover.Trigger
					ref={button}
					type="button"
					className={className ?? "chrome-button"}
					aria-label={label}
					title={rest.title ?? label}
					aria-disabled={rest["aria-disabled"]}
					data-draft-refused={rest["data-draft-refused"]}
					aria-haspopup="dialog"
					aria-expanded={open && visible}
					aria-controls={open && visible ? id : undefined}
					data-testid={rest["data-testid"]}
				>
					{face}
				</BasePopover.Trigger>
				<BasePopover.Portal container={portalContainer}>
					<BasePopover.Positioner
						className="popover-positioner"
						side="bottom"
						align={align}
						sideOffset={GAP}
						collisionPadding={EDGE}
					>
						<BasePopover.Popup
							id={id}
							className={glass ? `popover ${thickGlass}` : "popover"}
							aria-label={label}
							// no finalFocus: with one, the closing panel takes the focus back even from the field pressed since
							initialFocus
						>
							{children(close)}
						</BasePopover.Popup>
					</BasePopover.Positioner>
				</BasePopover.Portal>
			</BasePopover.Root>
		</div>
	);
}
