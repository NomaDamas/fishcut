// Minimal MP4 demuxer for the compositor prototype: the first H.264 (avc1) video track, sample table only.
// Enough to feed WebCodecs `VideoDecoder` (codec string + avcC description + chunks) and to find the keyframe
// a seek must start from. The edit list's first media edit (and leading empty edits) shifts presentation times the way
// players and ffmpeg do (x264 with B-frames starts the media two frames in); edits after the first are ignored. Not
// handled (the bench fixtures avoid them, a product demuxer must not): fragmented MP4, HEVC/AV1 sample entries,
// multiple stsd entries.

export interface Mp4Sample {
	/** Byte offset and size in the file. */
	offset: number;
	size: number;
	/** Decode time and presentation time (after the edit list) in track timescale units. */
	dts: number;
	cts: number;
	duration: number;
	key: boolean;
}

export interface Mp4Track {
	/** WebCodecs codec string, e.g. `avc1.64001f` or `hvc1.1.6.L153.B0`. */
	codec: string;
	/** The avcC (H.264) or hvcC (HEVC) box payload (the decoder configuration record). */
	description: Uint8Array;
	/** The coded size (before the display turn). */
	width: number;
	height: number;
	/** Degrees clockwise the track's display matrix turns the picture to show it upright: 0, 90, 180 or 270. */
	rotation: number;
	timescale: number;
	/** Samples in decode order. */
	samples: Mp4Sample[];
}

interface Box {
	type: string;
	start: number;
	end: number;
	body: number;
}

function boxes(view: DataView, start: number, end: number): Box[] {
	const out: Box[] = [];
	let p = start;
	while (p + 8 <= end) {
		let size = view.getUint32(p);
		const type = String.fromCharCode(
			view.getUint8(p + 4),
			view.getUint8(p + 5),
			view.getUint8(p + 6),
			view.getUint8(p + 7),
		);
		let body = p + 8;
		if (size === 1) {
			size = Number(view.getBigUint64(p + 8));
			body = p + 16;
		} else if (size === 0) {
			size = end - p;
		}
		if (size < 8 || p + size > end)
			throw new Error(`mp4: bad box ${type} at ${p}`);
		out.push({ type, start: p, end: p + size, body });
		p += size;
	}
	return out;
}

function maybeChild(
	view: DataView,
	parent: Box,
	type: string,
): Box | undefined {
	return boxes(view, parent.body, parent.end).find((x) => x.type === type);
}

function child(view: DataView, parent: Box, type: string): Box {
	const b = maybeChild(view, parent, type);
	if (!b) throw new Error(`mp4: no ${type} in ${parent.type}`);
	return b;
}

/** Whether a full box holds its times in 64 bits. */
const isVersion1 = (view: DataView, box: Box) => view.getUint8(box.body) === 1;

/** What an mvhd, mdhd (timescale) or tkhd (track id) holds after its creation and modification times. */
const afterTimes = (view: DataView, box: Box) =>
	view.getUint32(box.body + (isVersion1(view, box) ? 20 : 12));

/** Where each entry of a counted table (stco, stsc, stts ...) starts. */
function* entries(view: DataView, table: Box, size: number): Generator<number> {
	const n = view.getUint32(table.body + 4);
	for (let i = 0; i < n; i++) yield table.body + 8 + i * size;
}

/** A table of runs (how many samples, their value) as one value per sample. */
function perSample(
	view: DataView,
	table: Box,
	valueAt: (at: number) => number,
): number[] {
	const out: number[] = [];
	for (const at of entries(view, table, 8)) {
		const n = view.getUint32(at);
		const value = valueAt(at + 4);
		for (let k = 0; k < n; k++) out.push(value);
	}
	return out;
}

/** Reads the 32-bit fields that the flags of a box say are there, one after another from `start`. */
function flaggedFields(view: DataView, flags: number, start: number) {
	let at = start;
	return (flag: number, absent: number, signed = false): number => {
		if (!(flags & flag)) return absent;
		at += 4;
		return signed ? view.getInt32(at - 4) : view.getUint32(at - 4);
	};
}

function hex2(n: number): string {
	return n.toString(16).padStart(2, "0");
}

/**
 * Track time (track timescale) of presentation time 0 from the edit list: the first media edit's start minus the
 * leading empty edits (a delay, in the movie timescale). 0 without an edit list.
 */
