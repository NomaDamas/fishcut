// Query the pinned FFmpeg build once per daemon. The export dialog disables codecs whose encoder
// is missing, and the job checks the same list before starting a worker.

import { FFMPEG } from "@fishcut/core/ffmpeg";
import { EXPORT_CODECS } from "@fishcut/core/protocol/export-settings";
import { systemCause } from "@fishcut/core/protocol/failure";
import { safeExternalTail } from "@fishcut/core/providers";

export interface CodecAvailability {
	id: string;
	available: boolean;
	/** Why it is off (shown under the codec in the dialog). */
	reason: string | null;
}

let cached: Set<string> | null = null;
/** Why the list could not be read; such a run is not kept, so the next question asks ffmpeg again. */
let unread: string | null = null;

/** Encoder names `ffmpeg -encoders` lists (empty when ffmpeg is missing). */
export function ffmpegEncoders(): Set<string> {
	if (cached) return cached;
	const names = new Set<string>();
	unread = null;
	try {
		const r = Bun.spawnSync([FFMPEG, "-hide_banner", "-encoders"], {
			stdout: "pipe",
			stderr: "pipe",
		});
		if (r.exitCode === 0)
			for (const line of r.stdout.toString().split("\n")) {
				const m = /^\s*[VAS][A-Z.]{5}\s+(\S+)/.exec(line);
				if (m?.[1]) names.add(m[1]);
			}
		else
			unread = `종료 코드 ${r.exitCode ?? r.signalCode}${r.stderr.length > 0 ? `: ${safeExternalTail(r.stderr.toString())}` : ""}`;
	} catch (error) {
		// every codec reads unavailable, with this reason
		unread = systemCause(error) ?? "원인 미확인";
	}
	if (unread === null) cached = names;
	return names;
}

export function codecAvailability(
	encoders: ReadonlySet<string> = ffmpegEncoders(),
	failed: string | null = encoders.size === 0 ? unread : null,
): CodecAvailability[] {
	return EXPORT_CODECS.map((c) =>
		encoders.has(c.encoder)
			? { id: c.id, available: true, reason: null }
			: {
					id: c.id,
					available: false,
					reason: failed
						? `이 기기의 ffmpeg를 실행하지 못해 ${c.encoder}가 있는지 모릅니다 (${failed})`
						: `이 기기의 ffmpeg에 ${c.encoder}가 없습니다`,
				},
	);
}
