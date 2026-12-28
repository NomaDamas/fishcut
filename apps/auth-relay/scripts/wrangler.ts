// The pinned wrangler with the account's key, for the relay's deploy and secrets (README "배포"):
//   agents-env run CLOUDFLARE_EMAIL CLOUDFLARE_API_KEY -- bun apps/auth-relay/scripts/wrangler.ts <wrangler args>
// It finds the account of the relay's zone (so wrangler does not ask which account when the key sees several), runs
// wrangler in apps/auth-relay with stdin passed through (a `secret put` reads its value there), and hides the
// account id, the zone id and the email in what wrangler prints.
import { join } from "node:path";
import { Cloudflare, MISSING } from "./cloudflare.ts";

export const WRANGLER = "wrangler@4.156.0";
const DIR = join(import.meta.dir, "..");

/** Replaces each of `hide` (when not empty) in `text` with a mark. */
export function redact(text: string, hide: string[]): string {
	let out = text;
	for (const h of hide.filter((x) => x.length >= 4))
		out = out.replaceAll(h, "<hidden>");
	return out;
}

async function pipe(
	stream: ReadableStream<Uint8Array>,
	to: NodeJS.WriteStream,
	hide: string[],
): Promise<void> {
	const decoder = new TextDecoder();
	let rest = "";
	for await (const chunk of stream) {
		rest += decoder.decode(chunk, { stream: true });
		const cut = rest.lastIndexOf("\n");
		if (cut < 0) continue;
		to.write(redact(rest.slice(0, cut + 1), hide));
		rest = rest.slice(cut + 1);
	}
	if (rest) to.write(redact(rest, hide));
}

if (import.meta.main) {
	if (!Cloudflare.has(process.env)) {
		console.error(MISSING);
		process.exit(2);
	}
	const zone = await new Cloudflare(process.env).zone();
	if (typeof zone === "string") {
		console.error(zone);
		process.exit(1);
	}
	const hide = [zone.account, zone.id, process.env.CLOUDFLARE_EMAIL ?? ""];
	const proc = Bun.spawn(["bunx", WRANGLER, ...process.argv.slice(2)], {
		cwd: DIR,
		env: {
			...process.env,
			CLOUDFLARE_ACCOUNT_ID: zone.account,
			WRANGLER_SEND_METRICS: "false",
		},
		stdin: "inherit",
		stdout: "pipe",
		stderr: "pipe",
	});
	await Promise.all([
		pipe(proc.stdout, process.stdout, hide),
		pipe(proc.stderr, process.stderr, hide),
	]);
	process.exit(await proc.exited);
}
