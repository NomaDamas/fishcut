/* 장면별 렌더. render(t, s0)의 s0는 장면 시작(컷) 시각, 이벤트 시각은 모두 window.TL.cues(build/cues.json).
   키 이름은 section id의 s- 뒤와 같다. 이 파일의 장면은 예시다. 영상마다 장면을 새로 쓴다. */
(function () {
	const {
		C,
		$,
		lerp,
		prog,
		easeOut,
		easeOutQuad,
		easeInOut,
		spring,
		kick,
		enter,
		pop,
		typed,
		caretOn,
	} = window.K;
	const S = {};
	// 장면 첫 등장은 컷보다 PRE초 먼저 시작한다. 장면은 컷 전까지 숨어 있으므로 컷 프레임에 이미 움직이는 내용이 보인다.
	// 컷에서 시작하면 컷 프레임이 빈 카드라 한 프레임 번쩍인다
	const PRE = 0.07;

	// 숫자 카운터: 0에서 목표까지 감속하며 오르고, 도달하는 순간 튄다
	S.hook = {
		render(t, s0) {
			const h = C.hook;
			enter($("s-hook").querySelector(".row.head"), t, s0 - PRE);
			const p = easeOutQuad(prog(t, 0, h.count_end));
			const num = $("hook-num");
			num.textContent = Math.round(50 * p);
			num.classList.toggle("done", t >= h.count_end);
			num.style.transform = `scale(${1 + 0.07 * kick(t, h.count_end, 2.6, 6)})`;
			$("hook-fill").style.width = `${p * 100}%`;
			pop($("hook-chip"), t, h.chip, 0.55);
			// 카메라: 1.05배에서 1.0배로 천천히(첫 장면은 밀기 대신 당기기)
			$("s-hook").style.transform =
				`scale(${lerp(1.05, 1, easeInOut(prog(t, 0, 4)))})`;
		},
	};

	// 목록: 말하는 단어에 맞춰 한 줄씩 들어오고, 마지막에 세 줄을 잇는 선이 그어진다
	S.steps = {
		render(t, s0) {
			const s = C.steps;
			enter($("st-script"), t, s0 - PRE); // 첫 줄은 장면과 함께 들어온다
			enter($("st-sound"), t, s.sound);
			enter($("st-screen"), t, s.screen);
			const line = $("st-clock");
			enter(line, t, s.clock - 0.1, 16);
			line.querySelector("i").style.transform =
				`scaleX(${easeOut(prog(t, s.clock, 0.45))})`;
			// 선이 다 그어지면 세 줄이 같은 박자에 한 번 튄다
			const b = kick(t, s.clock + 0.45, 2.4, 7);
			for (const id of ["st-script", "st-sound", "st-screen"])
				$(id).style.transform += ` scale(${1 + 0.03 * b})`;
		},
	};

	// 명령 한 줄 타이핑
	const CMD = "python3 new_project.py my-short";
	S.cmd = {
		render(t, s0) {
			const c = C.cmd;
			enter($("s-cmd").querySelector(".ilabel"), t, s0 - PRE);
			enter($("s-cmd").querySelector(".code"), t, s0 - PRE + 0.04);
			$("c-cmd").textContent = typed(CMD, t, c.type_start, c.type_end);
			$("c-caret").style.opacity = caretOn(t, t < c.type_end);
		},
	};

	// 락업
	S.end = {
		render(t, s0) {
			pop($("e-name"), t, s0 - PRE, 0.6, 2.6, 0.5);
			enter($("e-sub"), t, s0 - PRE + 0.12, 24);
		},
	};

	window.SCENES = S;
})();
