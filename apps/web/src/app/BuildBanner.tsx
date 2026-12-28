import { useEffect, useState } from "react";
import { type DaemonBuild, onPresence } from "@/shared/api";
import {
	type BuildBannerText,
	buildBanner,
	holdsInput,
	pageUpdate,
	webBuild,
} from "@/shared/lib";
import { Button, CloseIcon } from "@/shared/ui";

declare global {
	interface Window {
		/** fishcut.app's main asks before it restarts the daemon and loads this window again (apps/desktop/main.cjs). */
		fishcutHoldsInput?: () => boolean;
	}
}

/** How often a page that waits for typed text to be sent looks again. */
const LOOK_AGAIN_MS = 3000;

/** How long a reload may take before it is asked for again: asking cancels the page that is on its way. */
const RELOAD_MS = 30_000;

/**
 * Holds the window's presence stream for as long as the page is open (#1014): the daemon counts it, so a CLI does
 * not restart the daemon under this window. The stream's `hello` is the daemon's build. When the daemon came back with a
 * newer build than this page's (an update, #2509), the page loads the new bundle by itself, or says so and waits while
 * the person has typed something. Any other difference gets a banner that says which side is old and what to do.
 */
export function BuildBanner() {
	const [banner, setBanner] = useState<BuildBannerText | null>(null);
	const [closed, setClosed] = useState(false);
	const [update, setUpdate] = useState<(() => void) | null>(null);
	useEffect(() => {
		window.fishcutHoldsInput = holdsInput;
		return () => {
			delete window.fishcutHoldsInput;
		};
	}, []);
	useEffect(() => {
		return onPresence((type, data) => {
			if (type !== "hello") return;
			setUpdate(null);
			try {
				const build = data as DaemonBuild;
				const next = buildBanner(build, webBuild(), !!window.fishcutDesktop);
				const newer = next?.older === "page" ? pageUpdate(build) : undefined;
				if (newer)
					setUpdate(() => () => {
						newer.take();
						location.reload();
					});
				setBanner(next);
			} catch {
				setBanner(null);
			}
		});
	}, []);
	useEffect(() => {
		if (!update) return;
		let asked = Number.NEGATIVE_INFINITY;
		const look = () => {
			if (holdsInput() || performance.now() - asked < RELOAD_MS) return;
			asked = performance.now();
			update();
		};
		look();
		const timer = setInterval(look, LOOK_AGAIN_MS);
		return () => clearInterval(timer);
	}, [update]);
	const shown = banner !== null && !closed;
	// the banner floats over the page's bottom: while it shows, the home screen keeps room below its last controls
	// (만들기, 기존 폴더 열기) so they can always be scrolled clear of it (#1017)
	useEffect(() => {
		const root = document.documentElement;
		if (shown) root.dataset.buildBanner = "shown";
		else delete root.dataset.buildBanner;
		return () => {
			delete root.dataset.buildBanner;
		};
	}, [shown]);
	if (!banner || closed) return null;
	return (
		<div
			className="build-banner"
			role="status"
			data-testid="build-banner"
			data-older={update ? "update" : banner.older}
		>
			<span>
				{update
					? "Fishcut이 업데이트됐습니다. 쓰던 글을 보내거나 지우면 새 화면으로 바뀝니다."
					: banner.text}
			</span>
			{update ? (
				<Button data-testid="build-reload" onClick={update}>
					지금 새로고침
				</Button>
			) : null}
			<button
				type="button"
				className="build-banner-close"
				aria-label="닫기"
				onClick={() => setClosed(true)}
			>
				<CloseIcon />
			</button>
		</div>
	);
}
