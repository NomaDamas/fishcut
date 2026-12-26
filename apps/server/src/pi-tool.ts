import type { ImageContent } from "@earendil-works/pi-ai";
import type {
	ExtensionToolContext,
	ToolDefinition,
	ToolExecutionMode,
} from "@earendil-works/pi-coding-agent";
import type { Json } from "@fishcut/core/kernel";
import Type, { type Static, type TObject, type TSchema } from "typebox";
import { ApiError, safeDiagnostic } from "./errors.ts";

/** A refusal whose code and message go to the model as they are. */
export class ToolFailure extends Error {
	constructor(
		readonly code: string,
		message: string,
	) {
		super(message);
	}
}

/** A result with pictures: the model gets them as image parts, `details` and the text part only `result`. */
export class WithPictures {
	constructor(
		readonly result: Json,
		readonly pictures: readonly ImageContent[],
	) {}
}

/** A tool whose parameters are exactly `fields` (no others). */
export function tool<F extends Record<string, TSchema>>(
	name: string,
	label: string,
	description: string,
	fields: F,
	run: (
		params: Static<TObject<F>>,
		signal: AbortSignal | undefined,
		context: ExtensionToolContext,
	) => Json | WithPictures | Promise<Json | WithPictures>,
	options: { executionMode?: ToolExecutionMode } = {},
): ToolDefinition<TObject<F>> {
	return {
		name,
		label,
		description,
		promptSnippet: description,
		parameters: Type.Object(fields, { additionalProperties: false }),
		executionMode: options.executionMode ?? "sequential",
		async execute(_id, params, signal, _onUpdate, context) {
			let result: Json;
			let pictures: readonly ImageContent[] = [];
			try {
				signal?.throwIfAborted();
				const made = await run(params, signal, context);
				if (made instanceof WithPictures) ({ result, pictures } = made);
				else result = made;
			} catch (error) {
				const code =
					error instanceof ToolFailure
						? error.code
						: error instanceof ApiError
							? error.body.code
							: signal?.aborted
								? "aborted"
								: "tool_failed";
				const detail =
					error instanceof ToolFailure
						? undefined
						: safeDiagnostic(error, 300) || undefined;
				result = {
					ok: false,
					code,
					message:
						error instanceof ToolFailure
							? error.message
							: detail
								? `The project could not complete this action (${detail}). Inspect its current revision before retrying.`
								: "The project could not complete this action. Inspect its current revision before retrying.",
					...(detail ? { detail } : {}),
				};
			}
			return {
				content: [{ type: "text", text: JSON.stringify(result) }, ...pictures],
				details: result,
				isError: (result as { ok?: unknown } | null)?.ok === false,
			};
		},
	};
}
