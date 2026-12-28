// The texts a person sees in a reference, from rea-video's OCR readings (#1488). rea-video's `text_cues` are readings,
// not authored texts: the rows of one block come as separate readings (R1 "now is just the" + "time while"), a block is
// read again as a fragment while it stays (R1 "pretty little baby, I'm" inside the two-row block), and the text printed
// on things in the footage (a desk clock, keyboard keys, book pages, a tumbler logo) is read too (R2: 256 of 269).
// One text 조각 per reading made 67 text tracks on R2 and two tracks of repeated fragments on R1.
//
// groupCaptions turns the readings into the texts a CapCut user would author: it drops a reading that is noise or
// sits in the footage (each with its reason), then joins readings of the same block (same place, same time) into one
// group with its rows top to bottom. Pure: captions and rules in, groups and drops out. The rules (`TextGroupRules`)
// are REMAKE_RULES.text in plan.ts.
import type {
	RecordBox,
	RecordCaption,
} from "../providers/reference/analysis-record.ts";

export interface TextGroupRules {
	/** A reading with fewer letters or digits is noise (`M`, `区`, `K/M`). */
	readonly min_chars: number;
	/** A reading whose letters are under this share of its letters and digits is a number or code (a barcode). */
	readonly min_letter_share: number;
	/** OCR confidence under this is a misreading. */
	readonly min_confidence: number;
	/** A reading on screen this long or shorter was seen in one OCR frame only (rea-video's dense step is 0.1 s). */
	readonly flicker_max_us: number;
	/** A reading tilted this far (degrees) or more lies on a page, a screen or a thing in the footage. */
	readonly max_angle: number;
	/** A box this close (share of the picture) to an edge is cut off by the frame: the text is in the footage. */
	readonly edge: number;
	/** Readings of one block: their times overlap by at least this share of the shorter one. */
	readonly min_time_overlap: number;
	/** The same words read again after at most this gap continue the same text. */
	readonly max_gap_us: number;
	/** Readings of one block: their boxes overlap across by at least this share of the narrower one. */
	readonly min_x_overlap: number;
	/** Readings of one block: their boxes are at most this many line heights apart up and down. */
	readonly max_row_gap: number;
	/** Fills this close (RGB distance) are one colour when finding the reference's main text colour. */
	readonly fill_tolerance: number;
}

/** One text the reference shows: one reading, or the readings of one block joined. */
export interface CaptionGroup extends RecordCaption {
	/** Ids of the readings it holds, by start; the group's `id` is the first one. */
	readonly members: readonly string[];
}

export interface DroppedCaption {
	readonly id: string;
	readonly reason: string;
}

/** Letters and digits only, lower case: OCR spaces and punctuation vary between readings ("Lockin", "I'm"). */
export function wordKey(text: string): string {
	return text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
}

const pct = (v: number) => `${(v * 100).toFixed(1)}%`;

/** Why a reading is not a text to place, or null when it is one. `picture` is the canvas in pixels. */
export function dropReason(
	c: RecordCaption,
	rules: TextGroupRules,
	picture: { readonly width: number; readonly height: number },
): string | null {
	const chars = c.text.match(/[\p{L}\p{N}]/gu)?.length ?? 0;
	const letters = c.text.match(/\p{L}/gu)?.length ?? 0;
	if (chars > 0 && letters === 0)
		return "noise: no letters (digits and signs only, like a clock or a counter in the picture)";
	if (chars < rules.min_chars)
		return `noise: ${chars} letters or digits (under ${rules.min_chars})`;
	if (letters / chars < rules.min_letter_share)
		return `noise: mostly digits (letters ${pct(letters / chars)} of the characters, under ${pct(rules.min_letter_share)})`;
	if (c.confidence !== null && c.confidence < rules.min_confidence)
		return `noise: OCR confidence ${c.confidence} (under ${rules.min_confidence})`;
	if (c.end_us - c.start_us <= rules.flicker_max_us)
		return `noise: on screen ${((c.end_us - c.start_us) / 1e6).toFixed(2)} s, one OCR reading (at most ${rules.flicker_max_us / 1e6} s)`;
	if (c.angle !== null && Math.abs(c.angle) >= rules.max_angle)
		return `in the footage: tilted ${c.angle} degrees (${rules.max_angle} or more), text on a page, a screen or a thing`;
	const b = c.bbox;
	if (
		b &&
		(b.x <= rules.edge ||
			b.y <= rules.edge ||
			b.x + b.w >= 1 - rules.edge ||
			b.y + b.h >= 1 - rules.edge)
	)
		return "in the footage: cut off at the picture edge";
	if (b && c.lines.length <= 1 && b.w * picture.width < b.h * picture.height)
		return "in the footage: the text runs up and down (its box is taller than wide)";
	return null;
}

