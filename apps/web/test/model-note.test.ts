// Why a prompt has no model to go to (#1956, #2826), as the dock on this computer and a phone say it.
import { describe, expect, test } from "bun:test";
import { modelNote } from "../src/widgets/ai-dock/lib/model-note.ts";

type Talk = Parameters<typeof modelNote>[0];
const other = { id: "openai/gpt", label: "GPT" };
/** What the page knows when no model can be used. */
const talk = (
	models: Partial<NonNullable<Talk["models"]>> = {},
	chosen: { explicit?: string; selectedModel?: string } = {},
): Talk => ({
	models: { models: [other], model: null, ...models },
	explicit: chosen.explicit,
	selectedModel: chosen.explicit ?? chosen.selectedModel ?? null,
	modelId: undefined,
});
const HERE = true;
const PHONE = false;

test("nothing is said while a model is there, or before the models are known", () => {
	expect(modelNote({ ...talk(), modelId: other.id }, HERE)).toBeUndefined();
	expect(modelNote({ ...talk(), models: undefined }, HERE)).toBeUndefined();
});

test("without a choice the person picks one; one that is gone is picked again", () => {
	expect(modelNote(talk(), HERE)).toBe(
		"기본 모델을 설정하거나 이 대화에 쓸 모델을 고르세요.",
	);
	expect(modelNote(talk(), PHONE)).toBe("이 대화에 쓸 모델을 고르세요.");
	for (const where of [HERE, PHONE])
		expect(modelNote(talk({}, { explicit: "openai/gone" }), where)).toBe(
			"선택한 모델을 사용할 수 없습니다. 모델을 다시 선택하세요.",
		);
	// the dock says it in the place of the model's button
	expect(modelNote(talk({ models: [] }), HERE)).toBeUndefined();
	expect(modelNote(talk({ models: [] }), PHONE)).toBe(
		"연결한 모델이 없습니다. Mac의 Fishcut 설정에서 모델을 연결하세요.",
	);
});

describe("Claude", () => {
	const only = "Claude는 Fishcut을 켠 컴퓨터에서만 쓸 수 있습니다.";
	test("cannot be used from a phone, as the conversation's choice or as the default", () => {
		for (const [models, chosen] of [
			[{}, { explicit: "claude-code/opus" }],
			[{}, { selectedModel: "claude-code/fable" }],
			// the daemon names the default it saved even when it offers none of its models
			[{ default_model: "claude-code/fable" }, {}],
		] as const) {
			expect(modelNote(talk(models, chosen), PHONE)).toBe(
				`${only} 다른 모델을 고르세요.`,
			);
			expect(modelNote(talk({ ...models, models: [] }, chosen), PHONE)).toBe(
				`${only} Mac의 Fishcut 설정에서 다른 서비스를 연결하세요.`,
			);
		}
		// on the computer itself a choice of it is gone only once it was disconnected
		expect(
			modelNote(talk({}, { explicit: "claude-code/opus" }), HERE),
		).toContain("모델을 다시 선택하세요");
	});

	const unused = "Pi의 Claude 로그인은 쓰지 않습니다.";
	const signIn = { claude_sign_in_not_used: true } as const;
	test("is not used through Pi's own sign-in, and the settings connect it", () => {
		const chosen = { explicit: "anthropic/claude-fable-5" };
		expect(modelNote(talk(signIn, chosen), HERE)).toBe(
			`${unused} 설정에서 Claude를 연결하거나 다른 모델을 고르세요.`,
		);
		// Pi's own default is not told by name
		expect(modelNote(talk({ ...signIn, models: [] }), HERE)).toBe(
			`${unused} 설정에서 Claude를 연결하세요.`,
		);
		expect(modelNote(talk(signIn, chosen), PHONE)).toBe(
			`${unused} 다른 모델을 고르세요.`,
		);
		// a choice of another service has nothing to do with it
		expect(modelNote(talk(signIn, { explicit: "openai/gone" }), HERE)).toBe(
			"선택한 모델을 사용할 수 없습니다. 모델을 다시 선택하세요.",
		);
	});
});
