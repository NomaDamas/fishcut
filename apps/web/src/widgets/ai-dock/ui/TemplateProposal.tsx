// The two parts of 영상 분석's conversation that are not words (#2542): the 살펴본 컷, and the agent's 구성 제안 with the
// 「템플릿 만들기」 button. Both are drawn from typed data and never from what the agent wrote.
import type { PiLookedCut, PiTemplateProposal } from "@fishcut/core/protocol";
import { proposalRows } from "@fishcut/core/templates";
import { useRef, useState } from "react";
import { errorMessage } from "@/shared/lib";
import { Button } from "@/shared/ui";
import s from "./TemplateProposal.module.css";

const seconds = (us: number) => (us / 1e6).toFixed(1);

/** The 살펴본 컷 after one message. Only the daemon's own addresses are drawn. */
export function LookedCuts({ cuts }: { cuts: readonly PiLookedCut[] }) {
	const own = cuts.filter(({ url }) => /^\/api\/[^\\]*$/.test(url));
	if (own.length === 0) return null;
	return (
		<ul className={s.cuts} aria-label="살펴본 컷">
			{own.map((cut) => (
				<LookedCut key={cut.url} {...cut} />
			))}
		</ul>
	);
}

/** One cut: its first frame and its 제작 방식. The place of a picture that is not there any more stays. */
function LookedCut({ cut, url, label }: PiLookedCut) {
	const [missing, setMissing] = useState(false);
	const number = `컷 ${cut}`;
	return (
		<li data-cut={cut}>
			{missing ? (
				<span
					className={s.still}
					role="img"
					aria-label={`${number}, 그림 없음`}
				/>
			) : (
				<img
					className={s.still}
					src={url}
					alt={number}
					loading="lazy"
					decoding="async"
					onError={() => setMissing(true)}
				/>
			)}
			<span>{label ?? number}</span>
		</li>
	);
}

export function TemplateProposal({
	proposal,
	disabled = false,
	onMake,
}: {
	proposal: PiTemplateProposal;
	/** While the agent works. */
	disabled?: boolean;
	/** Makes and installs the template; absent where this client may not install a skill, which then has no button. */
	onMake?: (id: string) => Promise<void>;
}) {
	return <Proposal key={proposal.id} {...{ proposal, disabled, onMake }} />;
}

function Proposal({
	proposal,
	disabled,
	onMake,
}: {
	proposal: PiTemplateProposal;
	disabled: boolean;
	onMake: ((id: string) => Promise<void>) | undefined;
}) {
	const { id, name, steps, made } = proposal;
	const card = useRef<HTMLElement>(null);
	const busy = useRef(false);
	const [state, setState] = useState<"ready" | "sending" | "sent">("ready");
	const [error, setError] = useState<string | null>(null);
	const make = async (send: NonNullable<typeof onMake>) => {
		if (busy.current) return;
		busy.current = true;
		setState("sending");
		setError(null);
		try {
			await send(id);
			// the button leaves with the answer; whoever was on it stays with the steps
			if (card.current?.contains(document.activeElement))
				card.current.focus({ preventScroll: true });
			setState("sent");
		} catch (e) {
			setState("ready");
			setError(errorMessage(e));
		} finally {
			busy.current = false;
		}
	};
	const done = made || state === "sent";
	return (
		<section
			ref={card}
			tabIndex={-1}
			className={s.proposal}
			aria-label="구성 제안"
			aria-busy={state === "sending"}
			data-testid="template-proposal"
		>
			<ol>
				{steps.map((step, i) => (
					// biome-ignore lint/suspicious/noArrayIndexKey: the steps of one proposal never change, and two may share a cut.
					<li key={i}>
						<span className={s.time}>
							{seconds(step.start_us)}-{seconds(step.end_us)}초
						</span>
						<strong>{step.label}</strong>
						<span>{step.rule}</span>
					</li>
				))}
			</ol>
			{/* what the button installs: always open, since a person approves what they can read */}
			<dl>
				{proposalRows(proposal).map((row) => (
					<div key={row.name}>
						<dt>{row.name}</dt>
						{row.texts.map((text, i) => (
							// biome-ignore lint/suspicious/noArrayIndexKey: the texts of one proposal never change, and two may be equal.
							<dd key={i}>
								<bdi>{text}</bdi>
							</dd>
						))}
					</div>
				))}
			</dl>
			<div className={s.answer}>
				{!done && onMake && (
					<Button
						variant="primary"
						disabled={disabled || state === "sending"}
						focusableWhenDisabled
						onClick={() => void make(onMake)}
					>
						템플릿 만들기
					</Button>
				)}
				<span className={s.name}>@{name}</span>
				<span className={s.name} role="status">
					{done ? "템플릿 만듦" : ""}
				</span>
			</div>
			{error && (
				<p className="warn" role="alert">
					{error}
				</p>
			)}
		</section>
	);
}
