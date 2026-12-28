// Why the next prompt has no model to go to, in a line for the person: the dock (ui/AiDock.tsx) and a phone's page
// (ui/PhoneComposer.tsx) show it over the prompt.
import { isClaudeCodeModel } from "@fishcut/core/agent";
import type { Conversation } from "../model/use-conversation.ts";

/**
 * Undefined when it has one. `here`: on the computer Fishcut runs on, where its settings are and Claude Code can answer.
 * There a conversation without any model says so in the place of the model's button, unless there is more to say.
 */
export function modelNote(
	{
		models,
		explicit,
		selectedModel,
		modelId,
	}: Pick<Conversation, "models" | "explicit" | "selectedModel" | "modelId">,
	here: boolean,
): string | undefined {
	if (!models || modelId) return undefined;
	const others = models.models.length > 0;
	// a default that cannot be used is still named by the daemon
	const wanted = selectedModel ?? models.default_model;
	const pick = others
		? "다른 모델을 고르세요."
		: "Mac의 Fishcut 설정에서 다른 서비스를 연결하세요.";
	if (!here && isClaudeCodeModel(wanted))
		return `Claude는 Fishcut을 켠 컴퓨터에서만 쓸 수 있습니다. ${pick}`;
	if (
		models.claude_sign_in_not_used &&
		(!wanted || wanted.startsWith("anthropic/"))
	)
		return `Pi의 Claude 로그인은 쓰지 않습니다. ${
			here
				? `설정에서 Claude를 연결하${others ? "거나 다른 모델을 고르세요." : "세요."}`
				: pick
		}`;
	if (!others)
		return here
			? undefined
			: "연결한 모델이 없습니다. Mac의 Fishcut 설정에서 모델을 연결하세요.";
	if (explicit)
		return "선택한 모델을 사용할 수 없습니다. 모델을 다시 선택하세요.";
	return here
		? "기본 모델을 설정하거나 이 대화에 쓸 모델을 고르세요."
		: "이 대화에 쓸 모델을 고르세요.";
}
