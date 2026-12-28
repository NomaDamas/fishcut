/* list-card 화면은 장면이 아니라 장면 뒤 크롬 하나로 그린다(window.CHROME).
   글자(제목, 목록 이름, CTA)와 자리 숫자는 window.LIST(hf/data/list.js, list_card.py prepare가 script/list.json에서 만듦),
   시각은 모두 window.TL.cues(script/cues.json의 rows, cards, hook, cta 묶음)다.
   카드, 와이프, 훅 컷, 엔딩 미니 카드는 main.mp4에 구워져 있고 같은 cues 시각으로 잘렸다(list_card.py video). */
(function () {
	const { C, $, spring, fade } = window.K;
	const L = window.LIST;
	window.SCENES = {};
	// 자막 강조 확대 상한(main.js가 읽는다). 5%면 짧은 단어만 커져 글자 크기가 들쭉날쭉해 보인다
	window.CAPTION_GROW_MAX = 0.015;
	const rows = [];
	const words = [];
	const cue = (group, id) => (C[group] && typeof C[group][id] === "number" ? C[group][id] : 0);

	// 강조(*...*) 조각을 span으로. 글자는 textContent로만 넣는다
	function pieces(parent, segs) {
		for (const s of segs) {
			const el = document.createElement(s.a ? "em" : "span");
			if (s.n) el.className = "num";
			el.textContent = s.t;
			parent.appendChild(el);
		}
	}

	function setup() {
		if (!L) {
			console.error("hf/data/list.js가 없습니다. list_card.py prepare를 먼저 돌리세요");
			return;
		}
		const lay = L.layout;
		const root = $("root");
		const [cx, cy, cw, ch] = lay.card;
		const r = lay.card_radius;
		const row = lay.list.row;
		const vars = {
			"--title-top": lay.title_top,
			"--cap-top": lay.caption_top,
			"--list-left": lay.list.left,
			"--list-width": lay.list.width,
			"--list-top": lay.list_top,
			"--row": row,
			"--safe-left": lay.safe.left,
			"--safe-right": lay.safe.right,
			// 가로줄(타일 안 78px)이 각 행 아래 4px에 오도록 배경을 민다
			"--rule-y": (((lay.list_top + 4 - 78) % row) + row) % row,
			"--cta-top": lay.end.cta[0],
			"--cta-h": lay.end.cta[1] - lay.end.cta[0],
		};
		for (const [k, v] of Object.entries(vars)) root.style.setProperty(k, `${v}px`);
		// 줄 노트가 카드 자리를 지나지 않게 둥근 사각형 구멍을 뚫는다
		document.querySelector(".rule-clip").style.clipPath =
			`path(evenodd, "M0 0H${lay.width}V${lay.height}H0Z M${cx + r} ${cy}H${cx + cw - r}A${r} ${r} 0 0 1 ${cx + cw} ${cy + r}` +
			`V${cy + ch - r}A${r} ${r} 0 0 1 ${cx + cw - r} ${cy + ch}H${cx + r}A${r} ${r} 0 0 1 ${cx} ${cy + ch - r}V${cy + r}A${r} ${r} 0 0 1 ${cx + r} ${cy}Z")`;

		const title = $("title");
		for (const line of L.title) {
			const ln = document.createElement("span");
			ln.className = "ln";
			pieces(ln, line);
			title.appendChild(ln);
		}
		const sub = document.createElement("small");
		pieces(sub, L.sub);
		title.appendChild(sub);

		const list = $("list");
		L.items.forEach((it, i) => {
			const li = document.createElement("li");
			li.id = it.id;
			const n = document.createElement("span");
			n.className = "n";
			n.textContent = `${i + 1})`;
			const name = document.createElement("span");
			name.className = "name";
			name.textContent = it.name;
			const ck = document.createElement("i");
			ck.className = "ck";
			name.appendChild(ck);
			li.append(n, name);
			list.appendChild(li);
			rows.push({ id: it.id, li, name, ck });
		});
		// 긴 이름은 글자를 줄여 체크(이름 뒤 4px + 13px)가 카드 왼쪽 8px 앞에서 끝나게 한다. 한 번만 재므로 결정론이다
		const room = cx - 8 - lay.list.left - 58 - 17;
		for (const r of rows) {
			const w = r.name.offsetWidth;
			if (w > room) r.li.style.fontSize = `${Math.floor(31 * (room / w) * 10) / 10}px`;
		}

		const cta = $("cta");
		for (const line of L.cta) {
			const div = document.createElement("div");
			line.forEach((w, i) => {
				if (i) div.appendChild(document.createTextNode(" "));
				const el = document.createElement("span");
				el.className = w.key ? "cw key" : "cw";
				el.id = w.id;
				el.textContent = w.t;
				div.appendChild(el);
				words.push(w.id);
			});
			cta.appendChild(div);
		}
	}

	window.CHROME = {
		setup,
		render(t) {
			if (!L) return;
			// 엔딩 편집점: 영상의 검정 전환과 같은 프레임에 밝은 층을 모두 치운다
			const cut = C.cta && typeof C.cta.cut === "number" ? C.cta.cut : Infinity;
			const end = t >= cut;
			$("light").style.display = end ? "none" : "block";
			$("cap").style.visibility = end ? "hidden" : "visible";
			$("cta").style.display = end ? "flex" : "none";
			if (end) {
				for (const id of words) {
					const el = $(id);
					const t0 = cue("cta", id);
					const s = spring(t, t0, 5, 0.6);
					el.style.opacity = fade(t, t0, 0.05);
					el.style.transform = `translateY(${(1 - s) * 22}px) scale(${0.9 + 0.1 * s})`;
				}
				return;
			}
			// 큐가 아직 없으면(음성 전 계획 화면) 이름을 처음부터 보인다
			let now = null;
			for (const r of rows) if (t >= cue("rows", r.id)) now = r.id;
			rows.forEach((r, i) => {
				const t0 = cue("rows", r.id);
				const s = spring(t, t0, 5, 0.65);
				r.name.style.opacity = fade(t, t0, 0.05);
				r.name.style.transform = `translateX(${(1 - s) * -18}px)`;
				r.li.classList.toggle("now", r.id === now);
				// 끝난 표시: 다음 항목이 시작되는 시각에 체크가 튀어나온다(마지막 항목은 엔딩 편집점까지 지금 상태)
				const done = i + 1 < rows.length ? cue("rows", rows[i + 1].id) : Infinity;
				const k = spring(t, done, 6, 0.6);
				r.ck.style.opacity = fade(t, done, 0.06);
				r.ck.style.transform = `rotate(-45deg) scale(${t < done ? 0 : 0.4 + 0.6 * k})`;
			});
		},
	};
})();
