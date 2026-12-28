// What every agent image provider shares (Codex, Grok; docs/decisions.md 2026-11-23 「Codex 이미지는 데몬이 만든다」):
// waiting for the agent's program, with its time limit and cancel, and the last step: a file an agent's image tool
// stored on its own is checked once more and written again as PNG by the pinned ffmpeg, so what reaches the project
// is a real image and not whatever bytes were left in that folder. Finding the file (which folder, which session,
// which files may be there) stays with each provider, because each CLI keeps its results differently.
import { lstatSync, readFileSync } from "node:fs";
import { FFMPEG, ffmpegEnv, ffmpegMissing } from "../../ffmpeg/index.ts";
import { ProviderError } from "../provider.ts";
import { imageExtension } from "./signature.ts";

/** How an agent is named in the messages: bare (`Codex 이미지가`) and with the subject particle (`Codex가`). */
export interface AgentName {
	readonly name: string;
	readonly subject: string;
}

/** The largest file taken from an agent. */
export const AGENT_IMAGE_MAX_BYTES = 20 * 1024 * 1024;

/**
 * Reads a started agent program to its end. It is killed after `timeoutMs` or when the job is canceled, and that is
 * thrown as `timeout` or `canceled`; what its exit code and words mean stays with each provider.
 */
export async function agentOutput(
	proc: Bun.Subprocess<"ignore", "pipe", "pipe">,
	who: AgentName,
	timeoutMs: number,
	signal: AbortSignal | undefined,
): Promise<{ out: string; err: string; code: number }> {
	let stopped: "timeout" | "canceled" | undefined;
	const stop = (why: "timeout" | "canceled") => {
		stopped ??= why;
		proc.kill();
	};
	const timer = setTimeout(() => stop("timeout"), timeoutMs);
	const onAbort = () => stop("canceled");
	if (signal?.aborted) onAbort();
	signal?.addEventListener("abort", onAbort, { once: true });
	const [out, err, code] = await Promise.all([
		new Response(proc.stdout).text(),
		new Response(proc.stderr).text(),
		proc.exited,
	]).finally(() => {
		clearTimeout(timer);
		signal?.removeEventListener("abort", onAbort);
	});
	if (stopped === "canceled") throw new ProviderError("canceled", "canceled");
	if (stopped === "timeout")
		throw new ProviderError(
			"timeout",
			`${who.name} did not finish within ${timeoutMs / 1000} seconds`,
			true,
		);
	return { out, err, code };
}

/**
 * Writes the agent's image file `real` (an existing regular file of `size` bytes whose real location the provider
 * has already checked) at `dest` as one PNG, or throws bad_result. The file has to be small and start with a PNG,
 * JPEG or WebP signature, and it is decoded and written again by the pinned ffmpeg. `who` names the agent in the
 * messages. Returns the bytes written.
 */
export async function rewriteAsPng(
	real: string,
	size: number,
	dest: string,
	who: AgentName,
): Promise<number> {
	const bad = (message: string) => new ProviderError("bad_result", message);
	if (size <= 0 || size > AGENT_IMAGE_MAX_BYTES)
		throw bad(`${who.name} 이미지가 허용된 파일 크기(20MB)를 벗어났습니다`);
	if (!imageExtension(readFileSync(real).subarray(0, 16)))
		throw bad(`${who.subject} 유효한 PNG, JPEG 또는 WebP를 만들지 않았습니다`);
	const missing = ffmpegMissing();
	if (missing) throw new ProviderError("tool_missing", missing);
	const proc = Bun.spawn(
		[
			FFMPEG,
			"-v",
			"error",
			"-protocol_whitelist",
			"file",
			"-i",
			real,
			"-frames:v",
			"1",
			"-f",
			"image2",
			"-c:v",
			"png",
			"-y",
			dest,
		],
		{ stdin: "ignore", stdout: "pipe", stderr: "pipe", env: ffmpegEnv() },
	);
	const [err, code] = await Promise.all([
		new Response(proc.stderr).text(),
		proc.exited,
	]);
	if (code !== 0)
		throw bad(
			`${who.name} 이미지를 PNG로 읽지 못했습니다: ${err.trim().split("\n").slice(-2).join(" | ")}`,
		);
	const out = lstatSync(dest);
	if (!out.isFile() || out.size <= 0)
		throw bad(`${who.name} 이미지를 PNG로 읽지 못했습니다`);
	return out.size;
}