function editShift(
	view: DataView,
	moov: Box,
	trak: Box,
	timescale: number,
): number {
	const edts = maybeChild(view, trak, "edts");
	const elst = edts ? maybeChild(view, edts, "elst") : undefined;
	if (!elst) return 0;
	const mvhd = maybeChild(view, moov, "mvhd");
	const movieScale = mvhd ? afterTimes(view, mvhd) : timescale;
	const isVersionOne = isVersion1(view, elst);
	const size = isVersionOne ? 20 : 12;
	let delay = 0;
	for (const at of entries(view, elst, size)) {
		if (at + size > elst.end) break;
		const segment = isVersionOne
			? Number(view.getBigUint64(at))
			: view.getUint32(at);
		const mediaTime = isVersionOne
			? Number(view.getBigInt64(at + 8))
			: view.getInt32(at + 4);
		if (mediaTime === -1) {
			delay += segment;
			continue;
		}
		return mediaTime - Math.round((delay * timescale) / (movieScale || 1));
	}
	return 0;
}

/** Display turn of a track in degrees clockwise (0, 90, 180, 270) from the tkhd matrix; 0 when it is not a plain quarter turn. */
function tkhdRotation(view: DataView, trak: Box): number {
	const tkhd = maybeChild(view, trak, "tkhd");
	if (!tkhd) return 0;
	const at = tkhd.body + (isVersion1(view, tkhd) ? 52 : 40);
	if (at + 36 > tkhd.end) return 0;
	const a = view.getInt32(at) / 65536;
	const b = view.getInt32(at + 4) / 65536;
	const degrees = (Math.atan2(b, a) * 180) / Math.PI;
	const turns = Math.round(degrees / 90);
	if (Math.abs(degrees - turns * 90) > 1) return 0;
	return (((turns * 90) % 360) + 360) % 360;
}

/** A `moof` box of a fragmented file: its bytes and where it starts in the file. */
export interface Mp4Fragment {
	offset: number;
	bytes: Uint8Array;
}

export interface Mp4Options {
	/**
	 * The `moof` boxes of a fragmented file, in file order, when `data` is the `moov` box alone. Left out, `data` is the
	 * whole file and its own top-level `moof` boxes are used (#1305: a fragmented file up to the whole-file limit).
	 */
	fragments?: readonly Mp4Fragment[];
	/** Also take an HEVC track (`hvc1`, `hev1`). Off by default: the whole-file path stays H.264 only. */
	hevc?: boolean;
}

/** WebCodecs codec string of an hvcC record: `hvc1.<space+profile>.<compat reversed>.<tier+level>.<constraints>`. */
function hevcCodecString(entry: string, c: Uint8Array): string {
	const b0 = c[1] ?? 0;
	const space = ["", "A", "B", "C"][b0 >> 6] ?? "";
	const profile = b0 & 0x1f;
	let compat =
		(((c[2] ?? 0) << 24) |
			((c[3] ?? 0) << 16) |
			((c[4] ?? 0) << 8) |
			(c[5] ?? 0)) >>>
		0;
	let reversed = 0;
	for (let i = 0; i < 32; i++) {
		reversed = ((reversed << 1) | (compat & 1)) >>> 0;
		compat >>>= 1;
	}
	const tier = b0 & 0x20 ? "H" : "L";
	const level = c[12] ?? 0;
	const constraints = Array.from(c.subarray(6, 12), hex2);
	while (constraints.length > 0 && constraints[constraints.length - 1] === "00")
		constraints.pop();
	return `${entry}.${space}${profile}.${reversed.toString(16)}.${tier}${level}${constraints.length ? `.${constraints.join(".")}` : ""}`;
}

interface TrackDefaults {
	duration: number;
	size: number;
	flags: number;
}

