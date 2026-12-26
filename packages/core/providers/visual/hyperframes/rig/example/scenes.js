/* Each scene repaints from t. Times come from script/cues.json through window.TL.cues. */
window.SCENES = {};
(() => {
	const { RIG, PROPS, TL } = window;
	const C = TL.cues;
	const {
		kf,
		shake,
		clamp,
		drawStick,
		applyCam,
		rrect,
		fillStroke,
		line,
		text,
		walkLegs,
		easeOut,
		easeIn,
		backOut,
	} = RIG;
	const P = PROPS;
	const hand = (t, a = 3) => shake(t * 0.35, a, 1, 2);
	const FLOOR = 1180;

	function table(ctx, x0, x1, y) {
		for (const dx of [0.2, 0.5, 0.8]) {
			const cx = x0 + (x1 - x0) * dx;
			rrect(ctx, cx - 44, y - 92, 88, 96, 14);
			fillStroke(ctx, "#5c6f8c", 6);
		}
		rrect(ctx, x0, y, x1 - x0, 30, 8);
		fillStroke(ctx, P.WOOD, 6);
		for (const lx of [x0 + 40, x1 - 40])
			line(ctx, lx, y + 30, lx, FLOOR - 12, 12);
	}

	RIG.scene("door", (ctx, t) => {
		const h = hand(t);
		const cam = {
			x: 540 + h[0],
			y: 960 + h[1],
			z: kf(t, [
				[C.door.see, 1],
				[C.door.empty, 1.05],
			]),
		};
		P.officeBG(ctx, t, cam, {
			floor: FLOOR,
			clock: [3, 0],
			plant: false,
			winX: 60,
			winY: 250,
		});
		const x = 480,
			y = 560,
			w = 480,
			top = FLOOR - y;
		rrect(ctx, x - 16, y - 16, w + 32, top + 16, 6);
		fillStroke(ctx, "#f7f2e6", 7);
		ctx.fillStyle = "#26324a";
		ctx.fillRect(x, y, w, top);
		ctx.save();
		ctx.beginPath();
		ctx.rect(x, y, w, top);
		ctx.clip();
		table(ctx, x + 40, x + w - 40, FLOOR - 170);
		const open = kf(t, [
			[C.door.open, 0],
			[C.door.open + 0.3, 1, easeOut],
		]);
		ctx.fillStyle = "#b9733a";
		ctx.fillRect(x + w * 0.9 * open, y, w, top);
		ctx.restore();
		P.drawChip(ctx, x + w / 2, y - 62, "회의실", 44, RIG.INK);
		const sx = kf(t, [
			[0, -120],
			[C.door.open, 300, easeOut],
		]);
		const walking = t < C.door.open;
		const hit = kf(t, [
			[C.door.empty, 0],
			[C.door.empty + 0.12, -46, easeOut],
			[C.door.empty + 0.3, 0, easeIn],
		]);
		const shocked = t >= C.door.empty;
		drawStick(ctx, {
			...P.WORKER,
			x: sx,
			y: FLOOR + 10 + hit,
			s: 760,
			legs: walking ? walkLegs(t) : RIG.POSE.idle.legs,
			arms: shocked ? RIG.POSE.handsUp.arms : RIG.POSE.idle.arms,
			face: shocked
				? { eyes: "wide", mouth: "o", browUp: 1, look: [0.8, 0] }
				: { mouth: "smile", look: [0.8, 0] },
			headTilt: shocked ? -0.06 : 0,
		});
		const k = P.popAt(t, C.door.empty);
		P.popped(ctx, x + w / 2, y + 180, k, () =>
			text(ctx, "텅", x + w / 2, y + 180, 170, P.MARK, RIG.INK, 16),
		);
	});

	RIG.scene("ask", (ctx, t, s0) => {
		const h = hand(t);
		const cam = {
			x: 540 + h[0],
			y: 960 + h[1],
			z: kf(t, [
				[C.ask.talk, 1],
				[C.ask.done, 1.04],
			]),
		};
		P.officeBG(ctx, t, cam, { floor: FLOOR, clock: [3, 0], winX: 40 });
		const mx = kf(t, [
			[s0, 1250],
			[C.ask.stop, 760, easeOut],
		]);
		const walking = t < C.ask.stop;
		const done = t >= C.ask.done;
		const jolt = done
			? shake(t * 3, 10 * clamp(1 - (t - C.ask.done) * 3), 3)
			: [0, 0];
		drawStick(ctx, {
			...P.WORKER,
			x: 290 + jolt[0],
			y: FLOOR + 10,
			s: 680,
			lean: done ? -0.05 : 0,
			arms: done
				? { L: { ik: [-0.16, -0.72] }, R: { ik: [0.16, -0.72] } }
				: RIG.POSE.idle.arms,
			face: done
				? { eyes: "x", mouth: "frown", browUp: 1 }
				: { eyes: "wide", mouth: "flat", look: [0.8, 0] },
		});
		drawStick(ctx, {
			...P.MATE("#3fa35b", "#5a2f1c"),
			x: mx,
			y: FLOOR + 10,
			s: 680,
			flip: -1,
			legs: walking ? walkLegs(t) : RIG.POSE.idle.legs,
			arms: { L: [0.3, -0.1], R: { ik: [0.34, -0.66] } },
			face: { mouth: t >= C.ask.talk ? "o" : "smile", look: [0.7, 0] },
			overFace: P.glasses,
		});
		const k = P.popAt(t, C.ask.talk);
		P.popped(ctx, 720, 530, k, () =>
			P.drawSpeech(
				ctx,
				560,
				350,
				800,
				null,
				720,
				530,
				"회의요? 아까 두 시에 끝났어요",
				66,
			),
		);
	});

	RIG.scene("phone", (ctx, t, s0) => {
		const h = hand(t);
		const cam = {
			x: 540 + h[0],
			y:
				kf(t, [
					[s0, 980],
					[C.phone.moved, 940],
				]) + h[1],
			z: kf(t, [
				[s0, 0.98],
				[C.phone.moved, 1.03],
			]),
		};
		applyCam(ctx, cam, 1);
		P.woodTop(ctx);
		const lift = kf(t, [
			[s0, 1500],
			[C.phone.up, 730, backOut],
		]);
		P.drawPhone(ctx, 540, lift, 700, 980, -0.012, (c, sw, sh) => {
			P.chatScreen(c, sw, sh, "팀 단톡방");
			let y = 150;
			y += P.chatBubble(c, sw, y, "오늘 점심은 뭐 먹을까요?", {
				name: "박 대리",
				size: 50,
			});
			y += P.chatBubble(c, sw, y, "저는 다 좋아요", { me: true, size: 50 });
			const k = P.popAt(t, C.phone.notice);
			if (k > 0)
				P.drawChip(c, sw / 2, y + 24, "어제 오후", 34, "rgba(30,40,60,.55)");
			y += 66;
			P.chatBubble(c, sw, y, "[공지] 내일 세 시 회의를 두 시로 당깁니다", {
				name: "팀장",
				size: 56,
				k,
				ring: t >= C.phone.moved ? "#e0392f" : null,
			});
		});
	});

	function drawAlarm(ctx, t, z) {
		const on = P.popAt(t, C.alarm.on);
		const cam = { x: 540, y: 960, z };
		P.officeBG(ctx, t, cam, {
			floor: FLOOR,
			clock: false,
			plant: false,
			winX: 40,
		});
		drawStick(ctx, {
			...P.WORKER,
			x: 360,
			y: 1180,
			s: 760,
			shadow: false,
			arms: { L: [0.3, -0.1], R: { ik: [0.3, -0.72] } },
			face:
				on > 0
					? { eyes: "happy", mouth: "grin" }
					: { mouth: "flat", look: [0.8, -0.4] },
		});
		P.drawPhone(
			ctx,
			360 + 0.3 * 760 + 14,
			1180 - 0.72 * 760 - 40,
			150,
			260,
			0.08,
			(s, sw, sh) => {
				s.fillStyle = on > 0 ? "#2f9a4a" : "#dff3f7";
				s.fillRect(0, 0, sw, sh);
				if (on > 0)
					text(
						s,
						"알림",
						sw / 2,
						sh / 2,
						P.fitSize(s, "알림", sw - 16, 44),
						"#fff",
					);
			},
		);
		P.drawDesk(ctx, 60, 1020, 1010);
		P.drawMonitor(ctx, 770, 1012, 300, 210, (c, w, h) => {
			c.fillStyle = "#dff3f7";
			c.fillRect(0, 0, w, h);
			for (let i = 0; i < 5; i++) {
				c.fillStyle = "#7fb6c9";
				c.fillRect(20, 22 + i * 32, 90 + ((i * 53) % 130), 14);
			}
		});
		P.drawCoffee(ctx, 180, 1010, 0.9);
		P.popped(ctx, 540, 317, on, () => {
			rrect(ctx, 200, 232, 680, 170, 40);
			fillStroke(ctx, "#fff", 8);
			text(ctx, "회의 알림", 260, 317, 64, RIG.INK, null, 0, 800, "left");
			const knob = clamp((t - C.alarm.on) / 0.2);
			rrect(ctx, 650, 277, 170, 80, 40);
			fillStroke(ctx, knob > 0.5 ? "#2f9a4a" : "#aab", 6);
			RIG.circle(ctx, 690 + 90 * easeOut(knob), 317, 30);
			fillStroke(ctx, "#fff", 6);
		});
	}
	RIG.scene("alarm", (ctx, t) => drawAlarm(ctx, t, 1));
	// main.js restarts its 2.5% push at every section. Start the last section where this one ended, so the cut is invisible.
	RIG.scene("end", (ctx, t) => drawAlarm(ctx, t, 1.025));
})();
