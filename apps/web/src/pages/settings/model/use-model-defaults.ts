// The model and the 추론 강도 a conversation has while nobody has chosen one in it (`GET /api/agent/models` and the two
// defaults): the settings on the Mac and on a phone read and change the same ones.
import {
	isClaudeCodeModel,
	type PiAgentCatalog,
	type PiPermissionMode,
	type PiThinkingLevel,
} from "@fishcut/core/agent";
import { useCallback, useEffect, useRef, useState } from "react";
import { daemon } from "@/shared/api";
import { errorMessage } from "@/shared/lib";
import {
	notifyAgentModelsChanged,
	onAgentModelsChanged,
} from "@/shared/lib/agent-models.ts";
import { useFocusRevision } from "@/shared/lib/use-focus-revision.ts";

/** Says how a change of a default ended, besides the settings themselves. */
export interface DefaultsSaid {
	saved(what: "model" | "thinking"): void;
	/** It was not saved, and the settings do not say why: they are closed, or were read again since. */
	lost(why: string): void;
}

/** The line under 기본 모델, and whether the person has to do something about it. */
function modelText(catalog: PiAgentCatalog): { text: string; warn?: boolean } {
	const { models, model, default_model: preferred } = catalog;
	// only the computer Fishcut runs on is told the 권한 모드, and there alone Claude Code answers (#2826)
	if (isClaudeCodeModel(preferred) && !catalog.default_permission_mode)
		return {
			text: "Claude는 Fishcut을 켠 컴퓨터에서만 쓸 수 있습니다. 여기서는 대화마다 다른 모델을 고르세요. 기본 모델을 바꾸면 그 컴퓨터에서도 바뀝니다.",
			warn: true,
		};
	if (preferred && !models.some((m) => m.id === preferred))
		return {
			text: "저장한 모델을 사용할 수 없습니다. 다른 모델을 고르세요.",
			warn: true,
		};
	if (!models.length) return { text: "먼저 서비스를 연결하세요." };
	if (!model) return { text: "새 대화에 쓸 모델을 고르세요.", warn: true };
	return {
		text: catalog.providers?.[model.split("/")[0] ?? ""]?.chatgpt_plan
			? "새 대화에 씁니다. ChatGPT 구독 사용 중"
			: "새 대화와 기본값을 쓰는 대화에 적용합니다.",
	};
}

export function useModelDefaults(said?: DefaultsSaid) {
	const [catalog, setCatalog] = useState<PiAgentCatalog>();
	const [error, setError] = useState<string | null>(null);
	/** The changes on their way. */
	const [saving, setSaving] = useState(0);
	const [revision, setRevision] = useState(0);
	const refresh = useCallback(() => setRevision((n) => n + 1), []);
	const focused = useFocusRevision();
	/** Counts what was asked for: only the answer to the last one is shown, and none once the settings are closed. */
	const sequence = useRef(0);
	const open = useRef(true);
	const saves = useRef<Promise<void>>(Promise.resolve());
	useEffect(() => onAgentModelsChanged(refresh), [refresh]);
	useEffect(() => {
		open.current = true;
		return () => {
			open.current = false;
		};
	}, []);
	/** `unseen` gets the reason when the settings do not show it. */
	const ask = useCallback(
		async (
			request: () => Promise<PiAgentCatalog>,
			unseen?: (why: string) => void,
		) => {
			const asked = ++sequence.current;
			const shown = () => open.current && sequence.current === asked;
			try {
				const next = await request();
				if (shown()) {
					setCatalog(next);
					setError(null);
				}
				return true;
			} catch (e) {
				if (shown()) setError(errorMessage(e));
				else unseen?.(errorMessage(e));
				return false;
			}
		},
		[],
	);
	// biome-ignore lint/correctness/useExhaustiveDependencies: read again when asked to, and when the window gets the focus back
	useEffect(() => {
		void ask(daemon.agentModels);
		return () => {
			sequence.current++;
		};
	}, [ask, revision, focused]);
	/** One after another, so the last pick is the one that stays. */
	const save = (
		request: () => Promise<PiAgentCatalog>,
		what?: "model" | "thinking",
	) => {
		setSaving((n) => n + 1);
		saves.current = saves.current.then(async () => {
			const saved = await ask(request, said?.lost);
			setSaving((n) => n - 1);
			if (!saved) return;
			notifyAgentModelsChanged();
			if (what) said?.saved(what);
		});
	};
	const models = catalog?.models ?? [];
	return {
		/** Undefined until the first answer. */
		catalog,
		error,
		saving: saving > 0,
		refresh,
		models,
		/** The saved model, also one that is not connected any more; "" follows Pi's own settings. */
		preferred: catalog?.default_model ?? "",
		about: catalog && modelText(catalog),
		/** The one that answers now. */
		effective: models.find((item) => item.id === catalog?.model),
		thinkingLevels: catalog?.available_thinking_levels ?? [],
		preferredThinking: catalog?.default_thinking_level ?? ("" as const),
		saveModel: (model: string) =>
			save(() => daemon.setAgentDefaultModel(model || null), "model"),
		saveThinking: (level: PiThinkingLevel | "") =>
			save(() => daemon.setAgentDefaultThinking(level || null), "thinking"),
		/** 권한 모드 a new conversation starts in: the catalog has one only on this computer (#2572). */
		savePermission: (mode: PiPermissionMode) =>
			save(async () => {
				await daemon.setDefaultPermissionMode(mode);
				return daemon.agentModels();
			}),
	};
}
