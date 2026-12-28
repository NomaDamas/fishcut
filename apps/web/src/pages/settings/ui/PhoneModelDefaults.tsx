// 기본 모델 and 기본 추론 강도 on a phone (#2715): the same two defaults the Mac's settings change, so its AI 작업실 uses them
// too. The daemon takes them from a device the Mac allowed.
import { useId } from "react";
import {
	LoaderIcon,
	PhoneButton,
	PhoneFieldRow,
	SparklesIcon,
	ThinkingIcon,
	usePhoneNotice,
} from "@/shared/ui";
import { AgentModelPicker } from "@/shared/ui/AgentModelPicker.tsx";
import { AgentThinkingPicker } from "@/shared/ui/AgentThinkingPicker.tsx";
import { useModelDefaults } from "../model/use-model-defaults.ts";
import s from "./PhoneSettings.module.css";

const SAVED = {
	model: "기본 모델을 바꿨습니다",
	thinking: "기본 추론 강도를 바꿨습니다",
};

export function PhoneModelDefaults() {
	const heading = useId();
	const notify = usePhoneNotice();
	const defaults = useModelDefaults({
		saved: (what) => notify({ text: SAVED[what] }),
		lost: (text) => notify({ text, failed: true }),
	});
	const { catalog, models, preferred, thinkingLevels, about } = defaults;
	return (
		<fieldset
			aria-labelledby={heading}
			className={s.group}
			data-testid="phone-model-defaults"
		>
			<h2 id={heading}>AI 작업실</h2>
			<PhoneFieldRow icon={<SparklesIcon />} name="기본 모델">
				{models.length > 0 || preferred ? (
					<AgentModelPicker
						compact
						label="기본 모델"
						automatic="Pi 설정 따르기"
						effective={defaults.effective?.label}
						models={models}
						providers={catalog?.providers}
						value={preferred}
						disabled={defaults.saving}
						onChange={defaults.saveModel}
					/>
				) : (
					<span role="status">
						{catalog ? (
							"연결한 모델 없음"
						) : defaults.error ? (
							"읽지 못함"
						) : (
							<>
								<LoaderIcon spinning inline size={12} /> 불러오는 중
							</>
						)}
					</span>
				)}
			</PhoneFieldRow>
			{(thinkingLevels.length > 0 || defaults.preferredThinking) && (
				<PhoneFieldRow icon={<ThinkingIcon />} name="기본 추론 강도">
					<AgentThinkingPicker
						label="기본 추론 강도"
						automatic="Pi 설정 따르기"
						effective={catalog?.thinking_level}
						levels={thinkingLevels}
						value={defaults.preferredThinking}
						disabled={defaults.saving}
						onChange={defaults.saveThinking}
					/>
				</PhoneFieldRow>
			)}
			{defaults.error ? (
				<div className={s.failed} role="alert">
					<p>{defaults.error}</p>
					<PhoneButton onClick={defaults.refresh}>다시 읽기</PhoneButton>
				</div>
			) : (
				<p>
					{about?.warn ? about.text : "Mac의 AI 작업실도 이 기본값을 씁니다."}
				</p>
			)}
		</fieldset>
	);
}