/** The samples a fragmented file's `moof` boxes hold for track `trackId`, appended in decode order. */
function fragmentSamples(
	fragments: readonly Mp4Fragment[],
	trackId: number,
	defaults: TrackDefaults,
	startDts: number,
	shift: number,
	into: Mp4Sample[],
): void {
	let dts = startDts;
	for (const f of fragments) {
		const view = new DataView(
			f.bytes.buffer,
			f.bytes.byteOffset,
			f.bytes.byteLength,
		);
		const moof = boxes(view, 0, f.bytes.byteLength).find(
			(b) => b.type === "moof",
		);
		if (!moof) continue;
		for (const traf of boxes(view, moof.body, moof.end)) {
			if (traf.type !== "traf") continue;
			const tfhd = maybeChild(view, traf, "tfhd");
			if (!tfhd) continue;
			const tflags = view.getUint32(tfhd.body) & 0xffffff;
			if (view.getUint32(tfhd.body + 4) !== trackId) continue;
			let q = tfhd.body + 8;
			let base = f.offset; // default-base-is-moof (and the usual layout)
			if (tflags & 0x1) {
				base = Number(view.getBigUint64(q));
				q += 8;
			}
			const header = flaggedFields(view, tflags, q);
			header(0x2, 0); // the sample description index
			const dDuration = header(0x8, defaults.duration);
			const dSize = header(0x10, defaults.size);
			const dFlags = header(0x20, defaults.flags);
			const tfdt = maybeChild(view, traf, "tfdt");
			if (tfdt)
				dts = isVersion1(view, tfdt)
					? Number(view.getBigUint64(tfdt.body + 4))
					: view.getUint32(tfdt.body + 4);
			let next = base;
			for (const trun of boxes(view, traf.body, traf.end)) {
				if (trun.type !== "trun") continue;
				const signed = isVersion1(view, trun);
				const rflags = view.getUint32(trun.body) & 0xffffff;
				const n = view.getUint32(trun.body + 4);
				const field = flaggedFields(view, rflags, trun.body + 8);
				if (rflags & 0x1) next = base + field(0x1, 0, true);
				const firstFlags = field(0x4, dFlags);
				for (let i = 0; i < n; i++) {
					const duration = field(0x100, dDuration);
					const size = field(0x200, dSize);
					const flags = field(0x400, i === 0 ? firstFlags : dFlags);
					const cto = field(0x800, 0, signed);
					into.push({
						offset: next,
						size,
						dts,
						cts: dts + cto - shift,
						duration,
						// sample_is_non_sync_sample is bit 16 of the sample flags
						key: (flags & 0x10000) === 0,
					});
					next += size;
					dts += duration;
				}
			}
		}
	}
}

