// Number arguments of the capcut edit commands. A bare number is refused where the unit is ambiguous: the unofficial
// CapCut command lines take seconds in one command and microseconds in the next, and a wrong guess silently moves a
// 조각 a million times too far. Here every time says its unit.
import { fpsToFraction } from "@fishcut/core/capcut/mapping";
import { capcutFailure, capcutUsage } from "../client.ts";

const TIME = /^(-?\d+)(?:\.(\d+))?(us|ms|s)$/;

/** `1.5s`, `1500ms`, `1500000us` -> integer microseconds. A bare number or another unit is refused. */
export function parseTime(input: string, flag: string): number {
	const m = TIME.exec(input.trim());
	if (!m)
		throw capcutFailure(
			"usage",
			`${flag} takes a time with a unit (1.5s, 1500ms or 1500000us), not "${input}"`,
		);
	const places = m[3] === "s" ? 6 : m[3] === "ms" ? 3 : 0;
	const fraction = (m[2] ?? "").replace(/0+$/, "");
	// Shift the decimal point in the text so a fractional microsecond cannot round into a valid integer.
	const us = Number(m[1] + fraction.padEnd(places, "0"));
	if (fraction.length > places || !Number.isSafeInteger(us))
		throw capcutFailure(
			"usage",
			`${flag} "${input}" is not a whole number of microseconds`,
		);
	return us;
}

/** `2`, `2x` -> 2. */
export function parseSpeed(input: string, flag: string): number {
	const m = /^(\d+(?:\.\d+)?)x?$/.exec(input.trim());
	if (!m)
		throw capcutFailure(
			"usage",
			`${flag} takes a factor like 2 or 0.5x, not "${input}"`,
		);
	return Number(m[1]);
}

/** `0.5` (linear gain, 1 = unchanged), `50%` (CapCut's own scale) or `-6db`. */
export function parseVolume(input: string, flag: string): number {
	const s = input.trim().toLowerCase();
	let m = /^(\d+(?:\.\d+)?)%$/.exec(s);
	if (m) return Number(m[1]) / 100;
	m = /^(-?\d+(?:\.\d+)?)db$/.exec(s);
	if (m) return 10 ** (Number(m[1]) / 20);
	m = /^(\d+(?:\.\d+)?)$/.exec(s);
	if (m) return Number(m[1]);
	throw capcutFailure(
		"usage",
		`${flag} takes a gain (0.5), a percent (50%) or decibels (-6db), not "${input}"`,
	);
}

/** A plain decimal number. */
export function parseNumber(input: string, flag: string): number {
	const n = Number(input);
	if (input.trim() === "" || !Number.isFinite(n))
		throw capcutFailure("usage", `${flag} takes a number, not "${input}"`);
	return n;
}

/** `0.5` or `50%` -> 0.5. */
export function parseFraction(input: string, flag: string): number {
	const s = input.trim();
	if (s.endsWith("%")) return parseNumber(s.slice(0, -1), flag) / 100;
	return parseNumber(s, flag);
}

export function parseOnOff(input: string, flag: string): boolean {
	const s = input.trim().toLowerCase();
	if (s === "on" || s === "true") return true;
	if (s === "off" || s === "false") return false;
	throw capcutFailure("usage", `${flag} takes on or off, not "${input}"`);
}

/** `1080x1920` -> [1080, 1920]. */
export function parseSize(input: string, flag: string): [number, number] {
	const m = /^(\d+)x(\d+)$/.exec(input.trim().toLowerCase());
	if (!m)
		throw capcutFailure(
			"usage",
			`${flag} takes WIDTHxHEIGHT like 1080x1920, not "${input}"`,
		);
	return [Number(m[1]), Number(m[2])];
}

/** A frame rate as the core document holds it (NTSC rates are fractions). */
export function parseFps(input: string, flag: string): [number, number] {
	const n = parseNumber(input, flag);
	if (n <= 0 || n > 240)
		throw capcutFailure("usage", `${flag} must be above 0 and at most 240`);
	// the codec's rule, so a typed rate reads like a draft's: 23.98 and 23.976 are both 24000/1001
	const f = fpsToFraction(n);
	if (!f)
		throw capcutFailure("usage", `${flag} is not a frame rate: "${input}"`);
	return [f.num, f.den];
}

/** Microseconds as seconds for a person: 1500000 -> "1.5s". */
export function formatTime(us: number): string {
	const digits = String(Math.abs(us)).padStart(7, "0");
	const fraction = digits.slice(-6).replace(/0+$/, "");
	return `${us < 0 ? "-" : ""}${digits.slice(0, -6)}${fraction ? `.${fraction}` : ""}s`;
}

/** A flag's value that must be given and not empty. */
export function required(v: string | undefined, flag: string): string {
	if (v === undefined || v === "") capcutUsage(`${flag} is required`);
	return v;
}

/** A flag's value, parsed when it is given. */
export const opt = <T>(
	s: string | undefined,
	flag: string,
	f: (input: string, flag: string) => T,
): T | undefined => (s === undefined ? undefined : f(s, flag));

/** A flag's value, required, then parsed. */
export const need = <T>(
	s: string | undefined,
	flag: string,
	f: (input: string, flag: string) => T,
): T => f(required(s, flag), flag);
