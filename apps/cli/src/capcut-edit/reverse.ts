// The native CapCut reverse entry names an already reversed copy of the whole source, with the
// segment window counted from its start. Generate the same full-source shape if no local copy was supplied.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { locateMedia } from "@fishcut/core/capcut/media-check";
import {
	autoReversible,
	nativeReverseAsset,
	nativeReverseTarget,
	type ReverseTarget,
	reverseCopyRel,
	reverseSourceRefusal,
} from "@fishcut/core/capcut/native-reverse";
import {
	frameDurationCeilUs,
	type VideoDocument,
} from "@fishcut/core/document";
import { FFMPEG, reverseVideoFile } from "@fishcut/core/ffmpeg";
import { sha256File } from "../capcut-draft.ts";
import { capcutFailure, failure } from "../client.ts";
import { fileLocator } from "./add.ts";
import {
	applyEdit,
	type EditFlags,
	type EditResult,
	findSegment,
	openDraft,
	userPath,
} from "./engine.ts";
import { ffprobeJson, probeClip } from "./insert.ts";

const command = "capcut segment reverse";

function requireFile(path: string, root: string): string {
	const located = locateMedia(path, root);
	if (located.status !== "ok")
		throw capcutFailure(
			"bad_request",
			`cannot read the video ${path || "(no path)"}`,
		);
	return located.real;
}

function pickTarget(doc: VideoDocument, ref: string): ReverseTarget {
	const { segment } = findSegment(doc, ref);
	const target = nativeReverseTarget(doc, segment);
	if (!("refused" in target)) return target;
	if (target.refused === "conditions")
		throw capcutFailure("needs_mapping", target.message);
	throw failure("bad_request", target.message, {
		next:
			target.refused === "already_reversed"
				? ["capcut", "undo"]
				: ["capcut", "--help"],
	});
}

async function convert(argv: string[]): Promise<void> {
	const proc = Bun.spawn([FFMPEG, "-hide_banner", "-nostdin", "-y", ...argv], {
		stdin: "ignore",
		stdout: "ignore",
		stderr: "pipe",
	});
	const log = await new Response(proc.stderr).text();
	const code = await proc.exited;
	if (code !== 0)
		throw capcutFailure(
			"bad_request",
			`could not make the reverse file: ${log.trim().split("\n").at(-1)}`,
		);
}

export async function runReverseCommand(
	draft: string,
	refs: readonly string[] | undefined,
	file: string | undefined,
	flags: EditFlags,
): Promise<EditResult> {
	if (refs?.length !== 1 || !refs[0])
		throw capcutFailure("usage", "segment reverse takes one --segment <id>");
	const ref = refs[0];
	const opened = openDraft(draft, flags.cwd);
	const initial = pickTarget(opened.doc, ref);
	const input = requireFile(initial.path, opened.root);
	const inputIdentity = fileLocator(input).sha256;
	const original = probeClip(input);
	const stream = ffprobeJson(input).streams?.find(
		(s) => s.codec_type === "video",
	);
	const frames = Number(stream?.nb_frames);
	const frameSlack = frameDurationCeilUs(opened.doc.canvas.fps);
	const refused = reverseSourceRefusal(
		{
			hasAudio: original.hasAudio,
			hasAlpha: original.hasAlpha,
			frames,
			frameRate: stream?.r_frame_rate,
			durationUs: original.durationUs,
		},
		initial.duration,
		frameSlack,
	);
	if (refused !== undefined || !stream)
		throw capcutFailure(
			"needs_mapping",
			refused ?? "the input has no video stream",
		);
	let reversed =
		file === undefined
			? undefined
			: requireFile(userPath(file, flags.cwd), opened.root);
	if (!reversed && typeof initial.raw.reverse_path === "string") {
		const cached = locateMedia(initial.raw.reverse_path, opened.root);
		if (cached.status === "ok") reversed = cached.real;
	}
	let scratch: string | undefined;
	try {
		if (!reversed) {
			if (!autoReversible(stream))
				throw capcutFailure(
					"needs_mapping",
					"automatic reverse supports 8-bit SDR yuv420p, or provide a matching native reverse file with --file",
				);
			scratch = mkdtempSync(join(tmpdir(), "capcut-reverse-"));
			reversed = join(scratch, "reverse.mp4");
			await reverseVideoFile(
				{
					file: input,
					out: reversed,
					inUs: 0,
					outUs: original.durationUs,
					hasAudio: false,
					scratch,
				},
				convert,
			);
		}
		const copy = probeClip(reversed);
		const reverseStream = ffprobeJson(reversed).streams?.find(
			(s) => s.codec_type === "video",
		);
		if (
			extname(reversed).toLowerCase() !== ".mp4" ||
			copy.codec !== "h264" ||
			copy.hasAudio ||
			copy.hasAlpha ||
			copy.width !== original.width ||
			copy.height !== original.height ||
			stream.nb_frames !== reverseStream?.nb_frames ||
			stream.r_frame_rate !== reverseStream?.r_frame_rate ||
			Math.abs(copy.durationUs - original.durationUs) > frameSlack
		)
			throw capcutFailure(
				"bad_request",
				"the reverse file must be a silent H.264 MP4 of the entire source with the same dimensions, frame rate and frame count",
			);
		const path = reversed;
		const sha256 = sha256File(path);
		const rel = reverseCopyRel(sha256);
		const locator = fileLocator(path);
		return await applyEdit(
			draft,
			(doc, at) => {
				const now = pickTarget(doc, ref);
				if (
					requireFile(now.path, at.root) !== input ||
					fileLocator(input).sha256 !== inputIdentity ||
					now.asset.id !== initial.asset.id ||
					now.source.in_us !== initial.source.in_us ||
					now.source.out_us !== initial.source.out_us ||
					now.duration !== initial.duration
				)
					throw failure(
						"conflict",
						"the source or the 조각 changed while preparing its reverse file",
						{
							next: ["capcut", "show"],
						},
					);
				return {
					name: command,
					commands: [
						{
							type: "segment.reverse",
							params: {
								segment_id: now.segment.id,
								asset: nativeReverseAsset(now, {
									sha256,
									rel,
									source: locator,
								}),
							},
						},
					],
					files: [{ rel, source: path }],
				};
			},
			flags,
		);
	} finally {
		if (scratch) rmSync(scratch, { recursive: true, force: true });
	}
}
