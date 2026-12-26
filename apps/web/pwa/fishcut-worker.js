// Keep the user's current editor and document in control of updates. A new
// worker activates naturally after existing clients have closed.
// The offline document can reload its current URL, including the editor hash.
// Its CSP authorizes only this exact script.
const retryScript =
	'document.querySelector("button").addEventListener("click", () => location.reload());';
const retryHash = "sha256-SGOBAiNlutyfQGOfnsh3CvzLZDl4LWRP3yg7Fj28mrM=";

function retryPage(status) {
	return new Response(
		`<!doctype html><html lang="ko"><meta charset="utf-8">
		<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=contain">
		<title>Fishcut 연결 확인</title>
		<style>body{font:1rem/1.6 system-ui,sans-serif;max-width:32rem;margin:12vh auto;padding:1.5rem;color:#171717;background:#fff}button{font:inherit;padding:.7rem 1rem;background:#222;color:white;border:0;border-radius:.5rem}</style>
		<main><h1>Fishcut에 연결할 수 없습니다</h1>
		<p>Mac에서 Fishcut이 실행 중인지, 휴대폰이 작업 공간의 네트워크에 연결되어 있는지 확인하세요.</p>
		<button type="button">다시 연결</button></main><script>${retryScript}</script></html>`,
		{
			status,
			headers: {
				"Content-Type": "text/html; charset=utf-8",
				"Cache-Control": "no-store",
				"Content-Security-Policy": `default-src 'none'; script-src '${retryHash}'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'`,
				"Referrer-Policy": "no-referrer",
			},
		},
	);
}

self.addEventListener("fetch", (event) => {
	const { request } = event;
	const scope = self.registration.scope;
	if (
		request.method !== "GET" ||
		request.mode !== "navigate" ||
		request.url.split("#")[0] !== scope
	)
		return;

	event.respondWith(
		fetch(request).then(
			(response) => {
				if ([502, 503, 504].includes(response.status))
					return retryPage(response.status);
				return response;
			},
			() => retryPage(503),
		),
	);
});
