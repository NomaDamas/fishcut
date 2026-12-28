// What goes with a prompt on a phone (#2520): pictures and videos, one straight from the camera, the place in the video the
// player stands at, and the model that answers and how deep it thinks.
import { minuteText } from "@/shared/lib";
import {
	AppCameraIcon,
	LoaderIcon,
	MediaIcon,
	PhoneFieldRow,
	PhoneFileRow,
	PhoneRow,
	PhoneSheet,
	PlayIcon,
	SparklesIcon,
	ThinkingIcon,
} from "@/shared/ui";
import { AgentModelPicker } from "@/shared/ui/AgentModelPicker.tsx";
import { AgentThinkingPicker } from "@/shared/ui/AgentThinkingPicker.tsx";
import type { Conversation } from "../model/use-conversation.ts";
import type { PhonePlace } from "./PhoneConversation.tsx";

type ModelTalk = Pick<
	Conversation,
	| "agentError"
	| "availableThinking"
	| "defaultLabel"
	| "explicit"
	| "explicitThinking"
	| "inheritedThinking"
	| "models"
	| "patchInput"
	| "running"
	| "sending"
>;

/** The model of this conversation and its 추론 강도, where it has more than one; the lists open over the sheet. */
export function PhoneModelRows({ talk }: { talk: ModelTalk }) {
	const { models, explicit, defaultLabel, availableThinking } = talk;
	const disabled = talk.running || talk.sending;
	return (
		<>
			<PhoneFieldRow icon={<SparklesIcon />} name="모델">
				{models?.models.length ? (
					<AgentModelPicker
						compact
						glass
						label="모델"
						automatic="기본값 사용"
						effective={defaultLabel ?? "미설정"}
						models={models.models}
						providers={models.providers}
						value={explicit ?? ""}
						disabled={disabled}
						onChange={(id) => talk.patchInput({ model: id || null })}
					/>
				) : (
					<span role="status">
						{models ? (
							"연결한 모델 없음"
						) : talk.agentError ? (
							"읽지 못함"
						) : (
							<>
								<LoaderIcon spinning inline size={12} /> 불러오는 중
							</>
						)}
					</span>
				)}
			</PhoneFieldRow>
			{(availableThinking.length > 1 || talk.explicitThinking) && (
				<PhoneFieldRow icon={<ThinkingIcon />} name="추론 강도">
					<AgentThinkingPicker
						glass
						label="추론 강도"
						automatic="기본값 사용"
						effective={talk.inheritedThinking}
						levels={availableThinking}
						value={talk.explicitThinking ?? ""}
						disabled={disabled}
						onChange={(level) =>
							talk.patchInput({ thinkingLevel: level || null })
						}
					/>
				</PhoneFieldRow>
			)}
		</>
	);
}

export function PhoneAddSheet({
	talk,
	onClose,
	onFiles,
	place,
}: {
	talk: ModelTalk;
	onClose(): void;
	/** Without it the conversation takes no picture or video (a 분석 프로젝트, #2542). */
	onFiles?: ((files: File[]) => void) | undefined;
	place?: PhonePlace | undefined;
}) {
	const take = (files: File[]) => {
		onClose();
		onFiles?.(files);
	};
	const at = place?.current() ?? 0;
	return (
		<PhoneSheet title="더 넣기" onClose={onClose} data-testid="phone-add">
			{onFiles && (
				<>
					<PhoneFileRow
						icon={<MediaIcon />}
						label="사진 또는 영상 첨부"
						accept="image/*,video/*"
						multiple
						onFiles={take}
					>
						사진이나 영상
					</PhoneFileRow>
					<PhoneFileRow
						icon={<AppCameraIcon />}
						label="카메라로 찍어 첨부"
						accept="image/*,video/*"
						capture="environment"
						onFiles={take}
					>
						카메라
					</PhoneFileRow>
				</>
			)}
			{place && (
				<PhoneRow
					icon={<PlayIcon />}
					end={minuteText(at)}
					onClick={() => {
						place.pin(at);
						onClose();
					}}
				>
					지금 위치
				</PhoneRow>
			)}
			<PhoneModelRows talk={talk} />
		</PhoneSheet>
	);
}