function lineHeightOf(c: RecordCaption): number | null {
	if (c.line_height !== null) return c.line_height;
	return c.bbox ? c.bbox.h / Math.max(1, c.lines.length) : null;
}

function rgb(hex: string): number[] | undefined {
	return /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i
		.exec(hex)
		?.slice(1)
		.map((part) => Number.parseInt(part, 16));
}

/** RGB distance of two fills; infinite when one is missing or not a colour. */
export function fillDistance(a: string | null, b: string | null): number {
	const x = a && rgb(a);
	const y = b && rgb(b);
	if (!x || !y) return Number.POSITIVE_INFINITY;
	return Math.hypot(...x.map((v, i) => v - (y[i] as number)));
}

/**
 * The reference's main text colour: the fill that the most on-screen time agrees with (within `tolerance`). A person
 * gives a video's texts one look; OCR reads a fill wrong now and then (R1 reads the white lyrics brown on dark hair).
 */
export function mainFill(
	captions: readonly RecordCaption[],
	tolerance: number,
): string | null {
	let best: string | null = null;
	let bestScore = -1;
	for (const c of captions) {
		const f = c.style.fill;
		if (!f) continue;
		let score = 0;
		for (const o of captions)
			if (fillDistance(f, o.style.fill) <= tolerance)
				score += o.end_us - o.start_us;
		if (score > bestScore) {
			best = f;
			bestScore = score;
		}
	}
	return best;
}

interface Row {
	readonly text: string;
	/** Centre of the row, share of the picture height. */
	readonly y: number;
}

interface Building {
	readonly members: RecordCaption[];
	start: number;
	end: number;
	box: RecordBox | null;
	rows: Row[];
}

function rowsOf(c: RecordCaption): Row[] {
	const lines = c.lines.length > 0 ? c.lines : [c.text];
	const b = c.bbox;
	return lines.map((text, i) => ({
		text,
		y: b ? b.y + ((i + 0.5) * b.h) / lines.length : i,
	}));
}

const textOf = (g: Building) => g.rows.map((r) => r.text).join(" ");

function union(a: RecordBox | null, b: RecordBox | null): RecordBox | null {
	if (!a || !b) return a ?? b;
	const x = Math.min(a.x, b.x);
	const y = Math.min(a.y, b.y);
	return {
		x,
		y,
		w: Math.max(a.x + a.w, b.x + b.w) - x,
		h: Math.max(a.y + a.h, b.y + b.h) - y,
	};
}

function lineHeightOfGroup(g: Building): number {
	const hs = g.members
		.map(lineHeightOf)
		.filter((h): h is number => h !== null)
		.sort((a, b) => a - b);
	return hs.length > 0 ? (hs[Math.floor((hs.length - 1) / 2)] as number) : 0;
}

/** How far two spans overlap; under 0 it is the gap between them. */
const overlap = (a: number, aEnd: number, b: number, bEnd: number) =>
	Math.min(aEnd, bEnd) - Math.max(a, b);

/** Whether two groups' boxes sit in one block: across they overlap, up and down they touch within `max_row_gap` rows. */
function sameBlock(a: Building, b: Building, rules: TextGroupRules): boolean {
	const [p, q] = [a.box, b.box];
	if (!p || !q) return false;
	const across = overlap(p.x, p.x + p.w, q.x, q.x + q.w);
	if (across < rules.min_x_overlap * Math.min(p.w, q.w)) return false;
	const gap = -overlap(p.y, p.y + p.h, q.y, q.y + q.h);
	const row = Math.min(lineHeightOfGroup(a), lineHeightOfGroup(b));
	return gap <= rules.max_row_gap * row;
}

/** Whether `b` is the same text as `a` or a part of it (its words appear in `a`). */
const within = (a: Building, b: Building) => {
	const kb = wordKey(textOf(b));
	return kb !== "" && wordKey(textOf(a)).includes(kb);
};

function joinable(a: Building, b: Building, rules: TextGroupRules): boolean {
	if (!sameBlock(a, b, rules)) return false;
	const together = overlap(a.start, a.end, b.start, b.end);
	const shorter = Math.min(a.end - a.start, b.end - b.start);
	if (together >= rules.min_time_overlap * shorter) return true;
	// the same words read again right after: one text that stayed on screen
	return -together <= rules.max_gap_us && (within(a, b) || within(b, a));
}

