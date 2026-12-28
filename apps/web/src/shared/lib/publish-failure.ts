// What the screen says about a publishing failure (#2223): next to the sentence of `errorMessage`, the publish record it
// names and the facts the daemon kept (`@fishcut/core/publishing/failure`: the step, why, whether it was published, when to
// try again, the service's numbers). The terminal prints the same facts in English. A record written before #2223 has no
// facts and shows its sentence alone.
import {
	factsText,
	failureLines,
	type PublishFailure,
	readFailure,
	readServiceFacts,
} from "@fishcut/core/publishing/failure";

const field = (value: unknown, name: string): unknown =>
	typeof value === "object" && value !== null
		? (value as { [key: string]: unknown })[name]
		: undefined;

/**
 * The facts an error carries: a stored error (`failure`), a daemon answer (`body.details.failure`), or a failed job, whose own
 * `failure` (#2222) holds them as its `details`.
 */
const failureIn = (error: unknown): PublishFailure | undefined => {
	const told = field(field(field(error, "body"), "details"), "failure");
	return (
		readFailure(field(error, "failure")) ??
		readFailure(told) ??
		readFailure(field(told, "details"))
	);
};

/** The facts as labeled Korean lines; none when the error carries none. */
export function publishFailureLines(error: unknown): string[] {
	const failure = failureIn(error);
	return failure ? failureLines(failure, "ko") : [];
}

/** ` (HTTP 400, code 4)`: the service's numbers behind a short sentence, or nothing. */
export function publishNumbers(error: unknown): string {
	// a line of a sync keeps the numbers beside its code
	const facts =
		failureIn(error)?.service ?? readServiceFacts(field(error, "service"));
	const numbers = factsText(facts);
	return numbers ? ` (${numbers})` : "";
}

/**
 * The sentence of a failed publish job, with the record its text (`job.error`) names: the table's sentence for a code holds no id, and
 * the person needs to know which record stopped the upload or holds its details.
 */
export function publishJobError(sentence: string, text: string): string {
	const id = /publish record (pub_[A-Za-z0-9_-]+)/.exec(text)?.[1];
	return id && !sentence.includes(id)
		? `${sentence} (게시 기록 ${id})`
		: sentence;
}
