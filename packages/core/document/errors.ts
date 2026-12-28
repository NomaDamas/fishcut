// Structured validation errors. Commands reject a whole batch when the result has any.

export const ERROR_CODES = [
	"bad_json",
	"bad_type",
	"unknown_field",
	"missing_field",
	"schema",
	"version",
	"bad_id",
	"duplicate_id",
	"bad_time",
	"overlap",
	"out_of_range",
	"bad_value",
	"duplicate_layer",
	"missing_layer",
	"unknown_kind",
	"wrong_track",
	"kind_mismatch",
	"dangling_ref",
	"bad_source",
	"bad_keyframe",
	"bad_locator",
	"bad_edited",
	"bad_slot",
	"duplicate_main",
	"bad_main",
	"kind_not_on_main",
	"compound_cycle",
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

export interface ValidationError {
	/** Dotted path with array indexes, e.g. "tracks[0].segments[2].props.x". "" is the root. */
	readonly path: string;
	readonly code: ErrorCode;
	readonly message: string;
}

export class ErrorSink {
	readonly errors: ValidationError[] = [];

	add(path: string, code: ErrorCode, message: string): void {
		this.errors.push({ path, code, message });
	}

	addAll(errors: readonly ValidationError[]): void {
		this.errors.push(...errors);
	}

	get size(): number {
		return this.errors.length;
	}
}

export function joinPath(base: string, key: string | number): string {
	if (typeof key === "number") return `${base}[${key}]`;
	return base === "" ? key : `${base}.${key}`;
}
