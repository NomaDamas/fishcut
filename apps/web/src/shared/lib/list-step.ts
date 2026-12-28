/** The item that an arrow key, Home or End goes to from item `at` of a list of `count` that wraps round; undefined for any other key. */
export function listStep(
	key: string,
	at: number,
	count: number,
): number | undefined {
	if (key === "ArrowDown" || key === "ArrowRight") return (at + 1) % count;
	if (key === "ArrowUp" || key === "ArrowLeft") return (at - 1 + count) % count;
	if (key === "Home") return 0;
	if (key === "End") return count - 1;
	return undefined;
}
