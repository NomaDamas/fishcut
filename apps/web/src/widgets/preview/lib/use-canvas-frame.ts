// The canvas element's box inside the preview area, for the layers laid exactly on the picture: the pointer surface
// (CanvasOverlay) and the 미리보기 격자 (PreviewOverlays).
import { type RefObject, useLayoutEffect, useState } from "react";

/** The canvas element's box inside the preview area, in CSS px (a layer with it sits exactly on the picture). */
export function useCanvasFrame(canvasRef: RefObject<HTMLCanvasElement | null>) {
	const [frame, setFrame] = useState({ left: 0, top: 0, width: 0, height: 0 });
	useLayoutEffect(() => {
		const canvas = canvasRef.current;
		if (!canvas) return;
		const read = () =>
			setFrame((f) => {
				const next = {
					left: canvas.offsetLeft,
					top: canvas.offsetTop,
					width: canvas.clientWidth,
					height: canvas.clientHeight,
				};
				return f.left === next.left &&
					f.top === next.top &&
					f.width === next.width &&
					f.height === next.height
					? f
					: next;
			});
		const observer = new ResizeObserver(read);
		observer.observe(canvas);
		if (canvas.parentElement) observer.observe(canvas.parentElement);
		read();
		return () => observer.disconnect();
	}, [canvasRef]);
	return frame;
}
