// The daemon opens an account sign-in on the person's screen itself, so the window never holds the address (#947, #2590).
import { networkWord } from "@fishcut/core/publishing";

/**
 * Opens an address in the person's default browser: the program in FISHCUT_BROWSER (given the address as its one
 * argument, no shell), else `open` on macOS or `xdg-open` on Linux. With FISHCUT_API_FAKE_ONLY=1 (tests) and no
 * FISHCUT_BROWSER it opens nothing, so a test never sends the real browser to a fake service. true, or why not.
 */
export async function openInBrowser(
	address: string,
	env: NodeJS.ProcessEnv = process.env,
): Promise<true | string> {
	const program =
		env.FISHCUT_BROWSER ||
		(env.FISHCUT_API_FAKE_ONLY === "1"
			? undefined
			: process.platform === "darwin"
				? "open"
				: process.platform === "linux"
					? "xdg-open"
					: undefined);
	if (!program) return "no browser program on this system";
	try {
		const child = Bun.spawn([program, address], {
			stdin: "ignore",
			stdout: "ignore",
			stderr: "ignore",
		});
		const code = await Promise.race([
			child.exited,
			Bun.sleep(10_000).then(() => "timeout" as const),
		]);
		if (code === "timeout") {
			child.kill();
			return `${program} did not return`;
		}
		return code === 0 ? true : `${program} ended with ${code}`;
	} catch (error) {
		return `${program} could not start (${networkWord(error)})`;
	}
}
