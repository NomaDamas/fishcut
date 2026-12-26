import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ModelEntry } from "./catalog.ts";
import { catalogModel } from "./discovery-metadata.ts";
import type { DiscoveredModel } from "./discovery-types.ts";
import { hfHubCache } from "./local.ts";

export function modelDirectory(
	model: ModelEntry,
	configured?: string,
	env: NodeJS.ProcessEnv = process.env,
): string | undefined {
	if (configured) return configured;
	if (typeof model.params.local_path === "string")
		return model.params.local_path;
	const repo = model.params.repo;
	if (typeof repo !== "string") return undefined;
	const root = join(hfHubCache(env), `models--${repo.replaceAll("/", "--")}`);
	let revision =
		typeof model.params.revision === "string"
			? model.params.revision
			: undefined;
	if (!revision) {
		try {
			revision = readFileSync(join(root, "refs/main"), "utf8").trim();
		} catch {
			return undefined;
		}
	}
	return revision && /^[a-zA-Z0-9_-]+$/.test(revision)
		? join(root, "snapshots", revision)
		: undefined;
}
export function filesPresent(
	dir: string | undefined,
	files: readonly string[],
): boolean {
	return (
		!!dir &&
		files.every((f) => {
			try {
				const st = statSync(join(dir, f));
				return st.isFile() && st.size > 0;
			} catch {
				return false;
			}
		})
	);
}
export function hasWeights(dir: string | undefined): boolean {
	if (!dir || !existsSync(dir)) return false;
	try {
		const names = readdirSync(dir);
		const indices = names.filter((f) => f.endsWith(".safetensors.index.json"));
		if (indices.length)
			return indices.every((index) => {
				const map = JSON.parse(
					readFileSync(join(dir, index), "utf8"),
				).weight_map;
				if (!map || typeof map !== "object") return false;
				const shards = [...new Set(Object.values(map))];
				return (
					shards.length > 0 &&
					shards.every(
						(s) =>
							typeof s === "string" &&
							!s.includes("/") &&
							!s.includes("\\") &&
							filesPresent(dir, [s]),
					)
				);
			});
		return names.some(
			(f) =>
				f.endsWith(".safetensors") &&
				!/-\d+-of-\d+/.test(f) &&
				filesPresent(dir, [f]),
		);
	} catch {
		return false;
	}
}
export function localModel(
	model: ModelEntry,
	path: string | undefined,
	ready: boolean,
): DiscoveredModel {
	const entry = path
		? { ...model, params: { ...model.params, local_path: path } }
		: model;
	return {
		...catalogModel(model),
		folder_configurable: true,
		entry,
		source: "local",
		availability: ready ? "installed" : "missing",
		reason: ready
			? "파일 확인 완료, 실제 실행은 아직 검증하지 않았습니다"
			: "필수 모델 파일이 없거나 불완전합니다",
	};
}

export function registeredCloneVoices(
	env: NodeJS.ProcessEnv = process.env,
): { id: string; label: string }[] {
	const root =
		env.TTS_VOICE_DIR || join(env.HOME || homedir(), ".local/share/tts/voices");
	try {
		return readdirSync(root)
			.filter(
				(name) =>
					/^[\w][\w.-]*$/.test(name) &&
					filesPresent(join(root, name), ["ref.wav", "ref.txt"]),
			)
			.map((id) => ({ id, label: id }));
	} catch {
		return [];
	}
}
