/* Stick-figure rig for a <canvas> inside a HyperFrames scene section.
   Ported from the stick-figure skill of claude-animation-skills (MIT, see rig-LICENSE.txt).
   Determinism: every value comes from the arguments, which come from t, and randomness is
   seeded (rng). Nothing is kept between frames. Hangul is always Pretendard, never a fallback. */
(() => {
	const W = 1080;
	const H = 1920;
	const INK = "#221c22";
	const TAU = Math.PI * 2;
	// Platform UI covers the rest of the 9:16 frame. Text stays inside this box. A page that lays out text with
	// rig-props.js writes it here in its copy, from the common safe zone of packages/core/templates/safe-zones.json.
	const SAFE = null;
	const FONT_WEIGHTS = [400, 600, 800];

	const clamp = (v, a = 0, b = 1) => Math.max(a, Math.min(b, v));
	const lerp = (a, b, t) => a + (b - a) * t;
	const inv = (a, b, v) => clamp((v - a) / (b - a));
	const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);
	const easeOut = (t) => 1 - (1 - t) ** 3;
	const easeIn = (t) => t * t * t;
	const backOut = (t) => {
		const c1 = 1.9;
		const c3 = c1 + 1;
		return 1 + c3 * (t - 1) ** 3 + c1 * (t - 1) ** 2;
	};

	// Keyframes: [[t, v, optional easing], ...]. v is a number or an array.
	function kf(t, keys, fn = ease) {
		if (t <= keys[0][0]) return keys[0][1];
		for (let i = 0; i < keys.length - 1; i++) {
			const [t0, v0] = keys[i];
			const [t1, v1] = keys[i + 1];
			if (t <= t1) {
				const e = (keys[i + 1][2] || fn)(inv(t0, t1, t));
				if (Array.isArray(v0)) return v0.map((x, j) => lerp(x, v1[j], e));
				return lerp(v0, v1, e);
			}
		}
		return keys[keys.length - 1][1];
	}

	// Seeded xorshift. Make a new one inside the call so it never carries state between frames.
	function rng(seed) {
		let s = seed >>> 0 || 1;
		return () => {
			s ^= s << 13;
			s ^= s >>> 17;
			s ^= s << 5;
			return ((s >>> 0) % 100000) / 100000;
		};
	}

	// Handheld wobble: a sum of sines of t, so the same t gives the same offset.
	function shake(t, amp, freq = 1, seed = 0) {
		return [
			amp *
				(Math.sin(t * 13.1 * freq + seed) * 0.6 +
					Math.sin(t * 7.3 * freq + 1.3 + seed) * 0.4),
			amp *
				(Math.sin(t * 11.7 * freq + 2.1 + seed) * 0.6 +
					Math.sin(t * 5.9 * freq + 0.4 + seed) * 0.4),
		];
	}

	function path(ctx, pts, close = true) {
		ctx.beginPath();
		ctx.moveTo(pts[0][0], pts[0][1]);
		for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
		if (close) ctx.closePath();
	}
	function rrect(ctx, x, y, w, h, r) {
		ctx.beginPath();
		ctx.roundRect(x, y, w, h, r);
	}
	function fillStroke(ctx, fill, lw = 6, stroke = INK) {
		if (fill) {
			ctx.fillStyle = fill;
			ctx.fill();
		}
		if (lw > 0) {
			ctx.lineWidth = lw;
			ctx.strokeStyle = stroke;
			ctx.lineJoin = "round";
			ctx.lineCap = "round";
			ctx.stroke();
		}
	}
	function circle(ctx, x, y, r) {
		ctx.beginPath();
		ctx.arc(x, y, Math.max(0.01, r), 0, TAU);
	}
	function ellipse(ctx, x, y, rx, ry, rot = 0) {
		ctx.beginPath();
		ctx.ellipse(x, y, Math.max(0.01, rx), Math.max(0.01, ry), rot, 0, TAU);
	}
	function line(ctx, x1, y1, x2, y2, lw, col = INK) {
		ctx.beginPath();
		ctx.moveTo(x1, y1);
		ctx.lineTo(x2, y2);
		ctx.lineWidth = lw;
		ctx.strokeStyle = col;
		ctx.lineCap = "round";
		ctx.stroke();
	}
	// Darken one side of a shape (cel shading).
	function shadeShape(ctx, drawPath, side = 1, amt = 0.16, w = 0.45, bbox) {
		ctx.save();
		drawPath();
		ctx.clip();
		const [x, y, bw, bh] = bbox;
		ctx.fillStyle = `rgba(30,10,40,${amt})`;
		if (side > 0) ctx.fillRect(x + bw * (1 - w), y, bw * w + 2, bh);
		else ctx.fillRect(x - 2, y, bw * w, bh);
		ctx.restore();
	}
	const fontOf = (size, weight = 800) => `${weight} ${size}px Pretendard`;
	function text(
		ctx,
		str,
		x,
		y,
		size,
		fill = "#fff",
		stroke = INK,
		sw = 0,
		weight = 800,
		align = "center",
	) {
		ctx.font = fontOf(size, weight);
		ctx.textAlign = align;
		ctx.textBaseline = "middle";
		if (sw) {
			ctx.lineWidth = sw;
			ctx.strokeStyle = stroke;
			ctx.lineJoin = "round";
			ctx.strokeText(str, x, y);
		}
		ctx.fillStyle = fill;
		ctx.fillText(str, x, y);
	}

	// ---------- character ----------
	const HEAD = "#f6f2ea";
	const HEAD_SH = "#dcd5ca";

	function limbPts(ox, oy, side, a1, a2, l1, l2) {
		const ex = ox + side * Math.sin(a1) * l1;
		const ey = oy + Math.cos(a1) * l1;
		const b = a1 + a2;
		const hx = ex + side * Math.sin(b) * l2;
		const hy = ey + Math.cos(b) * l2;
		return [[ox, oy], [ex, ey], [hx, hy], b];
	}

	function ik(side, sx, sy, tx, ty, l1, l2, bend = 1) {
		const vx = tx - sx;
		const vy = ty - sy;
		let d = Math.hypot(vx, vy);
		const md = (l1 + l2) * 0.999;
		if (d > md) d = md;
		d = Math.max(d, Math.abs(l1 - l2) + 1e-4);
		const at = Math.atan2(side * vx, vy);
		const al = Math.acos(
			clamp((l1 * l1 + d * d - l2 * l2) / (2 * l1 * d), -1, 1),
		);
		const be = Math.acos(
			clamp((l1 * l1 + l2 * l2 - d * d) / (2 * l1 * l2), -1, 1),
		);
		return [at + bend * al, -bend * (Math.PI - be)];
	}

	/* o: x, y (feet), s (height unit in px, the head top is about 0.96 s above the feet), flip,
	   color (torso), lean, squash, alpha, bob, shadow, shadowScale, armLen, headTilt, t,
	   legs and arms ({L, R}: [a1, a2] angles, or arms {ik: [x, y], bend} in figure units),
	   face (see drawFace). Hooks: hat(ctx, hx, hy, hr, lw), torsoDeco(ctx, tw, tTop, tBot),
	   overFace(ctx, hx, hy, hr, lw), prop(ctx, side key, hand, angle, side). */
	function drawStick(ctx, o) {
		const s = o.s || 400;
		const flip = o.flip || 1;
		const lw = 0.017;
		const limbW = 0.028;
		ctx.save();
		ctx.translate(o.x, o.y);
		if (o.alpha != null) ctx.globalAlpha = o.alpha;
		if (o.shadow !== false) {
			ctx.save();
			ctx.scale(s, s);
			ellipse(
				ctx,
				0,
				0,
				0.2 * (o.shadowScale || 1),
				0.035 * (o.shadowScale || 1),
			);
			ctx.fillStyle = "rgba(40,20,30,.22)";
			ctx.fill();
			ctx.restore();
		}
		ctx.scale(s * flip, s * (o.squash || 1));
		ctx.rotate(o.lean || 0);
		ctx.translate(0, o.bob || 0);
		// A side the caller leaves out keeps the default pose.
		const legs = { L: [0.12, -0.05], R: [0.12, -0.05], ...o.legs };
		const arms = { L: [0.35, -0.15], R: [0.35, -0.15], ...o.arms };
		const hipY = -0.3;
		const shY = -0.535;
		for (const [k, side] of [
			["L", -1],
			["R", 1],
		]) {
			const [a1, a2] = legs[k];
			const p = limbPts(side * 0.055, hipY, side, a1, a2, 0.155, 0.155);
			ctx.beginPath();
			ctx.moveTo(...p[0]);
			ctx.lineTo(...p[1]);
			ctx.lineTo(...p[2]);
			ctx.lineWidth = limbW;
			ctx.strokeStyle = INK;
			ctx.lineCap = "round";
			ctx.lineJoin = "round";
			ctx.stroke();
			ellipse(ctx, p[2][0] + side * 0.022, p[2][1] + 0.004, 0.042, 0.022, 0);
			ctx.fillStyle = INK;
			ctx.fill();
		}
		const tw = 0.25;
		const tTop = -0.62;
		const tBot = -0.27;
		const torso = () => {
			ctx.beginPath();
			ctx.roundRect(-tw / 2, tTop, tw, tBot - tTop, [0.1, 0.1, 0.12, 0.12]);
		};
		torso();
		ctx.fillStyle = o.color || "#f7c531";
		ctx.fill();
		if (o.torsoDeco) {
			ctx.save();
			torso();
			ctx.clip();
			o.torsoDeco(ctx, tw, tTop, tBot);
			ctx.restore();
		}
		shadeShape(ctx, torso, 1, 0.18, 0.38, [-tw / 2, tTop, tw, tBot - tTop]);
		torso();
		fillStroke(ctx, null, lw);
		for (const [k, side] of [
			["L", -1],
			["R", 1],
		]) {
			const al = o.armLen || 1;
			let a1;
			let a2;
			if (arms[k].ik)
				[a1, a2] = ik(
					side,
					side * 0.1,
					shY,
					arms[k].ik[0],
					arms[k].ik[1],
					0.14 * al,
					0.13 * al,
					arms[k].bend || 1,
				);
			else [a1, a2] = arms[k];
			const p = limbPts(side * 0.1, shY, side, a1, a2, 0.14 * al, 0.13 * al);
			ctx.beginPath();
			ctx.moveTo(...p[0]);
			ctx.lineTo(...p[1]);
			ctx.lineTo(...p[2]);
			ctx.lineWidth = limbW;
			ctx.strokeStyle = INK;
			ctx.lineCap = "round";
			ctx.lineJoin = "round";
			ctx.stroke();
			if (o.prop) o.prop(ctx, k, p[2], p[3], side);
			circle(ctx, p[2][0], p[2][1], 0.03);
			ctx.fillStyle = INK;
			ctx.fill();
		}
		const hr = 0.19;
		const hx = 0;
		const hy = -0.765;
		ctx.save();
		ctx.translate(hx, hy);
		ctx.rotate(o.headTilt || 0);
		ctx.translate(-hx, -hy);
		circle(ctx, hx, hy, hr);
		ctx.fillStyle = HEAD;
		ctx.fill();
		ctx.save();
		circle(ctx, hx, hy, hr);
		ctx.clip();
		ctx.beginPath();
		ctx.arc(hx, hy, hr + 0.01, 0, TAU);
		ctx.arc(hx - 0.045, hy - 0.04, hr, 0, TAU, true);
		ctx.fillStyle = HEAD_SH;
		ctx.fill();
		ctx.restore();
		if (o.hat) o.hat(ctx, hx, hy, hr, lw);
		circle(ctx, hx, hy, hr);
		fillStroke(ctx, null, lw);
		drawFace(ctx, hx, hy, o.face || {}, o);
		if (o.overFace) o.overFace(ctx, hx, hy, hr, lw);
		ctx.restore();
		ctx.restore();
	}

	/* f: eyes (normal, wide, happy, squint, spiral, x, smug, half), eyesL, eyesR, eyeR, pupil,
	   blink (0..1), look ([x, y], -1..1), turn (-1..1), brow (false hides), browUp, browAng,
	   browOne (-1 or 1), mouth (smile, flat, frown, smirk, o, grin, teeth). */
	function drawFace(ctx, hx, hy, f, o) {
		const turn = f.turn || 0;
		const ex = 0.072;
		const ey = hy - 0.005;
		const er = f.eyeR || 0.042;
		const look = f.look || [0, 0];
		const kind = f.eyes || "normal";
		for (const side of [-1, 1]) {
			const x = hx + side * ex + turn * 0.06;
			const y = ey;
			const blink = f.blink || 0;
			const k =
				f.eyesL && side < 0 ? f.eyesL : f.eyesR && side > 0 ? f.eyesR : kind;
			ctx.lineWidth = 0.015;
			ctx.strokeStyle = INK;
			ctx.lineCap = "round";
			if (k === "squint") {
				ctx.beginPath();
				ctx.moveTo(x - side * 0.035, y - 0.03);
				ctx.lineTo(x + side * 0.03, y);
				ctx.lineTo(x - side * 0.035, y + 0.03);
				ctx.stroke();
				continue;
			}
			if (k === "happy") {
				ctx.beginPath();
				ctx.arc(x, y + 0.015, 0.032, Math.PI * 1.1, Math.PI * 1.9);
				ctx.stroke();
				continue;
			}
			if (k === "spiral") {
				ctx.beginPath();
				const rot = (o.t || 0) * 9 * side;
				for (let a = 0; a < 14; a += 0.3) {
					const r = 0.004 + a * 0.0032;
					const px = x + Math.cos(a + rot) * r;
					const py = y + Math.sin(a + rot) * r;
					if (a) ctx.lineTo(px, py);
					else ctx.moveTo(px, py);
				}
				ctx.lineWidth = 0.011;
				ctx.stroke();
				continue;
			}
			if (k === "x") {
				line(ctx, x - 0.03, y - 0.03, x + 0.03, y + 0.03, 0.018);
				line(ctx, x + 0.03, y - 0.03, x - 0.03, y + 0.03, 0.018);
				continue;
			}
			const r = k === "wide" ? er * 1.3 : er;
			const pr = k === "wide" ? r * 0.3 : (f.pupil || 0.45) * r;
			ctx.save();
			ellipse(ctx, x, y, r, r * (1 - blink * 0.92));
			ctx.fillStyle = "#fff";
			ctx.fill();
			ctx.lineWidth = 0.013;
			ctx.strokeStyle = INK;
			ctx.stroke();
			ellipse(ctx, x, y, r, r * (1 - blink * 0.92));
			ctx.clip();
			const px = x + look[0] * r * 0.45;
			const py = y + look[1] * r * 0.45;
			circle(ctx, px, py, pr);
			ctx.fillStyle = INK;
			ctx.fill();
			if (pr > 0.012) {
				circle(ctx, px - pr * 0.35, py - pr * 0.35, pr * 0.3);
				ctx.fillStyle = "#fff";
				ctx.fill();
			}
			if (k === "smug" || k === "half") {
				const lid = k === "half" ? 0.1 : -0.05;
				ctx.fillStyle = HEAD;
				ctx.fillRect(
					x - r - 0.01,
					y - r - 0.01,
					r * 2 + 0.02,
					r * (k === "half" ? 0.9 : 1.05),
				);
				line(ctx, x - r, y - r * lid, x + r, y - r * lid, 0.014);
			}
			ctx.restore();
		}
		if (f.brow !== false) {
			const by = ey - 0.07 - (f.browUp || 0) * 0.03;
			const ba = f.browAng || 0;
			for (const side of [-1, 1]) {
				const x = hx + side * ex + turn * 0.06;
				const up = f.browOne && side === f.browOne ? 0.03 : 0;
				ctx.save();
				ctx.translate(x, by - up);
				ctx.rotate(side * ba);
				ctx.beginPath();
				ctx.moveTo(-0.03, 0.006);
				ctx.quadraticCurveTo(0, -0.01, 0.03, 0.006);
				ctx.lineWidth = 0.014;
				ctx.strokeStyle = INK;
				ctx.lineCap = "round";
				ctx.stroke();
				ctx.restore();
			}
		}
		const mx = hx + turn * 0.06;
		const my = hy + 0.085;
		const m = f.mouth || "smile";
		ctx.lineWidth = 0.014;
		ctx.strokeStyle = INK;
		ctx.lineCap = "round";
		if (m === "smile") {
			ctx.beginPath();
			ctx.arc(mx, my - 0.04, 0.045, 0.5, Math.PI - 0.5);
			ctx.stroke();
		} else if (m === "flat") {
			line(ctx, mx - 0.03, my, mx + 0.03, my, 0.014);
		} else if (m === "frown") {
			ctx.beginPath();
			ctx.arc(mx, my + 0.04, 0.04, Math.PI + 0.6, -0.6);
			ctx.stroke();
		} else if (m === "smirk") {
			ctx.beginPath();
			ctx.moveTo(mx - 0.035, my + 0.005);
			ctx.quadraticCurveTo(mx + 0.01, my + 0.02, mx + 0.045, my - 0.02);
			ctx.stroke();
		} else if (m === "o") {
			ellipse(ctx, mx, my + 0.005, 0.02, 0.026);
			fillStroke(ctx, "#5a1e24", 0.012);
		} else if (m === "grin" || m === "teeth") {
			const w = m === "teeth" ? 0.06 : 0.058;
			const h = m === "teeth" ? 0.045 : 0.042;
			const mp = () => {
				ctx.beginPath();
				if (m === "grin") {
					ctx.moveTo(mx - w, my - 0.015);
					ctx.quadraticCurveTo(mx, my - 0.005, mx + w, my - 0.015);
					ctx.quadraticCurveTo(mx + w * 0.8, my + h * 1.5, mx, my + h * 1.3);
					ctx.quadraticCurveTo(mx - w * 0.8, my + h * 1.5, mx - w, my - 0.015);
					ctx.closePath();
				} else ctx.roundRect(mx - (w / 2) * 1.4, my - h / 2, w * 1.4, h, 0.012);
			};
			mp();
			ctx.fillStyle = m === "grin" ? "#7a2630" : "#fff";
			ctx.fill();
			ctx.save();
			mp();
			ctx.clip();
			if (m === "teeth") {
				line(ctx, mx - w, my, mx + w, my, 0.008);
				for (let i = -2; i <= 2; i++)
					line(ctx, mx + i * 0.017, my - h, mx + i * 0.017, my + h, 0.008);
			} else {
				ctx.fillStyle = "#fff";
				ctx.fillRect(mx - w, my - 0.03, w * 2, 0.03);
				ellipse(ctx, mx, my + h * 1.25, w * 0.5, h * 0.45);
				ctx.fillStyle = "#e8707a";
				ctx.fill();
			}
			ctx.restore();
			mp();
			ctx.lineWidth = 0.013;
			ctx.strokeStyle = INK;
			ctx.stroke();
		}
	}

	const POSE = {
		idle: {
			arms: { L: [0.3, -0.1], R: [0.3, -0.1] },
			legs: { L: [0.1, -0.04], R: [0.1, -0.04] },
		},
		handsUp: {
			arms: { L: [2.5, 0.3], R: [2.5, 0.3] },
			legs: { L: [0.2, -0.1], R: [0.2, -0.1] },
		},
		hips: {
			arms: { L: [0.9, -2.2], R: [0.9, -2.2] },
			legs: { L: [0.14, -0.04], R: [0.14, -0.04] },
		},
	};
	const walkLegs = (t, sp = 9, amp = 0.55) => ({
		L: [
			Math.sin(t * sp) * amp + 0.05,
			-Math.max(0, Math.sin(t * sp + 1)) * 0.7,
		],
		R: [
			-Math.sin(t * sp) * amp + 0.05,
			-Math.max(0, -Math.sin(t * sp + 1)) * 0.7,
		],
	});

	// ---------- camera ----------
	// depth 1 is the subject plane. Smaller values move less, for parallax backgrounds.
	function applyCam(ctx, cam, depth = 1) {
		ctx.setTransform(1, 0, 0, 1, 0, 0);
		const z = 1 + (cam.z - 1) * depth;
		ctx.translate(W / 2, H / 2);
		ctx.rotate((cam.r || 0) * depth);
		ctx.scale(z, z);
		ctx.translate(
			-(W / 2 + (cam.x - W / 2) * depth),
			-(H / 2 + (cam.y - H / 2) * depth),
		);
	}

	// ---------- fonts ----------
	/* The DOM asks for a font only when text uses it, and a canvas draws a fallback until it
	   arrives. Ask for every weight when this file loads, so document.fonts.ready covers them. */
	const fontsLoading = () =>
		FONT_WEIGHTS.map((weight) =>
			document.fonts.load(fontOf(64, weight), "가A1"),
		);
	const fontsMissing = () =>
		FONT_WEIGHTS.filter(
			(weight) => !document.fonts.check(fontOf(64, weight), "가"),
		);
	if (typeof document !== "undefined" && document.fonts)
		Promise.all(fontsLoading()).then(() => {
			// A frame drawn while the fonts were on their way is drawn again with them.
			if (window.__rigLastT != null && window.__render)
				window.__render(window.__rigLastT);
		});

	// ---------- scene ----------
	/* Registers window.SCENES[id] for hf/src/main.js. The canvas is the one in <section id="s-<id>">.
	   draw(ctx, t, s0) repaints the whole picture from t alone, so any seek order gives the same frame.
	   main.js renders only the visible scene. */
	function scene(id, draw) {
		let ctx = null;
		window.SCENES[id] = {
			setup() {
				const canvas = document.querySelector(`#s-${id} canvas`);
				if (!canvas) {
					console.error(`#s-${id} has no <canvas>`);
					return;
				}
				canvas.width = W;
				canvas.height = H;
				// Software raster: the same pixels on any GPU, and no lost context between workers.
				ctx = canvas.getContext("2d", {
					alpha: false,
					willReadFrequently: true,
				});
			},
			render(t, s0) {
				if (!ctx) return;
				window.__rigLastT = t;
				const missing = fontsMissing();
				if (missing.length)
					console.error(
						`Pretendard ${missing.join(", ")} not loaded at t=${t}`,
					);
				ctx.setTransform(1, 0, 0, 1, 0, 0);
				ctx.globalAlpha = 1;
				ctx.fillStyle = "#000";
				ctx.fillRect(0, 0, W, H);
				ctx.save();
				draw(ctx, t, s0);
				ctx.restore();
			},
		};
	}

	const api = {
		W,
		H,
		INK,
		HEAD,
		TAU,
		SAFE,
		clamp,
		lerp,
		inv,
		ease,
		easeOut,
		easeIn,
		backOut,
		kf,
		rng,
		shake,
		path,
		rrect,
		fillStroke,
		circle,
		ellipse,
		line,
		shadeShape,
		fontOf,
		text,
		limbPts,
		ik,
		drawStick,
		drawFace,
		POSE,
		walkLegs,
		applyCam,
		scene,
	};
	if (typeof window !== "undefined") window.RIG = api;
	if (typeof module !== "undefined") module.exports = api;
})();
