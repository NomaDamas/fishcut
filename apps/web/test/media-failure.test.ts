// #2224: what the screen says when the browser did not play, read or record a sound.
import { expect, test } from "bun:test";
import type { ProviderDiscovery } from "@fishcut/core/providers";
import { DaemonError } from "../src/shared/api/daemon.ts";
import {
	mediaFailure,
	playFailure,
	withKind,
} from "../src/shared/lib/media-failure.ts";
import { probeFailed } from "../src/widgets/generation/lib/readiness.ts";
import { servedModels } from "../src/widgets/inspector/ui/PictureLook.tsx";

const refused = new DaemonError(500, {
	code: "test_only",
	message: "모델 목록 파일이 깨졌습니다",
	retryable: false,
	next_command: null,
	next_argv: null,
});

test("a play that was refused names the browser's cause; one that was stopped first says nothing", () => {
	expect(playFailure(new DOMException("x", "NotSupportedError"))).toBe(
		"소리를 재생할 수 없습니다 (NotSupportedError)",
	);
	expect(playFailure(new DOMException("x", "AbortError"))).toBeNull();
	expect(playFailure("odd")).toBe("소리를 재생할 수 없습니다 (원인 미확인)");
	expect(mediaFailure({ code: 3 })).toBe(
		"오디오 파일을 읽을 수 없습니다 (소리를 해독하지 못했습니다)",
	);
	expect(mediaFailure(null)).toEndWith("(원인 미확인)");
	expect(
		withKind(
			"마이크를 열지 못했습니다.",
			new DOMException("", "NotFoundError"),
		),
	).toBe("마이크를 열지 못했습니다 (NotFoundError)");
});

test("a model list that could not be read is not an empty one", async () => {
	expect(await servedModels(Promise.resolve([]))).toEqual({
		models: [],
		problem: null,
	});
	expect(await servedModels(Promise.reject(refused))).toEqual({
		models: [],
		problem: "공급자 목록을 읽지 못했습니다: 모델 목록 파일이 깨졌습니다",
	});
});

test("a provider that could not be asked again keeps its list and says why", () => {
	const row = { id: "comfyui", models: [], error: null } as unknown;
	const after = probeFailed(row as ProviderDiscovery, refused);
	expect(after).toMatchObject({ id: "comfyui", models: [] });
	expect(after.error?.message).toBe(
		"공급자 상태를 확인하지 못했습니다. 모델 목록 파일이 깨졌습니다",
	);
});
