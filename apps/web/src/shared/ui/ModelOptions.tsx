import type { ModelSummary } from "@/shared/api";

export function ModelOptions({ models }: { models: readonly ModelSummary[] }) {
	return models.map((model) => (
		<option key={model.id} value={model.id}>
			{model.label}
		</option>
	));
}
