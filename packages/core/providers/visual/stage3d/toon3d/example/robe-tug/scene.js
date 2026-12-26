// The painted look with 2D figures: two officials in gat tug one mourning robe in a palace yard. Copy it into a project's
// assets/visual/3d/ and rewrite the shot. The camera, the two figures and the pull belong to this scene; the shared parts, the yard
// (Toon3D.paintedYard) and the robe (Toon3D.tautRobe) among them, come from Toon3D.
(function () {
  const { shot, cam, place, kf, range, smooth, easeOut, lerp, figureCard, blinkAt, paintedYard, YARD_WALK, tautRobe } = window.Toon3D;
  const THREE = window.THREE;

  const FLOOR = YARD_WALK; // the top of the stone walk
  const ROBE_LIFT = FLOOR - 0.68; // the card's soles sit below ground, so the sleeves meet the hands at chest height

  shot('robe-tug', ({ makePaintedStage, cues, opts, fps }) => {
    const scene = makePaintedStage({ light: opts.light || 'day', shadowSize: 15, target: [0, 0, -2], fog: { near: 14, far: 120 } });
    paintedYard(scene);

    const left = figureCard(scene, { skin: '#ffe6cc', headSize: 128, hat: 'gat', moustache: '#2a1f22', beard: '#2a1f22', robe: { color: '#2f6db0', belt: '#c23a2c' }, shoes: '#1d1a24' }, { seed: 3, res: 1.9 });
    const right = figureCard(scene, { skin: '#ffe6cc', headSize: 128, hat: 'gat', moustache: '#2a1f22', robe: { color: '#b8332b', belt: '#27507e' }, shoes: '#1d1a24' }, { seed: 6, res: 1.9 });
    const robe = tautRobe(scene);

    const camera = cam(33);
    const yank = cues.yank;
    // the rope position: + toward the right official. A shudder that grows, then one hard yank that swings it back
    const pull = (t) => {
      const shudder = 0.016 * Math.sin(t * 27) + 0.011 * Math.sin(t * 41 + 1);
      const before = lerp(0, 0.1, smooth(range(t, 0, yank - 0.05)));
      const after = -0.22 * easeOut(range(t, yank, yank + 0.2)) + 0.08 * smooth(range(t, yank + 0.2, yank + 1.1));
      return before + after + shudder;
    };

    return {
      scene,
      camera,
      update(t) {
        const k = kf(t, [[0, 0], [3, 1]], (x) => x);
        const kick = Math.max(0, 1 - (t - yank) * fps / 7) * (t >= yank ? 1 : 0);
        const flip = kick * (Math.round(t * fps) % 2 ? 1 : -1) * 0.018;
        place(camera, [-0.06 + flip, lerp(1.34, 1.26, k) + flip * 0.5, lerp(8.9, 8.4, k)], [-0.1, 1.5, 0], lerp(0.03, 0.05, k));
        camera.updateMatrixWorld();

        const s = pull(t);
        const hit = range(t, yank, yank + 0.12);
        const relax = range(t, yank + 0.8, yank + 1.4);
        const robeAt = [s * 0.4, ROBE_LIFT, 0];
        robe.card.place(camera, robeAt);
        robe.card.blob.position.y = FLOOR + 0.012;
        // rounded first: the key has to name exactly what is drawn, or the picture would depend on the frame drawn before
        const tight = Math.round((0.65 + 0.35 * Math.abs(Math.sin(t * 9))) * 100) / 100;
        const sag = Math.round(12 * Math.sin(t * 7));
        const { left: cuffL, right: cuffR } = robe.draw(tight, sag);
        const grip = (c, o, front = true) => ({ world: [c[0] + o[0], c[1] + o[1], c[2]], front, bend: 0.1 });

        left.pose(camera, [-0.78, FLOOR, 0.75], {
          expr: t < yank ? 'strain' : hit < 1 ? 'shock' : relax < 1 ? 'angry' : 'strain',
          blink: blinkAt(t, 3, fps),
          facing: 1,
          lean: lerp(-8, -3, smooth(hit)) + s * 26,
          headTilt: 4 + 3 * Math.sin(t * 5),
          stance: 1.3,
          feet: [-10, 2],
          arms: { l: grip(cuffL, [0.03, 0.07], false), r: grip(cuffL, [0.0, -0.05]) },
        });
        right.pose(camera, [0.84, FLOOR, -0.75], {
          expr: t < yank ? 'angry' : relax < 1 ? 'strain' : 'stern',
          blink: blinkAt(t, 8, fps),
          facing: -1,
          lean: lerp(8, 12, smooth(hit)) + s * 22,
          headTilt: -5 + 3 * Math.sin(t * 4.4 + 1),
          stance: 1.3,
          feet: [-2, 10],
          arms: { l: grip(cuffR, [-0.02, 0.07]), r: grip(cuffR, [-0.03, -0.06], false) },
        });
        return { lens: { focus: camera.position.distanceTo(new THREE.Vector3(0, 1.3, 0)), cInf: 7.5, sharp: 1 } };
      },
    };
  });
})();