export function demuxMp4(data: Uint8Array, options: Mp4Options = {}): Mp4Track {
	const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
	const top = boxes(view, 0, data.byteLength);
	const moov = top.find((b) => b.type === "moov");
	if (!moov) throw new Error("mp4: no moov");
	const fragments: readonly Mp4Fragment[] =
		options.fragments ??
		top
			.filter((b) => b.type === "moof")
			.map((b) => ({ offset: b.start, bytes: data.subarray(b.start, b.end) }));
	for (const trak of boxes(view, moov.body, moov.end)) {
		if (trak.type !== "trak") continue;
		const mdia = child(view, trak, "mdia");
		const rotation = tkhdRotation(view, trak);
		const hdlr = child(view, mdia, "hdlr");
		const handler = String.fromCharCode(
			...data.subarray(hdlr.body + 8, hdlr.body + 12),
		);
		if (handler !== "vide") continue;
		const timescale = afterTimes(view, child(view, mdia, "mdhd"));
		const stbl = child(view, child(view, mdia, "minf"), "stbl");

		const stsd = child(view, stbl, "stsd");
		const entry = boxes(view, stsd.body + 8, stsd.end)[0];
		const isHevc =
			options.hevc === true &&
			(entry?.type === "hvc1" || entry?.type === "hev1");
		if (entry?.type !== "avc1" && !isHevc)
			throw new Error(`mp4: unsupported sample entry ${entry?.type}`);
		const width = view.getUint16(entry.body + 24);
		const height = view.getUint16(entry.body + 26);
		// Visual sample entry header is 78 bytes; boxes (avcC, colr, pasp, ...) follow.
		const config = boxes(view, entry.body + 78, entry.end).find(
			(b) => b.type === (isHevc ? "hvcC" : "avcC"),
		);
		if (!config) throw new Error(`mp4: no ${isHevc ? "hvcC" : "avcC"}`);
		const description = data.slice(config.body, config.end);
		const codec = isHevc
			? hevcCodecString(entry.type, description)
			: `avc1.${hex2(description[1] ?? 0)}${hex2(description[2] ?? 0)}${hex2(description[3] ?? 0)}`;

		// Sample sizes.
		const stsz = child(view, stbl, "stsz");
		const fixedSize = view.getUint32(stsz.body + 4);
		const count = view.getUint32(stsz.body + 8);
		const sizes = Array.from({ length: count }, (_, i) =>
			fixedSize !== 0 ? fixedSize : view.getUint32(stsz.body + 12 + i * 4),
		);
		// Chunk offsets.
		const stco = maybeChild(view, stbl, "stco");
		const co64 = maybeChild(view, stbl, "co64");
		let chunkOffsets: number[];
		if (stco)
			chunkOffsets = Array.from(entries(view, stco, 4), (at) =>
				view.getUint32(at),
			);
		else if (co64)
			chunkOffsets = Array.from(entries(view, co64, 8), (at) =>
				Number(view.getBigUint64(at)),
			);
		else throw new Error("mp4: no chunk offsets");
		// Samples per chunk.
		const stsc = child(view, stbl, "stsc");
		const runs = Array.from(entries(view, stsc, 12), (at) => ({
			firstChunk: view.getUint32(at),
			perChunk: view.getUint32(at + 4),
		}));
		const offsets: number[] = [];
		for (let c = 0; c < chunkOffsets.length; c++) {
			let perChunk = 0;
			for (const r of runs) if (r.firstChunk <= c + 1) perChunk = r.perChunk;
			let p = chunkOffsets[c] ?? 0;
			for (let k = 0; k < perChunk && offsets.length < count; k++) {
				offsets.push(p);
				p += sizes[offsets.length - 1] ?? 0;
			}
		}
		// Decode times.
		const durations = perSample(view, child(view, stbl, "stts"), (at) =>
			view.getUint32(at),
		);
		// Composition offsets (B-frames); absent means cts = dts.
		const ctts = maybeChild(view, stbl, "ctts");
		const signedOffsets = ctts && isVersion1(view, ctts);
		const ctsOffsets = ctts
			? perSample(view, ctts, (at) =>
					signedOffsets ? view.getInt32(at) : view.getUint32(at),
				)
			: [];
		// Sync samples; absent means every sample is a keyframe.
		const stss = maybeChild(view, stbl, "stss");
		const keys = new Set<number>();
		if (stss)
			for (const at of entries(view, stss, 4)) keys.add(view.getUint32(at) - 1);
		const shift = editShift(view, moov, trak, timescale);
		const samples: Mp4Sample[] = [];
		let dts = 0;
		for (let i = 0; i < count; i++) {
			const duration = durations[i] ?? durations[durations.length - 1] ?? 0;
			samples.push({
				offset: offsets[i] ?? 0,
				size: sizes[i] ?? 0,
				dts,
				cts: dts + (ctsOffsets[i] ?? 0) - shift,
				duration,
				key: stss ? keys.has(i) : true,
			});
			dts += duration;
		}
		if (fragments.length > 0) {
			const trackId = afterTimes(view, child(view, trak, "tkhd"));
			const mvex = maybeChild(view, moov, "mvex");
			const trex = mvex
				? boxes(view, mvex.body, mvex.end).find(
						(b) => b.type === "trex" && view.getUint32(b.body + 4) === trackId,
					)
				: undefined;
			const defaults: TrackDefaults = trex
				? {
						duration: view.getUint32(trex.body + 12),
						size: view.getUint32(trex.body + 16),
						flags: view.getUint32(trex.body + 20),
					}
				: { duration: 0, size: 0, flags: 0 };
			fragmentSamples(fragments, trackId, defaults, dts, shift, samples);
		}
		// a file whose index holds no sample is no file to decode from: the caller falls back to <video>
		if (samples.length === 0) throw new Error("mp4: no samples");
		return { codec, description, width, height, rotation, timescale, samples };
	}
	throw new Error("mp4: no video track");
}

/** Index of the last keyframe at or before sample `index` (decode order). */
export function keyframeAtOrBefore(
	samples: Mp4Sample[],
	index: number,
): number {
	for (let i = Math.min(index, samples.length - 1); i >= 0; i--)
		if (samples[i]?.key) return i;
	throw new Error("mp4: no keyframe before sample");
}
