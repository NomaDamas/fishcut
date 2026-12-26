// Exit codes of answers that came back fine and tell of a failure (#2222). The daemon did what it was asked (it checked
// the key, read the search), so the answer is `ok: true`, but what the person wanted did not happen: the output stays
// as it is and the exit code is 1, so that a script does not go on as if it had.

type Fields = { readonly [key: string]: unknown };
const fields = (value: unknown): Fields =>
	typeof value === "object" && value !== null ? (value as Fields) : {};
const list = (value: unknown): readonly unknown[] =>
	Array.isArray(value) ? value : [];

/** `keys test`: a key that was checked and is not connected. A key without a free check was not checked: no failure. */
export const keyCheckFailed = (answer: Fields, name?: string): boolean =>
	list(answer.keys)
		.map(fields)
		.some(
			(key) =>
				(name === undefined || key.name === name) &&
				key.last !== null &&
				key.last !== undefined &&
				fields(key.last).state !== "connected",
		);

/** `providers refresh`: the list could not be read. `notice` is a remark about a list that was read. */
export const providerRefreshFailed = (answer: Fields): boolean => {
	const error = fields(answer.provider).error;
	return (
		error !== null && error !== undefined && fields(error).code !== "notice"
	);
};

/** `discover search|status`: the search failed or was stopped. `discover refresh`: an account could not be read. */
export function discoverFailed(
	sub: string | undefined,
	answer: Fields,
): boolean {
	if (sub === "refresh")
		return list(answer.results)
			.map(fields)
			.some((account) => account.ok === false);
	if (sub !== "search" && sub !== "status") return false;
	const status = fields(answer.search).status;
	return status === "failed" || status === "canceled";
}

/** `library.install_starter` ends `done` with the sounds that came; the ones that did not are in `failed`. */
export const starterFailures = (
	result: unknown,
): { readonly id: string; readonly error: string }[] =>
	list(fields(result).failed)
		.map(fields)
		.map((one) => ({ id: String(one.id), error: String(one.error) }));
