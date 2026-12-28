// A neutral example: a library card comes back, gets stamped, and the reader is pleased. Copy it into a project's
// assets/visual/3d/ and rewrite the shots. Scene code belongs to the project; only the helpers it calls are shared.
(function () {
  const {
    shot, V, cam, place, shake, range, smooth, easeOut, easeInOut, lerp,
    makeHuman, gripSheet, paperDoc, paperStack, phoneProp, deskProp, cardProp, stampProp, impactShot,
  } = window.Toon3D;

  const CARD = { title: '도서 대출증', sub: '시립 도서관 예시', label: '반납일', value: '5월 20일' };
  const dofAt = (c, p, aperture = 0.003, maxblur = 0.008) => ({ focus: c.position.distanceTo(p), aperture, maxblur });
  const breathe = (t, k = 1) => Math.sin(t * 1.7) * 0.012 * k;
  const SIT = {
    lHip: [-1.5, 0, 0.07], rHip: [-1.5, 0, -0.07], lKn: [1.5, 0, 0], rKn: [1.5, 0, 0], drop: -0.4,
    lSh: [0, 0, 0.16], rSh: [0, 0, -0.16], lEl: [-0.3, 0, 0], rEl: [-0.3, 0, 0],
  };

  // The reader holds the card up in both hands and looks up from it.
  shot('hold', ({ makeStage, cues }) => {
    const scene = makeStage({ shadowSize: 1.8, sunDir: [-2, 6, 6] });
    scene.add(deskProp());
    const stack = paperStack();
    stack.position.set(0.52, 0.765, -0.14);
    scene.add(stack);
    const reader = makeHuman();
    reader.root.position.set(0, 0, -0.74);
    scene.add(reader.root);
    const doc = paperDoc({ ...CARD, w: 0.32 });
    doc.setValue(0.85);
    scene.add(doc);
    const camera = cam(32);
    return {
      scene,
      camera,
      update(t) {
        const up = smooth(range(t, cues.look, cues.look + 0.4));
        reader.setPose({ ...SIT, chest: [0.05 - 0.05 * up + breathe(t), 0, 0], neck: [lerp(0.3, -0.02, up), 0, 0], head: [lerp(0.16, -0.04, up), 0, 0] });
        doc.position.set(0, 0.93 + 0.03 * up, -0.34);
        doc.rotation.set(-0.12, 0, 0);
        gripSheet(reader, 'l', doc, [0.152, -0.14]);
        gripSheet(reader, 'r', doc, [-0.152, -0.14]);
        reader.setFace({ open: 0.7 * smooth(range(t, cues.look + 0.1, cues.look + 0.45)), brow: up, gy: lerp(-0.42, 0.02, up), lid: lerp(0.22, 0, up) });
        const k = easeInOut(range(t, 0, 3.4));
        const s = shake(t, 0.5, 5);
        place(camera, [0.12 + s[0], lerp(1.46, 1.5, k) + s[1], lerp(2.4, 2.25, k)], [0, 0.9, -0.6]);
        return { dof: dofAt(camera, V(0, 1.2, -0.45), 0.002, 0.006) };
      },
    };
  });

  // A message pops up on a phone.
  shot('phone', ({ makeStage, cues }) => {
    const scene = makeStage({ shadowSize: 1.6, sunDir: [-1.5, 4, 6] });
    const phone = phoneProp({ room: '도서관 안내', bubbles: [{ y: 0.13, w: 0.37, h: 0.2, lines: ['책을 반납해', '주시겠어요?'], size: 92, lead: 118 }] });
    scene.add(phone);
    const camera = cam(30);
    return {
      scene,
      camera,
      update(t) {
        const k = easeOut(range(t, 0, 0.32));
        phone.position.set(0, lerp(0.55, 1.26, k), 0);
        phone.rotation.set(lerp(-0.9, -0.05, k), lerp(0.5, 0.08, k), lerp(-0.2, 0.02, k));
        const p = range(t, cues.bubble, cues.bubble + 0.22);
        phone.setBubble(0, p <= 0 ? 0 : easeOut(p) + Math.sin(p * Math.PI) * 0.12);
        const s = shake(t, 0.4, 6);
        place(camera, [0.03 + s[0], 1.2 + s[1], lerp(3.05, 2.9, easeOut(range(t, 0, 1.3)))], [0, 1.076, 0]);
        return { dof: dofAt(camera, V(0, 1.2, 0), 0.0015, 0.005) };
      },
    };
  });

  // Slow-motion impact: the stamp falls, hits, the camera shakes and ink flies. impactShot owns all of that.
  shot('impact', ({ makeStage, cues }) => {
    const scene = makeStage({ shadowSize: 1.0, sunDir: [-2, 6, 3] });
    scene.add(deskProp());
    const card = cardProp(0.62, 0.74, (g, W, H, text) => {
      g.fillStyle = '#2a5bb8';
      g.fillRect(0, 0, W, 230);
      text(g, '도서 대출증', W / 2, 160, 130, 800, '#ffffff', 'center', W - 140);
      text(g, '5월 20일', W / 2, 820, 268, 800, '#1b2233', 'center', W - 200);
      g.fillStyle = '#c9ccd2';
      for (let i = 0; i < 4; i++) g.fillRect(120, 1060 + i * 90, W - 240, 26);
    }, { depth: 0.004, emissive: 0.1 });
    card.rotation.x = -Math.PI / 2;
    card.position.set(0, 0.771, 0.05);
    scene.add(card);
    const POINT = [0, 0.773, -0.045];
    const mark = cardProp(0.56, 0.3, (g, W, H, text) => {
      g.fillStyle = '#fcf2ec';
      g.fillRect(0, 0, W, H);
      g.strokeStyle = '#c4121c';
      g.lineWidth = 34;
      g.strokeRect(24, 24, W - 48, H - 48);
      text(g, '반납 완료', W / 2, H / 2 + 92, 262, 800, '#c4121c', 'center', W - 160);
    }, { depth: 0.0006, emissive: 0.08, r: 0.012 });
    mark.rotation.set(-Math.PI / 2, 0, 0.09);
    mark.position.set(POINT[0], POINT[1] + 0.0005, POINT[2]);
    scene.add(mark);
    const stamp = stampProp();
    stamp.rotation.y = 0.09;
    scene.add(stamp);
    const fx = impactShot(scene, stamp, { point: POINT, at: cues.hit, scale: 1.3 });
    const camera = cam(34);
    return {
      scene,
      camera,
      update(t) {
        const f = fx.update(t);
        mark.visible = f.hit;
        card.position.y = 0.771 - f.dent;
        mark.position.y = POINT[1] + 0.0005 - f.dent;
        const k = easeInOut(range(t, 0, cues.hit + 0.8));
        const s = shake(t * f.shakeRate, f.shakeAmp, 8);
        place(camera, [lerp(0.24, 0.06, k) + s[0], lerp(2.75, 2.55, k) + s[1], lerp(1.3, 1.1, k)], [0, 0.72, -0.12]);
        return { dof: dofAt(camera, V(0, 0.78, POINT[2]), 0.0007, 0.004), bloom: f.bloom };
      },
    };
  });

  // Close on the reader: the card held at the chest, then a smile.
  shot('closeup', ({ makeStage, cues }) => {
    const scene = makeStage({ shadowSize: 1.4, sunDir: [-2, 6, 6] });
    const reader = makeHuman();
    reader.root.position.set(0, 0, -0.74);
    scene.add(reader.root);
    const doc = paperDoc({ ...CARD, value: '반납 완료', w: 0.3 });
    doc.setValue(0.85);
    scene.add(doc);
    const camera = cam(30);
    return {
      scene,
      camera,
      update(t) {
        const ok = smooth(range(t, cues.smile, cues.smile + 0.45));
        reader.setPose({ pelvis: [0, 0, 0], chest: [0.02 + breathe(t), 0, 0], neck: [lerp(0.2, 0.0, ok), 0, 0], head: [lerp(0.1, -0.02, ok), 0.04 * ok, 0] });
        doc.position.set(0, 1.28, -0.5);
        doc.rotation.set(-0.05, 0, 0);
        gripSheet(reader, 'l', doc, [0.142, -0.11]);
        gripSheet(reader, 'r', doc, [-0.142, -0.11]);
        reader.setFace({ grin: ok, brow: 0.2 + 0.3 * ok, frown: 0.3 * (1 - ok), gy: lerp(-0.42, 0.02, ok), lid: lerp(0.2, 0.04, ok) });
        const k = easeInOut(range(t, 0, 3.2));
        const s = shake(t, 0.4, 14);
        place(camera, [0.05 + s[0], lerp(1.48, 1.5, k) + s[1], lerp(2.4, 2.25, k)], [0, 1.25, -0.5]);
        return { dof: dofAt(camera, V(0, 1.5, -0.6), 0.0012, 0.004) };
      },
    };
  });
})();
