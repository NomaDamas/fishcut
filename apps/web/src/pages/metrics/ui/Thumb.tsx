import { useState } from "react";

/** A video's picture in a graph or the calendar. Decoration: without one, or one that does not load, the box stays empty. */
export function Thumb({
	picture,
	className,
}: {
	picture?: string;
	className?: string;
}) {
	const [failed, setFailed] = useState<string | null>(null);
	return (
		<span aria-hidden="true" className={className}>
			{picture && failed !== picture ? (
				<img
					src={picture}
					alt=""
					loading="lazy"
					decoding="async"
					onError={() => setFailed(picture)}
				/>
			) : null}
		</span>
	);
}
