// Default exports start with the revision, then distinguish another document by its short hash.
// Numbered alternatives preserve files at either name. User-named exports use just the numbered sequence.
export function* numberedNames(stem: string, ext: string): Generator<string> {
	yield stem + ext;
	for (let number = 2; ; number++) yield `${stem}-${number}${ext}`;
}

export function* defaultNames(
	stem: string,
	revision: number,
	ext: string,
	hash: string,
): Generator<string> {
	const base = `${stem}-r${revision}`;
	yield base + ext;
	yield* numberedNames(`${base}-${hash.slice(0, 8)}`, ext);
}
