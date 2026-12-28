import { type ReactNode, type SelectHTMLAttributes, useState } from "react";
import { type ModelSummary, useLoadModels } from "@/shared/api";
import { ModelMissingRow } from "./ModelMissingRow.tsx";
import { ModelOptions } from "./ModelOptions.tsx";
import { TaskProviderModels } from "./ProviderBrowser.tsx";
import { Select } from "./Select.tsx";

/** The models that can do a task, and the one picked for it ("" is the default one); `kept` is a pick the caller keeps. */
export function useTaskModels(
	capability: string,
	kept?: readonly [string, (id: string) => void],
) {
	const [models, setModels] = useState<ModelSummary[]>([]);
	const own = useState("");
	const [model, setModel] = kept ?? own;
	const [revision, setRevision] = useState(0);
	useLoadModels(capability, setModels, revision);
	return {
		capability,
		models,
		model,
		setModel,
		/** Picks a model the provider browser found: it joins the list. */
		choose: (m: ModelSummary) => {
			setModels((old) => [...old.filter((x) => x.id !== m.id), m]);
			setModel(m.id);
		},
		reload: () => setRevision((n) => n + 1),
	};
}

/** The model list of a task, with the way to more of its models under it. */
export function ModelField({
	task,
	label,
	...select
}: {
	task: ReturnType<typeof useTaskModels>;
	label: ReactNode;
	labelClass?: string;
	"data-testid": string;
} & Omit<SelectHTMLAttributes<HTMLSelectElement>, "value" | "onChange">) {
	const used = task.models.find((m) =>
		task.model ? m.id === task.model : m.default_for.length > 0,
	);
	return (
		<>
			<Select
				{...select}
				label={<span>{label}</span>}
				value={task.model}
				onPick={task.setModel}
			>
				<option value="">기본</option>
				<ModelOptions models={task.models} />
			</Select>
			{used?.state === "missing" ? (
				<ModelMissingRow model={used} onComplete={task.reload} />
			) : null}
			<TaskProviderModels capability={task.capability} onSelect={task.choose} />
		</>
	);
}
