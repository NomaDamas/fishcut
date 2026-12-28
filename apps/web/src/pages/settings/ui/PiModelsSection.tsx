// The AI 작업실 모델 card of 모델과 연결: the model, the thinking level and the permission mode a new conversation starts with
// (#1956, #2585, #2572). The pickers stay usable while a pick is saved, and keep the focus.
import { LoaderIcon } from "@/shared/ui";
import { AgentModelPicker } from "@/shared/ui/AgentModelPicker.tsx";
import { AgentThinkingPicker } from "@/shared/ui/AgentThinkingPicker.tsx";
import { PermissionModePicker } from "@/shared/ui/PermissionModePicker.tsx";
import { useModelDefaults } from "../model/use-model-defaults.ts";
import s from "./PiModelsSection.module.css";
import { SettingCard, SettingRow } from "./SettingRow.tsx";

export function PiModelsSection() {
	const {
		catalog,
		error,
		models,
		preferred,
		about,
		effective,
		thinkingLevels,
		preferredThinking,
		saveModel,
		saveThinking,
		savePermission,
	} = useModelDefaults();
	return (
		<SettingCard title="AI 작업실 모델">
			<SettingRow
				name="기본 모델"
				description={
					error ? (
						<span role="alert" className="warn">
							{error}
						</span>
					) : (
						<span role="status" className={about?.warn ? "warn" : undefined}>
							{about?.text ?? (
								<>
									<LoaderIcon spinning inline size={12} /> 모델을 읽는 중…
								</>
							)}
						</span>
					)
				}
			>
				<div className={s.picker}>
					<AgentModelPicker
						label="AI 작업실 기본 모델"
						testId="agent-default-model"
						value={preferred}
						automatic="Pi 설정 따르기"
						effective={effective?.label}
						models={models}
						providers={catalog?.providers}
						disabled={!models.length && !preferred}
						onChange={saveModel}
					/>
				</div>
			</SettingRow>
			{thinkingLevels.length > 0 || preferredThinking ? (
				<SettingRow
					name="기본 추론 강도"
					description="높을수록 오래 생각하고 답합니다."
				>
					<div className={s.picker}>
						<AgentThinkingPicker
							label="AI 작업실 기본 추론 강도"
							testId="agent-default-thinking"
							levels={thinkingLevels}
							value={preferredThinking}
							automatic="Pi 설정 따르기"
							effective={catalog?.thinking_level}
							onChange={saveThinking}
						/>
					</div>
				</SettingRow>
			) : null}
			{catalog?.default_permission_mode ? (
				<SettingRow
					name="기본 권한 모드"
					description="새 대화에 적용합니다. 이미 시작한 대화는 바뀌지 않습니다."
				>
					<div className={s.picker}>
						<PermissionModePicker
							label="AI 작업실 기본 권한 모드"
							testId="agent-default-permission"
							value={catalog.default_permission_mode}
							onChange={savePermission}
						/>
					</div>
				</SettingRow>
			) : null}
		</SettingCard>
	);
}
