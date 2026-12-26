// 미리듣기 (glossary): the free sample of a service voice, for the voice picker. The daemon reads the sample address from
// the provider's own voice list (it never leaves the daemon), fetches the audio once (without the key, except Inworld, whose
// sample is an authenticated call that returns Base64 MP3) and keeps it in the
// person's data folder: `voice-previews/<provider>/<voice>.<ext>` with a `<voice>.json` note beside it.
//   GET /api/providers/:id/voices/:voice/preview   -> the audio (Range works)
// Only with the provider's key present, only at the provider's own sample hosts, never a synthesis call, never in the
// repository or the app. A sample is reused for 30 days while its address (without the query, which a signed address
// changes every time) stays the same; a sample the service no longer serves (403, 404, 410) makes one fresh list read
// and one more try.
import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { ApiProvider, ProviderError } from "@fishcut/core/providers";
import { audioBytesResponse } from "../audio-search.ts";
import { apiError, badParams } from "../errors.ts";
import type { ProviderDiscoveryService } from "../provider-discovery.ts";
import { atomicWriteFile } from "../storage.ts";

export const PREVIEW_TTL_MS = 30 * 24 * 60 * 60 * 1000;
/** All kept samples together; the oldest go first. */
export const PREVIEW_DIR_CAP_BYTES = 200 * 1024 * 1024;
const VOICE_ID = /^[A-Za-z0-9][A-Za-z0-9_:-]{0,127}$/;
const EXTENSION: { readonly [type: string]: string } = {
	"audio/mpeg": "mp3",
	"audio/wav": "wav",
	"audio/ogg": "ogg",
	"audio/flac": "flac",
	"audio/mp4": "m4a",
};

interface Note {
	readonly identity: string;
	readonly type: string;
	readonly ext: string;
	readonly fetched_at: number;
}
export interface Preview {
	readonly bytes: Uint8Array;
	readonly type: string;
}

/** The address without its query: a signed address changes its signature, not its voice. */
const identityOf = (address: string): string => {
	try {
		const u = new URL(address);
		return `${u.origin}${u.pathname}`;
	} catch {
		return address;
	}
};

const noPreview = (message: string) => apiError(404, "no_preview", message);

export class VoicePreviewService {
	readonly dir: string;
	readonly #pending = new Map<string, Promise<Preview>>();
	constructor(
		readonly discovery: ProviderDiscoveryService,
		dataDir: string,
		readonly now: () => number = Date.now,
	) {
		this.dir = join(dataDir, "voice-previews");
	}

	private provider(id: string): ApiProvider {
		const p = this.discovery.provider(id);
		if (!(p instanceof ApiProvider) || !p.hasVoicePreviews)
			throw noPreview("이 공급자는 목소리 미리듣기를 지원하지 않습니다");
		return p;
	}

	async get(
		providerId: string,
		voiceId: string,
		signal?: AbortSignal,
	): Promise<Preview> {
		const provider = this.provider(providerId);
		if (!VOICE_ID.test(voiceId))
			throw badParams("목소리 ID가 올바르지 않습니다");
		// 키가 있을 때만: no key, no list and no sample
		if (!provider.keyPresent())
			throw apiError(403, "key_missing", "API 키를 연결하면 들을 수 있습니다");
		const key = `${providerId}/${voiceId}`;
		const running = this.#pending.get(key);
		if (running) return running;
		const run = this.load(provider, providerId, voiceId, signal).finally(() =>
			this.#pending.delete(key),
		);
		this.#pending.set(key, run);
		return run;
	}

	private async load(
		provider: ApiProvider,
		providerId: string,
		voiceId: string,
		signal?: AbortSignal,
	): Promise<Preview> {
		// ensure() drops a list of an older key and reads the list again when it is older than its cache time
		await this.discovery.ensure(providerId);
		let address = this.discovery.previewAddress(providerId, voiceId);
		if (!address) throw noPreview("이 목소리는 미리듣기가 없습니다");
		const cached = this.read(providerId, voiceId, address);
		if (cached) return cached;
		const timeout = AbortSignal.timeout(15_000);
		const abort = signal ? AbortSignal.any([signal, timeout]) : timeout;
		let got: Preview;
		try {
			got = await provider.fetchVoicePreview(address, abort);
		} catch (error) {
			if (!(error instanceof ProviderError) || error.code !== "preview_gone")
				throw this.fail(error);
			// the address went stale: one fresh list read, one more try
			await this.discovery.refresh(providerId);
			const fresh = this.discovery.previewAddress(providerId, voiceId);
			if (!fresh) throw noPreview("미리듣기가 사라졌습니다");
			if (fresh === address) throw this.fail(error);
			address = fresh;
			try {
				got = await provider.fetchVoicePreview(address, abort);
			} catch (second) {
				throw this.fail(second);
			}
		}
		this.write(providerId, voiceId, identityOf(address), got);
		return got;
	}

