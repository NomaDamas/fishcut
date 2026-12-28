// Turns one resolved cut (plan.json opts, written by ./fishcut 3d render) into a toon3d shot.
// Order is the contract between kinds: look -> stage -> camera -> actors, each actor's motion spawning its prop.
// On every frame the camera moves first, because cards turn to face it, then the actors update in the listed order.
// A stage may return set: the pieces of its set that move (a lid, a door, a screen a module draws on). Cameras, motions and
// props read them as kit.set; a stage without moving pieces leaves it empty.
window.Toon3D = window.Toon3D || {};
(function (T3) {
  const THREE = window.THREE;
  const modules = { camera: {}, motion: {}, look: {}, prop: {}, stage: {} };
  const need = (kind, id) => {
    const entry = modules[kind][id];
    if (!entry) throw new Error(`module ${kind} "${id}" was not sent to this page`);
    return entry;
  };

  function compose(ctx, cut) {
    const kit = { T3, THREE, W: ctx.W, H: ctx.H, fps: ctx.fps, frames: ctx.frames, duration: ctx.duration, cut, makePaintedStage: ctx.makePaintedStage };
    const shared = {};
    kit.actor = (id) => {
      if (!shared[id]) throw new Error(`cut ${cut.id}: no earlier actor "${id}" shares anything`);
      return shared[id];
    };
    // A cut starts with no cast and no anchors: a stage that has places hands them to Toon3D.cast, and cast motions enlist there.
    if (T3.cast) T3.cast.reset();
    const look = need('look', cut.look)(kit, cut.params.look);
    kit.scene = look.scene;
    const stage = need('stage', cut.stage)(kit, cut.params.stage) || {};
    kit.floor = stage.floor || 0;
    kit.set = stage.set || {};
    const cam = need('camera', cut.camera)({ ...kit, cues: cut.camera_cues }, cut.params.camera);
    kit.camera = cam.camera;
    const updates = cut.actors.map((actor) => {
      // A motion builds its own prop through spawn(), as the Blender kit's motions do through ctx.spawn.
      const own = {
        ...kit,
        id: actor.id,
        cues: actor.cues,
        spawn: () => need('prop', actor.prop)(kit, actor.params.prop),
        share: (data) => { shared[actor.id] = data; return data; },
      };
      return need('motion', actor.motion)(own, actor.params.motion);
    });
    return {
      scene: kit.scene,
      camera: kit.camera,
      set: kit.set,
      update(t) {
        cam.update(t);
        kit.camera.updateMatrixWorld();
        for (const update of updates) update(t);
        // A look may set the rest of the post stack (ink, bloom, grade, exposure) as post; the lens always follows the camera.
        return { ...(look.post || {}), lens: { focus: kit.camera.position.distanceTo(new THREE.Vector3(...cam.focus)), ...look.lens } };
      },
    };
  }

  T3.kit = T3.kit || {};
  T3.kit.define = (kind, id, entry) => { modules[kind][id] = entry; };
  // The page holds one shot, whose opts are the resolved cut.
  T3.kit.start = () => {
    const name = window.TOON3D.shot.shot;
    T3.shot(name, (ctx) => compose(ctx, ctx.opts));
  };
})(window.Toon3D);
