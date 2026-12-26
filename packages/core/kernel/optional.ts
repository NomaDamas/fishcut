/** The entries of `values` that are truthy, to spread into an object whose other keys are left out when empty. */
export function truthy<T extends Record<string, unknown>>(
	values: T,
): { [K in keyof T]?: Exclude<T[K], undefined | null | false | 0 | ""> } {
	return Object.fromEntries(Object.entries(values).filter(([, v]) => v)) as {
		[K in keyof T]?: Exclude<T[K], undefined | null | false | 0 | "">;
	};
}

/** The entries of `values` that are not undefined, to spread into an object whose other keys are left out when unset. */
export function defined<T extends Record<string, unknown>>(
	values: T,
): { [K in keyof T]?: Exclude<T[K], undefined> } {
	return Object.fromEntries(
		Object.entries(values).filter(([, v]) => v !== undefined),
	) as { [K in keyof T]?: Exclude<T[K], undefined> };
}
