// A video that is still a conversation (#2520): Pi asks and plans, and makes the project when there is something to put in
// it. Then the page becomes that video's page, with the conversation going on in it (#2241).
import { splitRequest } from "@fishcut/core/agent";
import type { ReactNode } from "react";
import {
	BackIcon,
	PhoneBar,
	type PhoneEnter,
	PhoneIconButton,
	PhoneScreen,
} from "@/shared/ui";
import {
	type PhoneAi,
	PhoneConversation,
	PhoneFoot,
	startedKeyOf,
	useConversation,
} from "@/widgets/ai-dock";
import s from "./MobileProject.module.css";

export function PhoneNewVideo({
	ai,
	locked,
	conversationId,
	enter,
	onBack,
	onCreated,
}: {
	ai: PhoneAi;
	/** In the conversation's place while this phone may not use the AI 작업실. */
	locked: ReactNode;
	conversationId: string;
	enter: PhoneEnter;
	onBack(): void;
	onCreated(projectId: string): void;
}) {
	const talk = useConversation({
		projectId: undefined,
		conversationId,
		inputKey: startedKeyOf(conversationId),
		startsVideo: ai.allowed,
		workspacePhone: false,
		inputs: ai.inputs,
		setInputs: ai.setInputs,
		activity: ai.activity,
		onCreated,
	});
	const first = talk.agent?.messages.find((m) => m.role === "user")?.text;
	const asked = first ? splitRequest(first).text : talk.input.sent;
	return (
		<PhoneScreen enter={enter} data-testid="phone-new-video">
			<PhoneBar
				over
				lead={
					<PhoneIconButton
						floats
						label="뒤로"
						data-testid="back-to-projects"
						onClick={onBack}
					>
						<BackIcon />
					</PhoneIconButton>
				}
				title={asked ?? "새 영상"}
				sub={asked ? "새 영상" : undefined}
			/>
			<div className={s.body}>
				{ai.allowed ? (
					<PhoneConversation
						talk={talk}
						projectId={undefined}
						conversationId={conversationId}
						question="어떤 영상을 만들까요?"
					/>
				) : (
					<PhoneFoot>{locked}</PhoneFoot>
				)}
			</div>
		</PhoneScreen>
	);
}
