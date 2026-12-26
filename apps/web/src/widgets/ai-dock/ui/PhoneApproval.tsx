// One paid step Pi waits with, in the prompt's own place on a phone (#2520): what it is and the most it can cost, then
// 거절 and 1회 승인. Nothing else can be sent until the person has answered.
import { PhoneButton, thickGlass } from "@/shared/ui";
import { approvalCost, approvalWork, dollars } from "../lib/approval-text.ts";
import {
	APPROVAL_ANSWERED,
	type ApprovalProps,
	useApproval,
} from "../model/use-approval.ts";
import s from "./PhoneApproval.module.css";

/** The card comes up under the finger, where 중지 was: a tap that was on its way there is no answer. */
const ARMED_AFTER_MS = 700;

export function PhoneApproval(props: ApprovalProps) {
	const { approval } = props;
	const { state, open, error, submit } = useApproval(props, ARMED_AFTER_MS);
	const { provider, model, estimated_usd, max_cost_usd } = approval;
	const cost = approvalCost(approval);
	const once = "이번 한 번만 승인합니다.";
	return (
		<section
			className={`${s.approval} ${thickGlass}`}
			aria-label="유료 생성 1회 확인"
			aria-busy={state === "sending"}
			data-testid="pi-production-approval"
		>
			<h2>{[approvalWork(approval), cost].filter(Boolean).join(", ")}</h2>
			<p>{[provider, model].filter(Boolean).join(", ")}</p>
			<p>
				{cost === null
					? `비용을 미리 알 수 없습니다. ${once}`
					: max_cost_usd !== undefined && estimated_usd !== undefined
						? `예상 ${dollars(estimated_usd)}, ${once}`
						: once}
			</p>
			{state === "ready" || state === "sending" ? (
				<div className={s.answers}>
					<PhoneButton disabled={!open} onClick={() => void submit(false)}>
						거절
					</PhoneButton>
					<PhoneButton
						variant="primary"
						disabled={!open}
						onClick={() => void submit(true)}
					>
						1회 승인
					</PhoneButton>
				</div>
			) : (
				<p role="status">{APPROVAL_ANSWERED[state]}</p>
			)}
			{error && (
				<p role="alert" className={s.error}>
					응답을 확인할 수 없습니다: {error} 같은 승인 요청을 다시 확인하세요.
				</p>
			)}
		</section>
	);
}
