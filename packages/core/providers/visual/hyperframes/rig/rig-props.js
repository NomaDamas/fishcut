/* Office props and Korean text layout for the stick-figure rig (window.RIG, load rig.js first).
   Ported from the stick-figure skill of claude-animation-skills (MIT, see rig-LICENSE.txt).
   Canvas has no line wrapping, so widths are always measured in pixels, never counted in letters. */
(() => {
	const R = typeof module !== "undefined" ? require("./rig.js") : window.RIG;
	const {
		INK,
		TAU,
		SAFE,
		clamp,
		lerp,
		backOut,
		rng,
		path,
		rrect,
		fillStroke,
		circle,
		line,
		fontOf,
		text,
		applyCam,
	} = R;

	const WALL = "#3fbfc7";
	const WALL2 = "#2ba3b3";
	const FLOORC = "#f2ad4e";
	const WOOD = "#c98345";
	const WOOD2 = "#a8652f";
	const PAPER = "#fdf8ec";
	const CHAT_BG = "#b2c7da";
	const CHAT_ME = "#fee500";
	const MARK = "#ffe14d";
	const REDX = "#e0392f";

	// ---------- Korean text ----------
	/* Breaks on spaces first, so a word stays whole whenever it fits on a line of its own.
	   Only a single word wider than maxW breaks between letters. Set ctx.font first. */
	function wrapKo(ctx, str, maxW) {
		const lines = [];
		let cur = "";
		for (const word of str.split(/\s+/).filter(Boolean)) {
			const tryW = cur ? `${cur} ${word}` : word;
			if (ctx.measureText(tryW).width <= maxW) {
				cur = tryW;
				continue;
			}
			if (cur) lines.push(cur);
			cur = "";
			if (ctx.measureText(word).width <= maxW) {
				cur = word;
				continue;
			}
			for (const ch of word) {
				if (cur && ctx.measureText(cur + ch).width > maxW) {
					lines.push(cur);
					cur = ch;
				} else cur += ch;
			}
		}
		if (cur) lines.push(cur);
		return lines;
	}
	// The largest size up to `size` at which str measures no wider than maxW.
	function fitSize(ctx, str, maxW, size, weight = 800) {
		ctx.font = fontOf(size, weight);
		const width = ctx.measureText(str).width;
		return width <= maxW ? size : size * (maxW / width);
	}

	// ---------- pop-in ----------
	const popAt = (t, t0, d = 0.22) =>
		t < t0 ? 0 : backOut(clamp((t - t0) / d));
	function popped(ctx, x, y, k, fn) {
		if (k <= 0) return;
		ctx.save();
		ctx.translate(x, y);
		ctx.scale(k, k);
		ctx.translate(-x, -y);
		fn();
		ctx.restore();
	}

	// ---------- room ----------
	function drawSky(ctx, top, bot, y0, y1) {
		const g = ctx.createLinearGradient(0, y0, 0, y1);
		g.addColorStop(0, top);
		g.addColorStop(1, bot);
		ctx.fillStyle = g;
		ctx.fillRect(-2000, y0 - 2000, 5080, y1 - y0 + 4000);
	}
	function cloudShape(ctx, x, y, s, seed) {
		const r = rng(seed);
		ctx.beginPath();
		const bumps = [
			[-1.1, 0.15, 0.45],
			[-0.55, -0.2, 0.62],
			[0.1, -0.38, 0.72],
			[0.75, -0.12, 0.55],
			[1.2, 0.18, 0.4],
		];
		for (const [bx, by, br] of bumps) {
			const k = 0.85 + r() * 0.3;
			ctx.moveTo(x + (bx + br * k) * s, y + by * s);
			ctx.arc(x + bx * s, y + by * s, br * k * s, 0, TAU);
		}
		ctx.rect(x - 1.3 * s, y + 0.05 * s, 2.6 * s, 0.4 * s);
	}
	function drawCloud(ctx, x, y, s, seed) {
		cloudShape(ctx, x, y, s, seed);
		ctx.lineWidth = Math.max(3, s * 0.05);
		ctx.strokeStyle = "rgba(70,120,170,.55)";
		ctx.stroke();
		cloudShape(ctx, x, y, s, seed);
		ctx.fillStyle = "#ffffff";
		ctx.fill();
		ctx.save();
		cloudShape(ctx, x, y, s, seed);
		ctx.clip();
		ctx.fillStyle = "#d6e8f7";
		ctx.fillRect(x - 1.5 * s, y + 0.12 * s, 3 * s, 0.5 * s);
		ctx.restore();
	}
	function drawWindow(ctx, x, y, w, h, t) {
		rrect(ctx, x - 16, y - 16, w + 32, h + 32, 10);
		fillStroke(ctx, "#f7f2e6", 7);
		ctx.save();
		ctx.beginPath();
		ctx.rect(x, y, w, h);
		ctx.clip();
		drawSky(ctx, "#3ea6ee", "#d6f1fb", y, y + h);
		drawCloud(ctx, x + w * 0.3 + t * 8, y + h * 0.25, 70, 1);
		drawCloud(ctx, x + w * 0.85 + t * 5, y + h * 0.42, 50, 2);
		const r = rng(5);
		for (let i = 0; i < 7; i++) {
			const bw = 40 + r() * 50;
			const bh = 90 + r() * 170;
			const bx = x + (i * w) / 6.2;
			ctx.fillStyle = i % 2 ? "#7fa8c9" : "#92b9d6";
			ctx.fillRect(bx, y + h - bh, bw, bh);
		}
		ctx.restore();
		ctx.beginPath();
		ctx.moveTo(x + w / 2, y);
		ctx.lineTo(x + w / 2, y + h);
		ctx.moveTo(x, y + h * 0.55);
		ctx.lineTo(x + w, y + h * 0.55);
		ctx.lineWidth = 10;
		ctx.strokeStyle = "#f7f2e6";
		ctx.stroke();
		ctx.beginPath();
		ctx.rect(x, y, w, h);
		ctx.lineWidth = 6;
		ctx.strokeStyle = INK;
		ctx.stroke();
	}
	// A clock the story can read: hands set from hours and minutes, not from t.
	function drawWallClock(ctx, x, y, r, hour = 10, minute = 10) {
		circle(ctx, x, y, r);
		fillStroke(ctx, "#fff", 8);
		for (let i = 0; i < 12; i++) {
			const a = (i / 12) * TAU;
			line(
				ctx,
				x + Math.sin(a) * r * 0.78,
				y - Math.cos(a) * r * 0.78,
				x + Math.sin(a) * r * 0.88,
				y - Math.cos(a) * r * 0.88,
				5,
			);
		}
		const am = (minute / 60) * TAU;
		const ah = ((hour % 12) / 12 + minute / 720) * TAU;
		line(ctx, x, y, x + Math.sin(am) * r * 0.7, y - Math.cos(am) * r * 0.7, 7);
		line(
			ctx,
			x,
			y,
			x + Math.sin(ah) * r * 0.42,
			y - Math.cos(ah) * r * 0.42,
			9,
		);
	}
	function drawPlant(ctx, x, y, s) {
		ctx.save();
		ctx.translate(x, y);
		ctx.scale(s, s);
		for (const [a, l] of [
			[-0.7, 170],
			[-0.25, 210],
			[0.2, 200],
			[0.65, 165],
		]) {
			ctx.save();
			ctx.rotate(a);
			ctx.beginPath();
			ctx.moveTo(0, -60);
			ctx.quadraticCurveTo(46, -60 - l * 0.5, 0, -60 - l);
			ctx.quadraticCurveTo(-46, -60 - l * 0.5, 0, -60);
			fillStroke(ctx, "#3fa35b", 6);
			ctx.restore();
		}
		path(ctx, [
			[-62, -70],
			[62, -70],
			[46, 30],
			[-46, 30],
		]);
		fillStroke(ctx, "#e0683f", 6);
		ctx.restore();
	}
	/* Wall, window, clock, plant and floor with parallax. o: floor, wall, winX, winY, clock ([h, m], false hides),
	   plant (false hides). Leaves the camera at depth 1 for the subject. */
	function officeBG(ctx, t, cam, o = {}) {
		const fl = o.floor || 1190;
		applyCam(ctx, cam, 0.25);
		ctx.fillStyle = o.wall || WALL;
		ctx.fillRect(-900, -900, 2900, 3800);
		ctx.fillStyle = WALL2;
		ctx.fillRect(-900, fl - 150, 2900, 150);
		applyCam(ctx, cam, 0.35);
		drawWindow(ctx, o.winX ?? 90, o.winY ?? 230, 400, 470, t);
		if (o.clock !== false) {
			const [hour, minute] = o.clock || [10, 10];
			drawWallClock(ctx, 850, 330, 96, hour, minute);
		}
		applyCam(ctx, cam, 0.6);
		if (o.plant !== false) drawPlant(ctx, 1010, fl - 34, 1.1);
		applyCam(ctx, cam, 1);
		ctx.fillStyle = FLOORC;
		ctx.fillRect(-900, fl, 2900, 2200);
		line(ctx, -900, fl, 2000, fl, 8);
		for (let i = -7; i <= 7; i++)
			line(
				ctx,
				540 + i * 170,
				fl,
				540 + i * 620,
				fl + 1400,
				5,
				"rgba(120,70,20,.3)",
			);
		for (const dy of [70, 190, 360, 590])
			line(ctx, -900, fl + dy, 2000, fl + dy, 5, "rgba(120,70,20,.3)");
	}
	function drawDesk(ctx, x0, x1, y, h = 900) {
		ctx.fillStyle = "rgba(40,20,30,.2)";
		ctx.fillRect(x0, y + 46, x1 - x0, 30);
		ctx.beginPath();
		ctx.rect(x0 + 24, y + 40, x1 - x0 - 48, h);
		fillStroke(ctx, WOOD2, 7);
		for (const dx of [0.25, 0.75]) {
			const cx = x0 + (x1 - x0) * dx;
			rrect(ctx, cx - 120, y + 110, 240, 90, 10);
			fillStroke(ctx, "#b9733a", 6);
			circle(ctx, cx, y + 155, 11);
			fillStroke(ctx, "#e8c04a", 5);
		}
		rrect(ctx, x0, y, x1 - x0, 48, 10);
		fillStroke(ctx, WOOD, 7);
	}
	// A desk seen from above, as a backdrop for close-ups of paper and phones.
	function woodTop(ctx) {
		ctx.fillStyle = WOOD;
		ctx.fillRect(-500, -500, 2100, 2900);
		for (let y = -500; y < 2400; y += 190)
			line(ctx, -500, y, 1600, y + 20, 6, WOOD2);
	}

	// ---------- things on a desk ----------
	function drawMonitor(ctx, cx, base, w, h, fn) {
		const x = cx - w / 2;
		const y = base - h - 60;
		path(ctx, [
			[cx - 36, base - 66],
			[cx + 36, base - 66],
			[cx + 50, base - 10],
			[cx - 50, base - 10],
		]);
		fillStroke(ctx, "#55505e", 7);
		rrect(ctx, cx - 90, base - 14, 180, 18, 8);
		fillStroke(ctx, "#55505e", 6);
		rrect(ctx, x, y, w, h, 20);
		fillStroke(ctx, "#2a2730", 8);
		const m = 18;
		ctx.save();
		rrect(ctx, x + m, y + m, w - m * 2, h - m * 2, 8);
		ctx.clip();
		ctx.translate(x + m, y + m);
		fn(ctx, w - m * 2, h - m * 2);
		ctx.restore();
	}
	function drawCoffee(ctx, x, y, s, tilt = 0) {
		ctx.save();
		ctx.translate(x, y);
		ctx.rotate(tilt);
		ctx.scale(s, s);
		ctx.beginPath();
		ctx.arc(52, -48, 26, -1.5, 1.5);
		ctx.lineWidth = 11;
		ctx.strokeStyle = INK;
		ctx.stroke();
		rrect(ctx, -50, -96, 100, 96, 12);
		fillStroke(ctx, "#f8f4ea", 7);
		ctx.fillStyle = "#6a3f22";
		ctx.fillRect(-44, -92, 88, 12);
		ctx.restore();
	}
	function drawPhone(ctx, cx, cy, w, h, rot, fn) {
		ctx.save();
		ctx.translate(cx, cy);
		ctx.rotate(rot);
		rrect(ctx, -w / 2 + 6, -h / 2 + 12, w, h, 58);
		ctx.fillStyle = "rgba(40,20,30,.25)";
		ctx.fill();
		rrect(ctx, -w / 2, -h / 2, w, h, 58);
		fillStroke(ctx, "#1f1c24", 8);
		const m = 20;
		const sw = w - m * 2;
		const sh = h - m * 2;
		ctx.save();
		rrect(ctx, -sw / 2, -sh / 2, sw, sh, 40);
		ctx.clip();
		ctx.translate(-sw / 2, -sh / 2);
		fn(ctx, sw, sh);
		ctx.restore();
		ctx.restore();
	}
	function chatScreen(ctx, sw, sh, title) {
		ctx.fillStyle = CHAT_BG;
		ctx.fillRect(0, 0, sw, sh);
		ctx.fillStyle = "#f5f7fa";
		ctx.fillRect(0, 0, sw, 112);
		line(ctx, 0, 112, sw, 112, 4, "rgba(0,0,0,.2)");
		text(ctx, title, sw / 2, 60, fitSize(ctx, title, sw - 60, 48), INK);
	}
	// One chat bubble. Returns the height it takes, so a list can stack. o: size, me, name, k, ring.
	function chatBubble(ctx, sw, y, str, o = {}) {
		const size = o.size || 48;
		const me = !!o.me;
		const pad = 24;
		const maxW = sw * 0.76;
		const lh = size * 1.32;
		ctx.font = fontOf(size, 600);
		const lines = wrapKo(ctx, str, maxW - pad * 2);
		const bw =
			Math.max(0, ...lines.map((l) => ctx.measureText(l).width)) + pad * 2;
		const bh = lines.length * lh + pad * 1.4;
		const nameH = o.name && !me ? 46 : 0;
		const x = me ? sw - bw - 24 : 24;
		const by = y + nameH;
		const k = o.k == null ? 1 : o.k;
		if (k > 0) {
			popped(ctx, me ? x + bw : x, by + bh / 2, k, () => {
				if (nameH)
					text(ctx, o.name, x + 6, y + 20, 34, "#39465a", null, 0, 600, "left");
				rrect(ctx, x, by, bw, bh, 26);
				fillStroke(ctx, me ? CHAT_ME : "#fff", 0);
				if (o.ring) {
					rrect(ctx, x - 8, by - 8, bw + 16, bh + 16, 32);
					ctx.lineWidth = 8;
					ctx.strokeStyle = o.ring;
					ctx.stroke();
				}
				lines.forEach((l, i) => {
					text(
						ctx,
						l,
						x + pad,
						by + pad * 0.7 + lh * (i + 0.5),
						size,
						"#1c1c20",
						null,
						0,
						600,
						"left",
					);
				});
			});
		}
		return nameH + bh + 22;
	}
	// Arms coming into a close-up from the frame edge, holding what the viewer reads.
	function drawArmsHolding(ctx, x0, y0, x1, y1, lw = 34) {
		ctx.beginPath();
		ctx.moveTo(x0, y0);
		ctx.quadraticCurveTo((x0 + x1) / 2 + 20, (y0 + y1) / 2 + 40, x1, y1);
		ctx.lineWidth = lw;
		ctx.strokeStyle = INK;
		ctx.lineCap = "round";
		ctx.stroke();
		circle(ctx, x1, y1, lw * 1.15);
		ctx.fillStyle = INK;
		ctx.fill();
	}
	function paperBase(ctx, x, y, w, h, col = PAPER) {
		ctx.fillStyle = "rgba(30,10,20,.28)";
		ctx.fillRect(x + 12, y + 16, w, h);
		ctx.beginPath();
		ctx.moveTo(x, y);
		ctx.lineTo(x + w - 60, y);
		ctx.lineTo(x + w, y + 60);
		ctx.lineTo(x + w, y + h);
		ctx.lineTo(x, y + h);
		ctx.closePath();
		fillStroke(ctx, col, 7);
		path(ctx, [
			[x + w - 60, y],
			[x + w, y + 60],
			[x + w - 60, y + 60],
		]);
		fillStroke(ctx, "#e6dcc2", 5);
	}
	// A small document: a title, a rule and one big line. hl (0..1) sweeps a marker over that line.
	function miniDoc(ctx, cx, cy, w, h, rot, title, big, hl = 0, o = {}) {
		ctx.save();
		ctx.translate(cx, cy);
		ctx.rotate(rot);
		const x = -w / 2;
		const y = -h / 2;
		paperBase(ctx, x, y, w, h, o.col || PAPER);
		const ts = fitSize(ctx, title, w - 120, o.titleSize || 60);
		text(ctx, title, 0, y + ts * 0.95, ts, "#30242c");
		line(ctx, x + 40, y + ts * 1.7, x + w - 40, y + ts * 1.7, 5, "#30242c");
		const ds = fitSize(ctx, big, w - 100, o.bigSize || 74);
		const dy = y + h - ds * 0.95;
		if (hl > 0) {
			ctx.fillStyle = MARK;
			ctx.fillRect(x + 36, dy - ds * 0.66, (w - 72) * hl, ds * 1.3);
		}
		text(ctx, big, 0, dy, ds, o.bigCol || "#30242c");
		ctx.restore();
	}
	function drawStampX(ctx, x, y, r, k = 1) {
		if (k <= 0) return;
		ctx.save();
		ctx.translate(x, y);
		ctx.scale(k, k);
		ctx.lineCap = "round";
		for (const [lw, col] of [
			[r * 0.34, INK],
			[r * 0.22, REDX],
		]) {
			ctx.lineWidth = lw;
			ctx.strokeStyle = col;
			ctx.beginPath();
			ctx.moveTo(-r, -r);
			ctx.lineTo(r, r);
			ctx.moveTo(r, -r);
			ctx.lineTo(-r, r);
			ctx.stroke();
		}
		ctx.restore();
	}
	function inkStamp(ctx, x, y, str, size, rot, col = REDX, k = 1) {
		if (k <= 0) return;
		ctx.save();
		ctx.translate(x, y);
		ctx.rotate(rot);
		ctx.scale(k, k);
		ctx.font = fontOf(size, 800);
		const w = ctx.measureText(str).width + size * 0.9;
		const h = size * 1.5;
		rrect(ctx, -w / 2, -h / 2, w, h, 16);
		ctx.fillStyle = "rgba(255,255,255,.75)";
		ctx.fill();
		ctx.lineWidth = size * 0.11;
		ctx.strokeStyle = col;
		ctx.stroke();
		text(ctx, str, 0, 2, size, col);
		ctx.restore();
	}
	function drawEnvelope(ctx, cx, cy, w, open = 0, rot = 0, letter) {
		const h = w * 0.66;
		const x = -w / 2;
		const y = -h / 2;
		ctx.save();
		ctx.translate(cx, cy);
		ctx.rotate(rot);
		ctx.fillStyle = "rgba(30,10,20,.25)";
		ctx.fillRect(x + 10, y + 16, w, h);
		rrect(ctx, x, y, w, h, 12);
		fillStroke(ctx, "#dfe9f5", 7);
		const tip = lerp(h * 0.08, -h * 0.62, open);
		if (open > 0.5) {
			path(ctx, [
				[x, y],
				[0, y + tip],
				[-x, y],
			]);
			fillStroke(ctx, "#cfdded", 7);
		}
		if (letter) letter(ctx);
		path(ctx, [
			[x, y + h],
			[0, y + h * 0.46],
			[-x, y + h],
		]);
		fillStroke(ctx, "#f6faff", 7);
		path(ctx, [
			[x, y],
			[x, y + h],
			[0, y + h * 0.46],
		]);
		fillStroke(ctx, "#eaf1fa", 7);
		path(ctx, [
			[-x, y],
			[-x, y + h],
			[0, y + h * 0.46],
		]);
		fillStroke(ctx, "#eaf1fa", 7);
		if (open <= 0.5) {
			path(ctx, [
				[x, y],
				[0, y + h * 0.55 * (1 - open * 2) + 8],
				[-x, y],
			]);
			fillStroke(ctx, "#f6faff", 7);
		}
		ctx.restore();
	}
	function drawFolder(ctx, cx, cy, w, col = "#ffb627", back = "#d9962a") {
		const h = w * 0.72;
		const x = cx - w / 2;
		const y = cy - h / 2;
		ctx.beginPath();
		ctx.moveTo(x, y + 26);
		ctx.quadraticCurveTo(x, y, x + 26, y);
		ctx.lineTo(x + w * 0.36, y);
		ctx.lineTo(x + w * 0.46, y + h * 0.16);
		ctx.lineTo(x + w, y + h * 0.16);
		ctx.lineTo(x + w, y + h);
		ctx.lineTo(x, y + h);
		ctx.closePath();
		fillStroke(ctx, back, 7);
		rrect(ctx, x, y + h * 0.28, w, h * 0.72, 16);
		fillStroke(ctx, col, 7);
	}
	function drawMailIcon(ctx, cx, cy, w) {
		const h = w * 0.7;
		rrect(ctx, cx - w / 2, cy - h / 2, w, h, 12);
		fillStroke(ctx, "#f6faff", 7);
		ctx.beginPath();
		ctx.moveTo(cx - w / 2 + 6, cy - h / 2 + 6);
		ctx.lineTo(cx, cy + h * 0.1);
		ctx.lineTo(cx + w / 2 - 6, cy - h / 2 + 6);
		ctx.lineWidth = 7;
		ctx.strokeStyle = REDX;
		ctx.lineJoin = "round";
		ctx.stroke();
	}
	function drawMagnifier(ctx, x, y, r, rot = -0.7) {
		ctx.save();
		ctx.translate(x, y);
		ctx.rotate(rot);
		rrect(ctx, -r * 0.15, r * 0.92, r * 0.3, r * 1.25, r * 0.12);
		fillStroke(ctx, "#7a4527", r * 0.09);
		circle(ctx, 0, 0, r);
		ctx.fillStyle = "rgba(190,235,255,.55)";
		ctx.fill();
		ctx.lineWidth = r * 0.17;
		ctx.strokeStyle = INK;
		ctx.stroke();
		ctx.beginPath();
		ctx.arc(0, 0, r * 0.68, 3.5, 4.4);
		ctx.lineWidth = r * 0.11;
		ctx.strokeStyle = "#fff";
		ctx.lineCap = "round";
		ctx.stroke();
		ctx.restore();
	}
	/* A speech bubble inside the safe area. body is a string, wrapped to the bubble in pixels,
	   or an array of ready lines. h null sizes the bubble to its lines. (tx, ty) is the tail tip.
	   Returns the box actually drawn. */
	function drawSpeech(
		ctx,
		cx,
		cy,
		w,
		h,
		tx,
		ty,
		body,
		size,
		col = INK,
		fill = "#fff",
	) {
		const pad = size * 0.6;
		const bw = Math.min(w, SAFE.x1 - SAFE.x0);
		ctx.font = fontOf(size, 800);
		const lines =
			typeof body === "string" ? wrapKo(ctx, body, bw - pad * 2) : body;
		const lh = size * 1.24;
		const bh = h ?? lines.length * lh + pad * 2;
		const bcx = clamp(cx, SAFE.x0 + bw / 2, SAFE.x1 - bw / 2);
		const x = bcx - bw / 2;
		const y = cy - bh / 2;
		const bx = clamp(tx, x + 60, x + bw - 110);
		rrect(ctx, x, y, bw, bh, Math.min(bh * 0.4, 60));
		fillStroke(ctx, fill, 8);
		const edge = ty < cy ? y + 4 : y + bh - 4;
		path(ctx, [
			[bx, edge],
			[tx, ty],
			[bx + 62, edge],
		]);
		fillStroke(ctx, fill, 8);
		ctx.fillStyle = fill;
		ctx.fillRect(bx + 7, ty < cy ? y - 8 : y + bh - 14, 44, 22);
		lines.forEach((l, i) => {
			text(ctx, l, bcx, cy + (i - (lines.length - 1) / 2) * lh, size, col);
		});
		return { x, y, w: bw, h: bh, lines };
	}
	// Returns the width it takes, so a row of chips can be laid out.
	function drawChip(
		ctx,
		cx,
		cy,
		str,
		size,
		bg = INK,
		fg = "#fff",
		weight = 600,
	) {
		ctx.font = fontOf(size, weight);
		const w = ctx.measureText(str).width + size * 1.1;
		const h = size * 1.7;
		rrect(ctx, cx - w / 2, cy - h / 2, w, h, h / 2);
		fillStroke(ctx, bg, 0);
		text(ctx, str, cx, cy + 1, size, fg, null, 0, weight);
		return w;
	}
	function drawSearchBar(ctx, x, y, w, h, str, caret) {
		rrect(ctx, x, y, w, h, h / 2);
		fillStroke(ctx, "#f0f1f4", 6);
		const r = h * 0.2;
		circle(ctx, x + h * 0.55, y + h * 0.45, r);
		ctx.lineWidth = 7;
		ctx.strokeStyle = "#555";
		ctx.stroke();
		line(
			ctx,
			x + h * 0.55 + r * 0.7,
			y + h * 0.45 + r * 0.7,
			x + h * 0.55 + r * 1.5,
			y + h * 0.45 + r * 1.5,
			7,
			"#555",
		);
		const size = fitSize(ctx, str, w - h * 1.6, h * 0.5);
		text(ctx, str, x + h, y + h / 2 + 2, size, "#1c1c20", null, 0, 800, "left");
		if (caret) {
			const tw = ctx.measureText(str).width;
			line(
				ctx,
				x + h + tw + 8,
				y + h * 0.24,
				x + h + tw + 8,
				y + h * 0.76,
				5,
				"#2f63c9",
			);
		}
	}
	const EXT_COLORS = {
		xlsx: "#2f9a4a",
		pptx: "#e0683f",
		pdf: "#d42a2a",
		md: "#55505e",
		hwpx: "#2f63c9",
	};
	function drawFileRow(ctx, x, y, w, name, ext) {
		rrect(ctx, x, y, 56, 68, 8);
		fillStroke(ctx, EXT_COLORS[ext] || "#55505e", 5);
		text(ctx, ext, x + 28, y + 36, fitSize(ctx, ext, 48, 21), "#fff");
		const size = fitSize(ctx, name, w - 76, 44, 600);
		text(ctx, name, x + 76, y + 36, size, "#1c1c20", null, 0, 600, "left");
	}
	function rays(ctx, cx, cy, t, col, n = 18) {
		ctx.save();
		ctx.translate(cx, cy);
		ctx.rotate(t * 0.25);
		ctx.fillStyle = col;
		for (let i = 0; i < n; i++) {
			ctx.rotate(TAU / n);
			path(ctx, [
				[-70, 120],
				[70, 120],
				[0, 2300],
			]);
			ctx.fill();
		}
		ctx.restore();
	}

	// ---------- looks for the people: values for the rig's hat, torsoDeco and overFace hooks ----------
	const hairCap = (col) => (ctx, hx, hy, hr, lw) => {
		ctx.beginPath();
		ctx.arc(hx, hy, hr * 1.04, Math.PI * 1.03, Math.PI * 1.97);
		ctx.quadraticCurveTo(
			hx + hr * 0.78,
			hy - hr * 0.52,
			hx + hr * 0.22,
			hy - hr * 0.62,
		);
		ctx.quadraticCurveTo(
			hx - hr * 0.3,
			hy - hr * 0.42,
			hx - hr * 0.72,
			hy - hr * 0.5,
		);
		ctx.quadraticCurveTo(
			hx - hr * 0.95,
			hy - hr * 0.35,
			hx - hr * 1.03,
			hy - hr * 0.1,
		);
		ctx.closePath();
		fillStroke(ctx, col, lw);
	};
	const hairBun = (col) => (ctx, hx, hy, hr, lw) => {
		circle(ctx, hx, hy - hr * 1.2, hr * 0.34);
		fillStroke(ctx, col, lw);
		hairCap(col)(ctx, hx, hy, hr, lw);
	};
	const tieDeco = (col) => (ctx, tw, tTop) => {
		path(ctx, [
			[-0.024, tTop - 0.01],
			[0.024, tTop - 0.01],
			[0.016, tTop + 0.05],
			[0.038, tTop + 0.2],
			[0, tTop + 0.25],
			[-0.038, tTop + 0.2],
			[-0.016, tTop + 0.05],
		]);
		fillStroke(ctx, col, 0.01);
	};
	const glasses = (ctx, hx, hy) => {
		for (const sd of [-1, 1]) {
			circle(ctx, hx + sd * 0.072, hy - 0.005, 0.062);
			ctx.lineWidth = 0.012;
			ctx.strokeStyle = INK;
			ctx.stroke();
		}
		line(ctx, hx - 0.012, hy - 0.012, hx + 0.012, hy - 0.012, 0.012);
	};
	const moustache = (ctx, hx, hy) => {
		ctx.beginPath();
		ctx.moveTo(hx - 0.065, hy + 0.06);
		ctx.quadraticCurveTo(hx - 0.03, hy + 0.013, hx, hy + 0.04);
		ctx.quadraticCurveTo(hx + 0.03, hy + 0.013, hx + 0.065, hy + 0.06);
		ctx.quadraticCurveTo(hx, hy + 0.06, hx - 0.065, hy + 0.06);
		ctx.fillStyle = "#4a4650";
		ctx.fill();
	};
	const WORKER = {
		color: "#f7c531",
		hat: hairCap("#2a2230"),
		torsoDeco: tieDeco("#2a3f8f"),
	};
	const BOSS = {
		color: "#2a3f8f",
		hat: hairCap("#8a8590"),
		torsoDeco: tieDeco("#e0392f"),
		overFace: moustache,
	};
	const MATE = (color, hair) => ({ color, hat: hairCap(hair) });

	const api = {
		WALL,
		WALL2,
		FLOORC,
		WOOD,
		WOOD2,
		PAPER,
		MARK,
		REDX,
		wrapKo,
		fitSize,
		popAt,
		popped,
		drawWindow,
		drawWallClock,
		drawPlant,
		officeBG,
		drawDesk,
		woodTop,
		drawMonitor,
		drawCoffee,
		drawPhone,
		chatScreen,
		chatBubble,
		drawArmsHolding,
		paperBase,
		miniDoc,
		drawStampX,
		inkStamp,
		drawEnvelope,
		drawFolder,
		drawMailIcon,
		drawMagnifier,
		drawSpeech,
		drawChip,
		drawSearchBar,
		drawFileRow,
		rays,
		hairCap,
		hairBun,
		tieDeco,
		glasses,
		moustache,
		WORKER,
		BOSS,
		MATE,
	};
	if (typeof window !== "undefined") window.PROPS = api;
	if (typeof module !== "undefined") module.exports = api;
})();
