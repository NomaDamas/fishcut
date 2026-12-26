// Small pictures for the timeline's frame previews (item a of #878): one frame of a video
// file at a time, or an image file, drawn into a JPEG data URL a lane tall. Kept per (url, time) for the page's
// life. Video frames come from one hidden <video> per file, seeked one request after another, and only one file
// is read at a time, so the previews never compete with the preview canvas for the decoder. A file the browser
// cannot open gives no picture (the clip keeps its colour); nothing is thrown at the caller.

import { decodeRasterImage } from "@fishcut/core/compositor";

const HEIGHT = 72;
const QUALITY = 0.72;

const pictures = new Map<string, Promise<string | null>>();
let queue: Promise<unknown> = Promise.resolve();

/** A job that hangs (a file that never loads or seeks) gives up, so the jobs after it still run. */
const JOB_TIMEOUT_MS = 8000;

/** Runs `job` after every earlier job, so one file is decoded at a time. */
function serial<T>(job: () => Promise<T>): Promise<T> {
	const timed = () =>
		Promise.race([
			job(),
			new Promise<T>((_, reject) =>
				setTimeout(() => reject(new Error("timeout")), JOB_TIMEOUT_MS),
			),
		]);
	const next = queue.then(timed, timed);
	queue = next.catch(() => undefined);
	return next;
}

function draw(
	source: CanvasImageSource,
	width: number,
	height: number,
): string | null {
	if (!width || !height) return null;
	const canvas = document.createElement("canvas");
	canvas.height = HEIGHT;
	canvas.width = Math.max(1, Math.round((width / height) * HEIGHT));
	const g = canvas.getContext("2d");
	if (!g) return null;
	g.drawImage(source, 0, 0, canvas.width, canvas.height);
	return canvas.toDataURL("image/jpeg", QUALITY);
}

async function imagePicture(
	url: string,
	preserveBt709PngCodes: boolean,
): Promise<string | null> {
	const res = await fetch(url, { credentials: "same-origin" });
	if (!res.ok) return null;
	const bitmap = await decodeRasterImage(
		await res.blob(),
		preserveBt709PngCodes,
		(input, options) => createImageBitmap(input, options),
	);
	try {
		return draw(bitmap, bitmap.width, bitmap.height);
	} finally {
		bitmap.close();
	}
}

/** One element per file; a file that does not open stays rejected, so it is not tried again. */
const videos = new Map<string, Promise<HTMLVideoElement>>();

function videoFor(url: string): Promise<HTMLVideoElement> {
	let el = videos.get(url);
	if (!el) {
		el = new Promise((resolve, reject) => {
			const v = document.createElement("video");
			v.muted = true;
			v.preload = "auto";
			v.playsInline = true;
			v.onloadeddata = () => resolve(v);
			v.onerror = () => reject(new Error(`video ${url}`));
			v.src = url;
		});
		videos.set(url, el);
	}
	return el;
}

async function videoPicture(
	url: string,
	seconds: number,
): Promise<string | null> {
	const el = await videoFor(url);
	const t = Math.min(Math.max(0, seconds), Math.max(0, el.duration - 0.05));
	if (Math.abs(el.currentTime - t) > 0.001)
		await new Promise<void>((resolve, reject) => {
			el.onseeked = () => resolve();
			el.onerror = () => reject(new Error(`seek ${url}`));
			el.currentTime = t;
		});
	return draw(el, el.videoWidth, el.videoHeight);
}

/** Times are kept to a quarter second, so zooming does not ask for a new picture per pixel. */
export const THUMB_STEP_S = 0.25;

/**
 * The picture of `url` (a video at `seconds`, or an image), or null when it cannot be drawn. Repeated calls
 * share one result.
 */
export function thumbnail(
	url: string,
	kind: "video" | "image",
	seconds = 0,
	preserveBt709PngCodes = false,
): Promise<string | null> {
	const t =
		kind === "image" ? 0 : Math.round(seconds / THUMB_STEP_S) * THUMB_STEP_S;
	const key = `${kind}|${url}|${t}|${kind === "image" && preserveBt709PngCodes}`;
	let picture = pictures.get(key);
	if (!picture) {
		picture = serial(() =>
			kind === "image"
				? imagePicture(url, preserveBt709PngCodes)
				: videoPicture(url, t),
		).catch(() => null);
		pictures.set(key, picture);
	}
	return picture;
}
