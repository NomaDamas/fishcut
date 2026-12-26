// One sample sound at a time in the whole app (미리듣기 of a service voice, 시험 듣기 of a script line): starting
// one stops the one before it. Each player gives its own stop function and drops it when it ends.
type Stop = () => void;
let current: Stop | null = null;

/** `stop` becomes the sound playing now; the one before it is stopped first. */
export function takeSound(stop: Stop): void {
	const before = current;
	current = stop;
	before?.();
}

/** Is `stop` still the sound playing now (no other sound took over)? */
export function holdsSound(stop: Stop): boolean {
	return current === stop;
}

/** `stop` is over: it no longer counts as the sound playing now. */
export function dropSound(stop: Stop): void {
	if (current === stop) current = null;
}
