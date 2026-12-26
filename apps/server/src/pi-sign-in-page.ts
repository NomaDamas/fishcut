// The page that shows the person the code of an account sign-in (#2794), for a service that asks to type it (GitHub). A
// window of Fishcut never gets the code (pi-sign-in.ts), so the daemon opens this page in the default browser instead of
// the service's address, and the page leads there. It is one random path on 127.0.0.1, gone when the sign-in ends.
import { randomBytes } from "node:crypto";

export interface CodePage {
	readonly url: string;
	close(): void;
}

/** `service`: its name in the title. `url`: where the person types the code. */
export function codePage(ask: {
	readonly service: string;
	readonly code: string;
	readonly url: string;
}): CodePage {
	const path = `/${randomBytes(32).toString("hex")}`;
	const nonce = randomBytes(16).toString("hex");
	const page = html(ask, nonce);
	const server = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		fetch: (req) =>
			req.method === "GET" && new URL(req.url).pathname === path
				? new Response(page, {
						headers: {
							"content-type": "text/html; charset=utf-8",
							"cache-control": "no-store",
							"referrer-policy": "no-referrer",
							"content-security-policy": `default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
						},
					})
				: new Response(null, { status: 404 }),
	});
	return {
		url: `http://127.0.0.1:${server.port}${path}`,
		close: () => void server.stop(true),
	};
}

function html(
	ask: { service: string; code: string; url: string },
	nonce: string,
): string {
	const service = Bun.escapeHTML(ask.service);
	return `<!doctype html>
<html lang="ko">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${service} 연결 - Fishcut</title>
<style nonce="${nonce}">
:root { color-scheme: light dark; font: 16px/1.6 system-ui, sans-serif; }
body { min-height: 100vh; margin: 0; display: grid; place-items: center; text-align: center; }
main { padding: 24px; }
h1 { margin: 0 0 4px; font-size: 20px; }
p { margin: 0; }
code { display: block; margin: 24px 0; font: 600 36px/1.2 ui-monospace, monospace; letter-spacing: 0.08em; user-select: all; }
a { display: inline-block; padding: 10px 20px; border-radius: 8px; background: CanvasText; color: Canvas; text-decoration: none; font-weight: 600; }
a:focus-visible { outline: 2px solid; outline-offset: 3px; }
</style>
<main>
<h1>${service} 연결</h1>
<p>이 코드를 복사해 다음 화면에 붙여 넣으세요.</p>
<code>${Bun.escapeHTML(ask.code)}</code>
<a href="${Bun.escapeHTML(ask.url)}" autofocus>코드 복사하고 계속하기</a>
</main>
<script nonce="${nonce}">
document.querySelector("a").addEventListener("click", async (event) => {
	event.preventDefault();
	// a browser that refuses the clipboard still goes on: the person can come back and copy the code by hand
	try { await navigator.clipboard.writeText(document.querySelector("code").textContent); } catch {}
	location.assign(event.target.href);
});
</script>
</html>
`;
}
