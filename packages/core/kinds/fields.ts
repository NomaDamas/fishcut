// Field declarations. A kind declares its fields once; validation, defaults, the inspector and the AI
// all read the same declaration (describeFields gives it as plain JSON).
import {
	ErrorSink,
	joinPath,
	type Props,
	type ValidationError,
} from "../document/index.ts";
import type { Json } from "../kernel/index.ts";

interface FieldBase {
	readonly description: string;
	/** May be absent from stored props. Fields without a default should usually be optional or set by the creator. */
	readonly optional?: boolean;
}

export interface NumberField extends FieldBase {
	readonly type: "number";
	readonly default?: number;
	readonly min?: number;
	readonly max?: number;
	/** min is excluded (value must be greater). */
	readonly exclusiveMin?: boolean;
	readonly integer?: boolean;
	/** Can have a keyframe column. */
	readonly animatable?: boolean;
	readonly unit?: string;
}

export interface StringField extends FieldBase {
	readonly type: "string";
	readonly default?: string;
	/** Regular expression source the whole value must match. */
	readonly pattern?: string;
	readonly maxLength?: number;
}

export interface BooleanField extends FieldBase {
	readonly type: "boolean";
	readonly default?: boolean;
}

export interface EnumField extends FieldBase {
	readonly type: "enum";
	readonly values: readonly string[];
	readonly default?: string;
}

export type Field = NumberField | StringField | BooleanField | EnumField;
export type FieldSchema = { readonly [name: string]: Field };

// A field reads as its description and what limits it. `describeFields` prints the keys in the order they stand in,
// so `limits` keeps the order it is written in, between `type` and `description`.
type Limits<F extends Field> = Omit<F, "type" | "values" | "description">;

export const num = (
	description: string,
	limits: Limits<NumberField>,
): NumberField => ({ type: "number", ...limits, description });

export const str = (
	description: string,
	limits: Limits<StringField>,
): StringField => ({ type: "string", ...limits, description });

export const flag = (
	description: string,
	limits: Limits<BooleanField>,
): BooleanField => ({ type: "boolean", ...limits, description });

export const choice = (
	description: string,
	values: readonly string[],
	limits: Limits<EnumField>,
): EnumField => ({ type: "enum", values, ...limits, description });

export const OPTIONAL = { optional: true } as const;

export function checkValue(
	field: Field,
	value: unknown,
	path: string,
): ValidationError[] {
	const sink = new ErrorSink();
	checkInto(sink, field, value, path);
	return sink.errors;
}

function checkInto(
	sink: ErrorSink,
	field: Field,
	value: unknown,
	path: string,
): void {
	switch (field.type) {
		case "number": {
			if (typeof value !== "number" || !Number.isFinite(value)) {
				sink.add(path, "bad_type", "must be a finite number");
				break;
			}
			if (field.integer && !Number.isSafeInteger(value))
				sink.add(path, "bad_value", "must be an integer");
			const low =
				field.min !== undefined &&
				(field.exclusiveMin ? value <= field.min : value < field.min);
			const high = field.max !== undefined && value > field.max;
			if (low || high)
				sink.add(
					path,
					"out_of_range",
					`${value} is outside ${rangeText(field)}`,
				);
			break;
		}
		case "string":
			if (typeof value !== "string")
				sink.add(path, "bad_type", "must be a string");
			else if (field.maxLength !== undefined && value.length > field.maxLength)
				sink.add(
					path,
					"bad_value",
					`must be at most ${field.maxLength} characters`,
				);
			else if (
				field.pattern !== undefined &&
				!new RegExp(`^(?:${field.pattern})$`).test(value)
			)
				sink.add(path, "bad_value", `must match ${field.pattern}`);
			break;
		case "boolean":
			if (typeof value !== "boolean")
				sink.add(path, "bad_type", "must be a boolean");
			break;
		case "enum":
			if (typeof value !== "string" || !field.values.includes(value))
				sink.add(
					path,
					"bad_value",
					`must be one of ${field.values.join(", ")}`,
				);
			break;
	}
}

function rangeText(field: NumberField): string {
	const lo = field.min === undefined ? "-inf" : String(field.min);
	const hi = field.max === undefined ? "inf" : String(field.max);
	return `${field.exclusiveMin ? "(" : "["}${lo}, ${hi}]`;
}

/** Check a props object against a schema: unknown keys, missing required keys, each value. */
export function checkProps(
	schema: FieldSchema,
	props: { readonly [key: string]: unknown },
	path: string,
): ValidationError[] {
	const sink = new ErrorSink();
	for (const key of Object.keys(props))
		if (!Object.hasOwn(schema, key))
			sink.add(joinPath(path, key), "unknown_field", `unknown prop "${key}"`);
	for (const name of Object.keys(schema)) {
		const field = schema[name] as Field;
		const value = props[name];
		if (value === undefined) {
			if (!field.optional)
				sink.add(
					joinPath(path, name),
					"missing_field",
					`prop "${name}" is required`,
				);
			continue;
		}
		checkInto(sink, field, value, joinPath(path, name));
	}
	return sink.errors;
}

export function defaultsOf(schema: FieldSchema): Props {
	const out: Record<string, Json> = {};
	for (const [name, field] of Object.entries(schema))
		if (field.default !== undefined) out[name] = field.default;
	return out;
}

/** The declaration as plain JSON (for the inspector, CLI help and AI prompts). */
export function describeFields(schema: FieldSchema): Json {
	const out: Record<string, Json> = {};
	for (const [name, field] of Object.entries(schema)) {
		const entry: Record<string, Json> = {};
		for (const [k, v] of Object.entries(field))
			if (v !== undefined) entry[k] = v as Json;
		out[name] = entry;
	}
	return out;
}
