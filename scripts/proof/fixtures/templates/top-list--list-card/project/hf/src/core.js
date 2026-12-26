/* 결정론 규칙: 모든 스타일은 render(t)에서 t로만 계산한다.
   타이머, CSS transition/@keyframes, Math.random, Date.now를 쓰지 않는다. */
(() => {
	const TL = window.TL;
	const C = TL.cues;
	const $ = (id) => document.getElementById(id);
	const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
	const lerp = (a, b, p) => a + (b - a) * p;
	const prog = (t, t0, d) => clamp((t - t0) / d);
	const easeOut = (p) => 1 - (1 - p) ** 3;
	const easeOutQuad = (p) => 1 - (1 - p) * (1 - p);
	const easeInOut = (p) =>
		p < 0.5 ? 4 * p * p * p : 1 - (-2 * p + 2) ** 3 / 2;

	// 닫힌 해 스프링: t0에 0에서 출발해 1로 간다. freq(Hz), damp(감쇠비 0~1)
	function spring(t, t0, freq = 3, damp = 0.6) {
		const x = t - t0;
		if (x <= 0) return 0;
		const w = 2 * Math.PI * freq;
		if (damp < 1) {
			const wd = w * Math.sqrt(1 - damp * damp);
			return (
				1 -
				Math.exp(-damp * w * x) *
					(Math.cos(wd * x) + ((damp * w) / wd) * Math.sin(wd * x))
			);
		}
		return 1 - Math.exp(-w * x) * (1 + w * x);
	}

	// 목표가 바뀔 때마다 스프링 하나씩 더한다. keys = [[시각, 값], ...]
	function springTo(t, keys, freq, damp) {
		let v = keys[0][1];
		for (let i = 1; i < keys.length; i++)
			v += (keys[i][1] - keys[i - 1][1]) * spring(t, keys[i][0], freq, damp);
		return v;
	}

	// 0에서 출발해 한 번 튀고 0으로 돌아오는 충격
	function kick(t, t0, freq = 2.2, decay = 8) {
		const x = t - t0;
		if (x < 0 || x > 1.5) return 0;
		return Math.exp(-x * decay) * Math.sin(x * 2 * Math.PI * freq);
	}

	function fade(t, t0, d = 0.08) {
		return t < t0 ? 0 : Math.min(1, (t - t0) / d);
	}

	// 아래에서 올라오며 등장
	function enter(el, t, t0, dy = 28, freq = 3.4, damp = 0.66) {
		const s = spring(t, t0, freq, damp);
		el.style.opacity = fade(t, t0);
		el.style.transform = `translateY(${(1 - s) * dy}px)`;
		return s;
	}

	// 작게 시작해 튀며 커지는 등장
	function pop(el, t, t0, from = 0.6, freq = 3.2, damp = 0.45, extra = "") {
		const s = spring(t, t0, freq, damp);
		el.style.opacity = fade(t, t0, 0.06);
		el.style.transform = `scale(${from + (1 - from) * s})${extra}`;
		return s;
	}

	function typed(text, t, t0, t1) {
		const n = Math.floor(
			prog(t, t0, Math.max(0.01, t1 - t0)) * text.length + 1e-6,
		);
		return text.slice(0, n);
	}

	// 입력 중에는 켜 두고, 멈추면 0.45초 주기로 깜빡인다
	function caretOn(t, typing) {
		return typing ? 1 : Math.floor(t / 0.45) % 2 === 0 ? 1 : 0.15;
	}

	const fmt = (n) => n.toLocaleString("en-US");

	window.K = {
		TL,
		C,
		$,
		clamp,
		lerp,
		prog,
		easeOut,
		easeOutQuad,
		easeInOut,
		spring,
		springTo,
		kick,
		fade,
		enter,
		pop,
		typed,
		caretOn,
		fmt,
	};
})();
