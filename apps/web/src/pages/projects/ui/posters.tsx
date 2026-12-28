// 9:16 posters of the start window's projects (.mac-poster, #770). A project without a render shows its frame's poster
// (`FramePoster`, entities/template-card) or, with no frame, the blueprint cover: its name over the frame outline.
// A project's card shows its 프로젝트 포스터 (#1957) once the daemon has drawn it: one real frame of the document, made
// by the export's renderer (apps/server/src/project-posters.ts). Until then, and when there is none, it shows the
// frame poster or the blueprint cover above. The frame's name is not drawn on any of them: a project card names its
// frame in the line under the poster (`FrameName`, #2021, #2047), so the picture is never covered and the name does not move
// when the picture arrives. Only a template card's poster (the start window's grid) still carries its badge inside.
import { findFrame } from "@fishcut/core/templates";
import { type Ref, useCallback, useEffect, useState } from "react";
import { FramePoster } from "@/entities/template-card";
import type { ProjectSummary } from "@/shared/api";
import { requestPoster } from "../model/poster-cache.ts";

/** The blueprint cover: a name over the frame outline (the empty document; a frame project shows its frame). */
export function BlueprintPoster({
	name,
	ref,
}: {
	name: string;
	ref?: Ref<HTMLSpanElement>;
}) {
	return (
		<span ref={ref} className="mac-poster blueprint-poster" aria-hidden="true">
			<span className="blueprint-frame" />
			<span className="blueprint-name">{name}</span>
		</span>
	);
}

/** How far outside the view a card starts asking for its poster, so a scroll finds it drawn. */
const POSTER_VIEW_MARGIN = "200px";
/** The nearest ancestor that scrolls (the page's content card): the view a card's margin is measured in. */
function scrollRoot(el: Element): Element | null {
	for (let p = el.parentElement; p; p = p.parentElement) {
		if (["auto", "scroll", "overlay"].includes(getComputedStyle(p).overflowY))
			return p;
	}
	return null;
}

interface PosterObserverGroup {
	readonly observer: IntersectionObserver;
	readonly targets: Map<Element, () => void>;
}

/** One observer per scrolling card area, instead of one observer for every project card. */
const posterObservers = new Map<Element | null, PosterObserverGroup>();

function observePoster(el: HTMLSpanElement, onVisible: () => void): () => void {
	const root = scrollRoot(el);
	let group = posterObservers.get(root);
	if (!group) {
		const targets = new Map<Element, () => void>();
		const observer = new IntersectionObserver(
			(entries) => {
				for (const entry of entries) {
					if (!entry.isIntersecting) continue;
					const callback = targets.get(entry.target);
					if (!callback) continue;
					targets.delete(entry.target);
					observer.unobserve(entry.target);
					callback();
				}
				if (targets.size === 0) {
					observer.disconnect();
					if (posterObservers.get(root)?.observer === observer)
						posterObservers.delete(root);
				}
			},
			{ root, rootMargin: POSTER_VIEW_MARGIN },
		);
		group = { observer, targets };
		posterObservers.set(root, group);
	}
	group.targets.set(el, onVisible);
	group.observer.observe(el);
	return () => {
		group?.targets.delete(el);
		group?.observer.unobserve(el);
		if (group?.targets.size === 0) {
			group.observer.disconnect();
			if (posterObservers.get(root) === group) posterObservers.delete(root);
		}
	};
}

/**
 * The picture of the project's 프로젝트 포스터 as an object URL, or null while there is none (not asked yet, being drawn,
 * nothing to show, an older daemon). It is asked for once the element `ref` points at comes within POSTER_VIEW_MARGIN of
 * its scrolling container's view, and asked again after every edit (`url` changes); the picture shown stays until a newer
 * one replaces it, or the daemon says the document has nothing to show.
 */
function useRenderedPoster(url: string | undefined): {
	ref: (el: HTMLSpanElement | null) => (() => void) | undefined;
	src: string | null;
} {
	const [seen, setSeen] = useState(false);
	const [src, setSrc] = useState<string | null>(null);
	// React 19 calls the returned cleanup when the element goes. Cards in one
	// scrolling area share a single IntersectionObserver.
	const ref = useCallback(
		(el: HTMLSpanElement | null) => {
			if (!el || seen || !url) return undefined;
			if (typeof IntersectionObserver === "undefined") {
				setSeen(true);
				return undefined;
			}
			return observePoster(el, () => setSeen(true));
		},
		[seen, url],
	);
	useEffect(() => {
		if (!url || !seen) return;
		const abort = new AbortController();
		const request = requestPoster(url);
		void request.promise.then(
			(answer) => {
				if (abort.signal.aborted) return;
				if (answer.state === "ready") setSrc(answer.src);
				else if (answer.state === "none") setSrc(null);
			},
			() => {
				// the daemon is gone, refused, or the card left: the card keeps the poster it shows
			},
		);
		return () => {
			abort.abort();
			request.release();
		};
	}, [url, seen]);
	return { ref, src };
}

/** The 프로젝트 포스터 itself: the daemon's JPEG of one real frame, the whole frame shown (a wide video sits in the
 *  middle of the 9:16 card). Nothing is drawn over it. */
function RenderedPoster({ src }: { src: string }) {
	return (
		<span
			className="mac-poster style-poster rendered-poster"
			aria-hidden="true"
		>
			<img src={src} alt="" decoding="async" style={{ objectFit: "contain" }} />
		</span>
	);
}

/**
 * A project's poster: one real frame of its document once the daemon has drawn it (#1957); until then, and when
 * there is none (an empty document, a blank frame, an older daemon), its frame with its own title (#1012), else the
 * blueprint cover. The frame's name is `FrameName`'s, in the line under the poster.
 */
export function ProjectPoster({ project }: { project: ProjectSummary }) {
	const frame = project.frame ? findFrame(project.frame) : undefined;
	const { ref, src } = useRenderedPoster(project.poster_url);
	if (src) return <RenderedPoster src={src} />;
	return frame ? (
		<FramePoster
			ref={ref}
			frame={frame}
			title={project.title ?? [project.name, ""]}
		/>
	) : (
		<BlueprintPoster ref={ref} name={project.name} />
	);
}

/** The picture of one 영상 버전 (#2205): CapCut's cover or the daemon's drawing; until then, and without one, the draft's name. */
export function VersionPoster({ url, name }: { url: string; name: string }) {
	const { ref, src } = useRenderedPoster(url);
	return src ? (
		<RenderedPoster src={src} />
	) : (
		<BlueprintPoster ref={ref} name={name} />
	);
}

/** The name of the project's 화면 틀 ("레터박스"), or undefined for a project with no frame (an empty document). */
export function frameName(project: ProjectSummary): string | undefined {
	return project.frame ? findFrame(project.frame)?.label : undefined;
}

/**
 * The 틀 이름 on a project's card (#2021, plain text since #2047): quiet text in the line under the poster, before the
 * last-opened time on 모든 영상 and under the name on the home's continue row. It is in the same place whichever poster
 * the card shows (frame poster, the daemon's picture, blueprint cover) and never over the picture. It is hidden from
 * assistive technology like the poster it used to sit on, so the card's accessible name stays the project's name (and
 * time). The caller shows it only for a `frameName`, so a card with no frame has no empty line.
 */
export function FrameName({ name }: { name: string }) {
	return (
		<span className="frame-name" aria-hidden="true">
			{name}
		</span>
	);
}
