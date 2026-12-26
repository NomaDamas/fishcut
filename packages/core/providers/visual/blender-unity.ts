// Retain the original provider and model IDs for cuts made with Unity.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { PROGRAM_ROOT } from "../../program-root.ts";
import { BlenderKitProvider } from "./blender-kit.ts";

export function unityPath(env: NodeJS.ProcessEnv = process.env): string {
	const version = env.UNITY_VERSION ?? "6000.3.26f1";
	return `/Applications/Unity/Hub/Editor/${version}/Unity.app/Contents/MacOS/Unity`;
}

export class BlenderUnityProvider extends BlenderKitProvider {
	readonly renderer = "unity";
	readonly id = "blender-unity";
	readonly label = "Blender + Unity";
	readonly description =
		"Blender로 3D 무대를 짓고 Unity로 컷마다 영상을 그립니다.";

	override async available(): Promise<{ ok: boolean; reason?: string }> {
		if (!existsSync(join(PROGRAM_ROOT, "fishcut")))
			return {
				ok: false,
				reason: "Unity renders need a fishcut checkout (./fishcut 3d)",
			};
		if (!existsSync(unityPath()))
			return { ok: false, reason: `Unity is not installed at ${unityPath()}` };
		return super.available();
	}
}