/** Rows of the joined block: one reading holding the other keeps its rows; else both rows, top to bottom. */
function joinRows(a: Building, b: Building): Row[] {
	if (within(a, b)) return a.rows;
	if (within(b, a)) return b.rows;
	const rows = [...a.rows, ...b.rows].sort((x, y) => x.y - y.y);
	// a row that is part of another row (a partial reading of it) goes
	return rows.filter((r, i) => {
		const k = wordKey(r.text);
		return !rows.some((o, j) => {
			if (j === i) return false;
			const ko = wordKey(o.text);
			return ko.includes(k) && (ko !== k || j < i);
		});
	});
}

function finish(
	g: Building,
	fill: string | null,
	tolerance: number,
): CaptionGroup {
	const members = [...g.members].sort((a, b) => a.start_us - b.start_us);
	const first = members[0] as RecordCaption;
	// the look comes from the member whose fill is the reference's main one; else the most confident, then the longest
	const isMain = (c: RecordCaption) =>
		Number(fillDistance(fill, c.style.fill) <= tolerance);
	const look = [...members].sort(
		(a, b) =>
			isMain(b) - isMain(a) ||
			(b.confidence ?? 0) - (a.confidence ?? 0) ||
			b.end_us - b.start_us - (a.end_us - a.start_us),
	)[0] as RecordCaption;
	const lines = g.rows.map((r) => r.text);
	// the block's row pitch: one reading's own line height varies with what OCR caught (R1 "meet me at" 2.3%, "the car
	// hop" 4.6% of one block), the joined box over its rows does not
	const lineHeight = g.box ? g.box.h / lines.length : lineHeightOfGroup(g);
	return {
		...first,
		start_us: g.start,
		end_us: g.end,
		text: lines.join("/"),
		lines,
		bbox: g.box,
		line_height: members.length === 1 ? first.line_height : lineHeight || null,
		style: look.style,
		// the entrance is the earliest reading's; the exit the latest one's
		anim_in:
			members.find((m) => m.start_us === g.start && m.anim_in)?.anim_in ?? null,
		anim_out:
			members.findLast((m) => m.end_us === g.end && m.anim_out)?.anim_out ??
			null,
		confidence: Math.max(...members.map((m) => m.confidence ?? 0)),
		members: members.map((m) => m.id),
	};
}

/**
 * The texts of a reference: readings that are noise or in the footage are dropped with their reason (`dropReason`),
 * the rest joined block by block. A group takes the union of its readings' times and boxes, its rows top to bottom
 * (a reading that is part of another adds nothing), the entrance animation of its earliest reading, the exit of its
 * latest, and the look (fill, outline) of the reading closest to the reference's main text colour. Sorted by start.
 */
export function groupCaptions(
	captions: readonly RecordCaption[],
	rules: TextGroupRules,
	picture: { readonly width: number; readonly height: number },
): { groups: CaptionGroup[]; dropped: DroppedCaption[] } {
	const dropped: DroppedCaption[] = [];
	const kept: RecordCaption[] = [];
	for (const c of captions) {
		const reason = dropReason(c, rules, picture);
		if (reason) dropped.push({ id: c.id, reason });
		else kept.push(c);
	}
	const groups: Building[] = [...kept]
		.sort((a, b) => a.start_us - b.start_us)
		.map((c) => ({
			members: [c],
			start: c.start_us,
			end: c.end_us,
			box: c.bbox,
			rows: rowsOf(c),
		}));
	// join until nothing joins: a join can bring a third reading into reach (R1 040.0 rows, then the same block again)
	for (let changed = true; changed; ) {
		changed = false;
		outer: for (let i = 0; i < groups.length; i++)
			for (let j = i + 1; j < groups.length; j++) {
				const a = groups[i] as Building;
				const b = groups[j] as Building;
				if (!joinable(a, b, rules)) continue;
				groups[i] = {
					members: [...a.members, ...b.members],
					start: Math.min(a.start, b.start),
					end: Math.max(a.end, b.end),
					box: union(a.box, b.box),
					rows: joinRows(a, b),
				};
				groups.splice(j, 1);
				changed = true;
				break outer;
			}
	}
	const fill = mainFill(kept, rules.fill_tolerance);
	return {
		groups: groups
			.map((g) => finish(g, fill, rules.fill_tolerance))
			.sort((a, b) => a.start_us - b.start_us || (a.id < b.id ? -1 : 1)),
		dropped,
	};
}