	private fail(error: unknown) {
		return error instanceof ProviderError
			? apiError(
					error.code === "timeout" ? 504 : 502,
					"preview_unavailable",
					error.message,
				)
			: apiError(502, "preview_unavailable", "미리듣기를 가져오지 못했습니다");
	}

	private paths(providerId: string, voiceId: string) {
		const folder = join(this.dir, providerId);
		return { folder, note: join(folder, `${voiceId}.json`) };
	}

	private read(
		providerId: string,
		voiceId: string,
		address: string,
	): Preview | undefined {
		const { folder, note } = this.paths(providerId, voiceId);
		try {
			const n = JSON.parse(readFileSync(note, "utf8")) as Note;
			if (
				n.identity !== identityOf(address) ||
				this.now() - n.fetched_at > PREVIEW_TTL_MS ||
				!/^[a-z0-9]{2,5}$/.test(n.ext)
			)
				return undefined;
			return {
				bytes: readFileSync(join(folder, `${voiceId}.${n.ext}`)),
				type: n.type,
			};
		} catch {
			return undefined;
		}
	}

	private write(
		providerId: string,
		voiceId: string,
		identity: string,
		got: Preview,
	) {
		const { folder, note } = this.paths(providerId, voiceId);
		try {
			mkdirSync(folder, { recursive: true });
			const ext = EXTENSION[got.type] ?? "bin";
			// an older sample of another type is replaced, not left beside it
			for (const f of readdirSync(folder))
				if (f.startsWith(`${voiceId}.`) && f !== `${voiceId}.${ext}`)
					rmSync(join(folder, f), { force: true });
			writeFileSync(join(folder, `${voiceId}.${ext}`), got.bytes, {
				mode: 0o600,
			});
			atomicWriteFile(
				note,
				JSON.stringify({
					identity,
					type: got.type,
					ext,
					fetched_at: this.now(),
				} satisfies Note),
				0o600,
			);
			this.prune();
		} catch {
			// the cache is a convenience: a full disk still plays the sample from memory
		}
	}

	/** Keep the folder under the cap: the oldest audio files go first (their note goes with them). */
	private prune() {
		if (!existsSync(this.dir)) return;
		const files: { path: string; size: number; at: number }[] = [];
		for (const p of readdirSync(this.dir))
			for (const f of readdirSync(join(this.dir, p))) {
				if (f.endsWith(".json") || f.startsWith(".")) continue;
				const path = join(this.dir, p, f);
				const st = statSync(path);
				files.push({ path, size: st.size, at: st.mtimeMs });
			}
		let total = files.reduce((n, f) => n + f.size, 0);
		for (const f of files.sort((a, b) => a.at - b.at)) {
			if (total <= PREVIEW_DIR_CAP_BYTES) break;
			rmSync(f.path, { force: true });
			rmSync(f.path.replace(/\.[^.]+$/, ".json"), { force: true });
			total -= f.size;
		}
	}
}

/** `GET /api/providers/:id/voices/:voice/preview`, or undefined when the path is not it. */
export async function voicePreviewRoute(
	req: Request,
	parts: readonly string[],
	service: VoicePreviewService,
): Promise<Response | undefined> {
	if (
		req.method !== "GET" ||
		parts.length !== 6 ||
		parts[0] !== "api" ||
		parts[1] !== "providers" ||
		parts[3] !== "voices" ||
		parts[5] !== "preview"
	)
		return undefined;
	const got = await service.get(
		decodeURIComponent(parts[2] ?? ""),
		decodeURIComponent(parts[4] ?? ""),
		req.signal,
	);
	return audioBytesResponse(req, got.bytes, got.type);
}
