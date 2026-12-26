// The roles and devices a script style's `structure[]` steps are written in (glossary 「구성 단계의 역할과 장치」,
// #1887). structure-vocabulary.json is the one list; the registry refuses a step with a role or device that is not in
// it (registry.ts), and the glossary check (scripts/proof/lib/glossary-check.ts) keeps each `term` equal to the head
// word of its glossary row. `other` is only a note in the annotation work and is not a role.
// Pure and without imports of the document or the registry, which import this.
import data from "./structure-vocabulary.json" with { type: "json" };

/** One word of the vocabulary: the id a style file writes and its Korean glossary head word. */
export interface StepWord {
	readonly id: string;
	readonly term: string;
}

const vocabulary = data as unknown as {
	readonly roles: readonly StepWord[];
	readonly devices: readonly StepWord[];
};

/** What a step does for the viewer; every step has exactly one (`structure[].role`). */
export const STEP_ROLES: readonly StepWord[] = vocabulary.roles;
/** How a step holds or reconnects the viewer; a step has none or several (`structure[].devices`). */
export const STEP_DEVICES: readonly StepWord[] = vocabulary.devices;

export const isStepRole = (id: unknown): boolean =>
	STEP_ROLES.some((r) => r.id === id);
export const isStepDevice = (id: unknown): boolean =>
	STEP_DEVICES.some((d) => d.id === id);
