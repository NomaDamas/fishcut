/* 자막, 장면 전환, 카드
   HyperFrames는 외부 스크립트를 인라인으로 합쳐 <body> DOM보다 먼저 실행한다.
   그래서 window.__render는 즉시 정의하고, DOM이 필요한 준비는 DOM이 생긴 뒤 첫 render에서 한 번만 한다.
   준비 전에 불리면 아무것도 그리지 않는다(런타임은 프레임마다 다시 seek한다).
   장면 사이에 계속 남는 제품 크롬(입력줄, 모델 칩 등)은 window.CHROME = { setup(), render(t) }로 붙인다.
   카드(#card)가 없는 틀(manim-dark)이면 카드 튐을 건너뛴다.
   원고 줄의 marks로 표시한 단어는 m-<이름> 클래스가 붙고, 색은 틀의 CSS가 정한다(.cap .w.m-key). */
(() => {
	const { TL, $, spring, kick, fade, prog, easeInOut } = window.K;
	const SC = window.SCENES;
	// 말하는 단어가 커질 때 늘어나는 최대 폭(px). 이웃한 두 단어가 함께 커져도 단어 간격(.cap .w의 좌우 margin 합)보다 작아야 한다
	const GROW_PX = 8;
	// 강조 확대 상한. 기본 5%이고, 화면 틀의 scenes.js가 window.CAPTION_GROW_MAX로 바꿀 수 있다(list-card는 1.5%)
	const GROW_MAX = window.CAPTION_GROW_MAX ?? 0.05;
	let ready = false;
	const groups = [];
	let scenes = [];
	let card;
	let endStart = TL.duration;

	function init() {
		if (ready) return true;
		if (!$("cap")) return false;
		const cuts = TL.scenes.slice(1).map((s) => s.start);
		endStart = TL.scenes.find((s) => s.id === "end")?.start ?? TL.duration;
		// 자막: 묶음마다 DOM을 미리 만들고 display만 바꾼다(레이아웃이 튀지 않게).
		// 장면 첫 묶음은 컷과 함께 바뀐다. 단어를 소리보다 먼저 띄우는 lead가 컷 앞으로 새면 새 자막이
		// 이전 장면 위에 먼저 뜬다. 표시는 컷 시각에, 애니메이션은 컷 0.05초 전부터 돌려 컷 프레임에 이미 보이게 한다
		TL.captions.lines.forEach((l) => {
			l.groups.forEach((g) => {
				groups.push(g);
			});
		});
		groups.forEach((g) => {
			const cut = cuts.find((c) => c > g.start && c - g.start <= 0.3);
			g.show = cut ?? g.start;
			g.anim = cut != null ? cut - 0.05 : g.start;
		});
		groups.forEach((g, i) => {
			g.next = i + 1 < groups.length ? groups[i + 1].show : Infinity;
			g.el = document.createElement("div");
			g.el.className = "cg";
			g.words.forEach((w) => {
				w.el = document.createElement("span");
				w.el.className = w.mark ? `w m-${w.mark}` : "w";
				w.el.textContent = w.text;
				g.el.appendChild(w.el);
			});
			$("cap").appendChild(g.el);
		});
		// 장면 section이 없어도 예외를 던지지 않는다. render 중 예외는 런타임 초기화를 끊고 엉뚱한 오류로만 보인다
		scenes = TL.scenes.map((s) => {
			let el = $(`s-${s.id}`);
			if (!el) {
				console.error(`index.html에 <section id="s-${s.id}">가 없습니다`);
				el = document.createElement("section");
			}
			return { id: s.id, start: s.start, end: s.end, el };
		});
		Object.values(SC).forEach((s) => {
			s.setup?.();
		});
		window.CHROME?.setup?.();
		card = $("card");
		ready = true;
		return true;
	}

	// 묶음 전체가 한 번에 뜨고(단어마다 25ms 간격), 지금 말하는 단어만 강조한다.
	// 말하기 전 단어를 투명하게 두면 첫 단어가 줄 왼쪽에 혼자 떠서 읽기 어렵다.
	// 강조는 다음 단어가 시작되면 넘긴다. 단어 끝과 다음 시작이 겹치면 두 단어가 함께 켜진다
	function renderCaption(t) {
		let active = null;
		for (const g of groups)
			if (t >= g.show && t < Math.min(g.next, g.end + 0.9, endStart))
				active = g;
		for (const g of groups) {
			g.el.style.display = g === active ? "block" : "none";
			if (g !== active) continue;
			g.words.forEach((w, i) => {
				const t0 = g.anim + i * 0.025;
				const s = spring(t, t0, 4.2, 0.62);
				const next = g.words[i + 1];
				const off = Math.min(w.end + 0.04, next ? next.start : Infinity);
				const speaking = t >= w.start && t < off;
				const hi =
					spring(t, w.start, 5, 0.7) - (t >= off ? spring(t, off, 5, 0.7) : 0);
				// 강조 확대는 폭을 GROW_PX까지만 늘린다. 비율로만 키우면 긴 단어(AlphaGeometry가)가 단어 간격을 덮어 옆 단어와 붙는다
				const grow = Math.min(GROW_MAX, GROW_PX / Math.max(1, w.el.offsetWidth));
				w.el.style.opacity = fade(t, t0, 0.06);
				w.el.style.transform = `translateY(${(1 - s) * 16}px) scale(${(0.92 + 0.08 * s) * (1 + grow * hi)})`;
				w.el.classList.toggle("on", speaking);
			});
		}
	}

	// 장면: 시작 시각이 지난 마지막 장면 하나만 보인다. 장면마다 2.5% 천천히 밀어 들어간다(카메라)
	function renderScenes(t) {
		let cur = scenes[0];
		for (const s of scenes) if (t >= s.start) cur = s;
		for (const s of scenes)
			s.el.style.visibility = s === cur ? "visible" : "hidden";
		const p = easeInOut(prog(t, cur.start, cur.end - cur.start));
		cur.el.style.transform = `scale(${1 + 0.025 * p})`;
		if (SC[cur.id]) SC[cur.id].render(t, cur.start);
	}

	// 카드: 첫 등장 스프링, 컷마다 1.2% 튄다(음악 킥과 같은 박자)
	function renderCard(t) {
		let b = 0;
		for (const s of scenes.slice(1)) b += kick(t, s.start, 2.4, 9);
		const intro = spring(t, 0, 2.6, 0.75);
		card.style.transform = `scale(${(0.97 + 0.03 * intro) * (1 + 0.012 * b)})`;
	}

	let last = 0;
	function render(t) {
		last = t;
		if (!init()) return;
		if (card) renderCard(t);
		renderScenes(t);
		renderCaption(t);
		if (window.CHROME) window.CHROME.render(t);
	}

	// 타임라인 등록은 index.html 인라인 스크립트가 한다(lint가 인라인에서 찾는다)
	window.__render = render;
	if (document.readyState === "loading")
		document.addEventListener("DOMContentLoaded", () => render(last));
	else render(0);
})();
