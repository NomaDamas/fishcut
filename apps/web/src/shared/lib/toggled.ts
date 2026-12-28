/** The set with `item` taken out when it is in, put in when it is not. */
export function toggled<T>(set: ReadonlySet<T>, item: T): Set<T> {
	const next = new Set(set);
	if (!next.delete(item)) next.add(item);
	return next;
}
