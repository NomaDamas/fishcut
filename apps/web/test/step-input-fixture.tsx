import { useState } from "react";
import { createRoot } from "react-dom/client";
import { Step, type StepStatus } from "../src/widgets/short-steps/ui/Step.tsx";

function UnpickedStep({
	id,
	checkedAtStart,
	status,
}: {
	id: string;
	checkedAtStart: boolean;
	status: StepStatus;
}) {
	const [picked, setPicked] = useState(false);
	const [checked, setChecked] = useState(checkedAtStart);
	return (
		<Step
			n={1}
			id={id}
			title="옵션"
			state=""
			open
			picked={picked}
			status={status}
			onActivate={() => setPicked(true)}
		>
			<label>
				<input
					type="checkbox"
					checked={checked}
					onChange={(event) => setChecked(event.currentTarget.checked)}
				/>
				{id}
			</label>
			<output data-picked={picked} data-checked={checked}>
				{String(checked)}
			</output>
		</Step>
	);
}

const root = document.getElementById("root");
if (root)
	createRoot(root).render(
		(["done", "blocked", "todo", "stale"] as const).flatMap((status) =>
			[true, false].map((checkedAtStart) => {
				const id = `${status}-${checkedAtStart}`;
				return (
					<UnpickedStep
						key={id}
						id={id}
						checkedAtStart={checkedAtStart}
						status={status}
					/>
				);
			}),
		),
	);
