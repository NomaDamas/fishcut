import { Button } from "@/shared/ui";
import { approvalWork } from "../lib/approval-text.ts";
import {
	APPROVAL_ANSWERED,
	type ApprovalProps,
	useApproval,
} from "../model/use-approval.ts";
import s from "./AiDock.module.css";

export function ProductionApproval(props: ApprovalProps) {
	return (
		<ApprovalRequest
			key={`${props.projectId}:${props.approval.id}`}
			{...props}
		/>
	);
}

function ApprovalRequest(props: ApprovalProps) {
	const { approval } = props;
	const { state, open, error, submit } = useApproval(props);

	return (
		<section
			className={s.approval}
			aria-label="유료 생성 1회 확인"
			aria-busy={state === "sending"}
			data-testid="pi-production-approval"
		>
			<h3>유료 생성 1회 확인</h3>
			<p>
				{approvalWork(approval)} · <code>{approval.model}</code>
			</p>
			{(approval.provider !== undefined ||
				approval.estimated_usd !== undefined ||
				approval.max_cost_usd !== undefined) && (
				<div>
					{approval.provider && <p>제공자 {approval.provider}</p>}
					<p>
						예상 비용{" "}
						{approval.estimated_usd === undefined
							? "알 수 없음"
							: `USD ${approval.estimated_usd}`}
					</p>
					{approval.max_cost_usd !== undefined && (
						<p>1회 비용 한도 USD {approval.max_cost_usd}</p>
					)}
				</div>
			)}
			{state === "ready" || state === "sending" ? (
				<div>
					<Button
						variant="primary"
						disabled={!open}
						onClick={() => void submit(true)}
					>
						1회 승인
					</Button>
					<Button disabled={!open} onClick={() => void submit(false)}>
						거절
					</Button>
				</div>
			) : (
				<p role="status">{APPROVAL_ANSWERED[state]}</p>
			)}
			{error && (
				<p role="alert">
					응답을 확인할 수 없습니다: {error} 같은 승인 요청을 다시 확인하세요.
				</p>
			)}
		</section>
	);
}
