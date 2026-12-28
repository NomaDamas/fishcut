import { useState } from "react";

/**
 * A post's picture in its 9:16 frame (glossary 게시물 그림, #2197). Decoration beside the title, so it has no words of its
 * own; a post without one, or one that does not load, says so.
 */
export function PostPicture({ picture }: { picture?: string }) {
	const [failed, setFailed] = useState<string | null>(null);
	return (
		<span className="metrics-picture">
			{picture && failed !== picture ? (
				<img
					src={picture}
					alt=""
					loading="lazy"
					decoding="async"
					onError={() => setFailed(picture)}
				/>
			) : (
				<small>그림 없음</small>
			)}
		</span>
	);
}
