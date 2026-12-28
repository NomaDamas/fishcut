// Registers a local clone voice. The source recording is temporary and never becomes a project asset. The final store
// keeps only the normalized reference WAV and its transcript, matching the Qwen provider's existing contract.
import {
	chmodSync,
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { FFMPEG } from "@fishcut/core/ffmpeg";
import { audioInfo, runTool } from "@fishcut/core/providers";
import { ApiError, apiError, badParams } from "../errors.ts";

export const VOICE_NAME = /^\w[\w.-]{0,63}$/;
export const MAX_VOICE_BYTES = 50 * 1024 * 1024;
export const MIN_VOICE_DURATION_US = 3_000_000;
export const MAX_VOICE_DURATION_US = 30_000_000;

export function voiceStoreRoot(env: NodeJS.ProcessEnv = process.env): string {
	return resolve(
		env.TTS_VOICE_DIR ||
			join(env.HOME || homedir(), ".local", "share", "tts", "voices"),
	);
}

export function normalizeVoiceArgs(source: string, output: string): string[] {
	return [
		FFMPEG,
		"-nostdin",
		"-hide_banner",
		"-y",
		"-v",
		"error",
		"-i",
		source,
		"-af",
		"loudnorm=I=-16:TP=-1.5:LRA=11",
		"-ar",
		"24000",
		"-ac",
		"1",
		"-c:a",
		"pcm_s16le",
		output,
	];
}

export interface VoiceRegistration {
	readonly name: string;
	readonly language: string;
	readonly text: string;
	readonly audio: Uint8Array;
}

export class VoiceStoreService {
	constructor(
		readonly dataDir: string,
		readonly env: NodeJS.ProcessEnv = process.env,
	) {}

	async register(
		input: VoiceRegistration,
	): Promise<{ id: string; duration_us: number }> {
		if (!VOICE_NAME.test(input.name))
			throw badParams(
				"목소리 이름은 문자, 숫자, 밑줄, 하이픈, 마침표로 시작하고 64자 이하여야 합니다",
			);
		if (input.language !== "ko" && input.language !== "en")
			throw badParams("지원하는 언어 코드는 ko 또는 en입니다");
		const text = input.text.trim().replace(/\s+/g, " ");
		if (!text) throw badParams("기준 문장의 전사문을 입력하세요");
		if (input.audio.byteLength === 0)
			throw badParams("녹음 파일이 비어 있습니다");
		if (input.audio.byteLength > MAX_VOICE_BYTES)
			throw apiError(
				413,
				"voice_too_large",
				"녹음 파일은 50MB 이하로 등록하세요",
			);

		const root = voiceStoreRoot(this.env);
		this.ensurePrivateRoot(root);
		const target = join(root, input.name);
		const taken = () =>
			apiError(
				409,
				"voice_exists",
				`이미 등록한 목소리 이름입니다: ${input.name}`,
			);
		if (existsSync(target)) throw taken();

		const tempRoot = join(this.dataDir, "tmp");
		mkdirSync(tempRoot, { recursive: true, mode: 0o700 });
		chmodSync(tempRoot, 0o700);
		const temp = mkdtempSync(join(tempRoot, "voice-"));
		chmodSync(temp, 0o700);
		const source = join(temp, "recording");
		const normalized = join(temp, "normalized.wav");
		let prepared: string | undefined;
		try {
			writeFileSync(source, input.audio, { mode: 0o600 });
			await runTool(normalizeVoiceArgs(source, normalized));
			const facts = await audioInfo(normalized);
			if (
				facts.duration_us < MIN_VOICE_DURATION_US ||
				facts.duration_us > MAX_VOICE_DURATION_US
			)
				throw apiError(
					422,
					"voice_duration",
					"3초에서 30초 사이의 깨끗한 녹음을 사용하세요",
				);
			prepared = mkdtempSync(join(root, ".register-"));
			chmodSync(prepared, 0o700);
			renameSync(normalized, join(prepared, "ref.wav"));
			writeFileSync(join(prepared, "ref.txt"), `${text}\n`, {
				encoding: "utf8",
				mode: 0o600,
			});
			for (const file of ["ref.wav", "ref.txt"])
				chmodSync(join(prepared, file), 0o600);
			try {
				renameSync(prepared, target);
			} catch (error) {
				if (existsSync(target)) throw taken();
				throw error;
			}
			prepared = undefined;
			return { id: input.name, duration_us: facts.duration_us };
		} catch (error) {
			if (error instanceof ApiError) throw error;
			throw apiError(
				422,
				"voice_invalid",
				`녹음 파일을 준비하지 못했습니다: ${error instanceof Error ? error.message : String(error)}`,
			);
		} finally {
			rmSync(temp, { recursive: true, force: true });
			if (prepared) rmSync(prepared, { recursive: true, force: true });
		}
	}

	private ensurePrivateRoot(root: string): void {
		if (existsSync(root) && lstatSync(root).isSymbolicLink())
			throw apiError(
				400,
				"voice_store_unsafe",
				"목소리 보관함이 심볼릭 링크라 사용할 수 없습니다",
			);
		mkdirSync(root, { recursive: true, mode: 0o700 });
		chmodSync(root, 0o700);
	}
}
