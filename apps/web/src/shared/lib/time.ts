// Time display. Document times are integer microseconds; the screen shows mm:ss.cc and frame numbers.

import { type Fps, frameAtUs } from "@fishcut/core/planner";

export const US_PER_SECOND = 1_000_000;

/** `mm:ss.cc` (centiseconds), e.g. 83_456_000 -> "01:23.45". Negative times clamp to 0. */
export function formatTime(us: number): string {
	const cs = Math.floor(Math.max(0, us) / 10_000);
	return `${two(Math.floor(cs / 6000))}:${two(Math.floor((cs % 6000) / 100))}.${two(cs % 100)}`;
}

/** Seconds with up to three decimals, e.g. 1_500_000 -> "1.5s". */
export function formatSeconds(us: number): string {
	return `${Number((us / US_PER_SECOND).toFixed(3))}s`;
}

/** The nominal frame field counts to 30 at 30000/1001 fps. */
function frameTimecode(frames: number, fps: Fps): string {
	const base = Math.max(1, Math.round(fps.num / fps.den));
	const ff = frames % base;
	const total = Math.floor(frames / base);
	return `${two(Math.floor(total / 3600))}:${two(Math.floor(total / 60) % 60)}:${two(total % 60)}:${two(ff)}`;
}

/** The frame containing this position, using the same whole-µs boundaries as playback. */
export function timecodeOf(us: number, fps: Fps): string {
	return frameTimecode(frameAtUs(Math.max(0, Math.floor(us)), fps), fps);
}

/** A displayed length is rounded to the nearest frame, for both segments and the whole timeline. */
export function durationTimecode(us: number, fps: Fps): string {
	return frameTimecode(
		Math.round((Math.max(0, us) * fps.num) / (US_PER_SECOND * fps.den)),
		fps,
	);
}

/** The time of day as the screen says it: "오후 02:32". */
export const clockText = (iso: string): string =>
	new Date(iso).toLocaleTimeString("ko-KR", {
		hour: "2-digit",
		minute: "2-digit",
	});
/** The day and the time of day: "11. 23. 오후 02:32". */
export const dayClockText = (iso: string): string =>
	new Date(iso).toLocaleString("ko-KR", {
		month: "numeric",
		day: "numeric",
		hour: "2-digit",
		minute: "2-digit",
	});

/** At least two digits: 7 -> "07". */
export const two = (n: number) => String(n).padStart(2, "0");
const sameDay = (a: Date, b: Date) =>
	a.getFullYear() === b.getFullYear() &&
	a.getMonth() === b.getMonth() &&
	a.getDate() === b.getDate();

/**
 * When a project was last opened, as the line under its card on 모든 영상 (#1733): "오늘 14:32", "어제 14:32", "11월 23일
 * 14:32" in this year, "2025. 11. 23." before. Local time, 24 hours. Null when the daemon sent no time or a broken one.
 */
export function lastOpenedLabel(
	iso: string | undefined,
	now: Date = new Date(),
): string | null {
	if (!iso) return null;
	const at = new Date(iso);
	if (Number.isNaN(at.getTime())) return null;
	const clock = `${two(at.getHours())}:${two(at.getMinutes())}`;
	if (sameDay(at, now)) return `오늘 ${clock}`;
	const yesterday = new Date(
		now.getFullYear(),
		now.getMonth(),
		now.getDate() - 1,
	);
	if (sameDay(at, yesterday)) return `어제 ${clock}`;
	if (at.getFullYear() === now.getFullYear())
		return `${at.getMonth() + 1}월 ${at.getDate()}일 ${clock}`;
	return `${at.getFullYear()}. ${at.getMonth() + 1}. ${at.getDate()}.`;
}

/** A place or a length in minutes and seconds, as a phone's player writes it: 83_456_000 -> "1:23". */
export function minuteText(us: number): string {
	const total = Math.floor(Math.max(0, us) / US_PER_SECOND);
	return `${Math.floor(total / 60)}:${two(total % 60)}`;
}

/** A video's length as people say it: "13초", "1분 5초". */
export function lengthLabel(seconds: number): string | null {
	if (!Number.isFinite(seconds) || seconds <= 0) return null;
	const total = Math.max(1, Math.round(seconds));
	const minutes = Math.floor(total / 60);
	const rest = total % 60;
	return [minutes && `${minutes}분`, (rest || !minutes) && `${rest}초`]
		.filter(Boolean)
		.join(" ");
}

/**
 * How long ago something happened, for a line that has little room (#2520): "방금", "18분 전", "3시간 전", "어제", "12월
 * 17일", "2025. 11. 23.". A time a little ahead of this device's clock (the Mac's is not the phone's) is "방금". Null when
 * there is no time or a broken one.
 */
export function agoText(
	iso: string | undefined,
	now: Date = new Date(),
): string | null {
	if (!iso) return null;
	const at = new Date(iso);
	if (Number.isNaN(at.getTime())) return null;
	const minutes = Math.floor((now.getTime() - at.getTime()) / 60_000);
	if (minutes < 1) return "방금";
	if (minutes < 60) return `${minutes}분 전`;
	const hours = Math.floor(minutes / 60);
	// a night's work is hours old at 1 in the morning, not "어제"
	if (hours < 12 || sameDay(at, now)) return `${hours}시간 전`;
	const yesterday = new Date(
		now.getFullYear(),
		now.getMonth(),
		now.getDate() - 1,
	);
	if (sameDay(at, yesterday)) return "어제";
	if (at.getFullYear() === now.getFullYear())
		return `${at.getMonth() + 1}월 ${at.getDate()}일`;
	return `${at.getFullYear()}. ${at.getMonth() + 1}. ${at.getDate()}.`;
}
