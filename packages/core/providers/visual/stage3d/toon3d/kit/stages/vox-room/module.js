// The voxel room and its one rig. Every source is on from the first frame and never written again; a cut picks the time of day,
// the screen, a doorway and a trackpad, and, as on a set, may take out the back wall when its camera stands there.
// The set pieces that move are handed to the actors as kit.set:
//   lid      set(k): 0 open, 1 shut; the screen's own light and the glint fade as it shuts. k: where it is now
//   door     (door closed or open) set(k): 0 shut, 1 swung out into the hall; knob(side) the knob in world metres, 'room' or 'hall'
//   screen   (screen live) { canvas, g, tex }: the glass as a canvas; the module that owns the programme draws on it every frame
function build(kit, p) {
  const { T3, scene } = kit;
  const R = T3.voxRoom;
  const time = p.time;
  const door = p.door !== 'none';
  T3.vox.roomLight(R.TIMES[time].room);
  const rm = R.room(scene, {
    laptop: p.screen,
    laptopTex: p.screen_image ? T3.tex(p.screen_image) : null,
    laptopPos: R.LAPTOP,
    screenGain: 1.0,
    monitors: p.monitors,
    window: p.window,
    wild: p.open_back ? ['back'] : [],
    time,
    door,
    trackpad: p.trackpad,
  });
  let screen = [];
  let glint = null;
  if (time === 'dusk') {
    screen = [R.roomRig(scene, rm)];
    if (p.glint) glint = R.star(scene, rm.laptopTop, 0.42, { gain: 2.4 });
  } else ({ screen, glint } = R.timeRig(scene, rm, time, { door, glint: p.glint }));
  const bright = screen.map((l) => l.intensity);
  const set = {};
  if (rm.lid) {
    set.lid = {
      k: 0,
      set(k) {
        this.k = R.clamp01(k);
        rm.setLid(this.k);
        screen.forEach((l, i) => (l.intensity = bright[i] * (1 - this.k)));
        if (glint) glint.visible = this.k < 0.05;
      },
      // the lid's group, whose matrix a hand on it follows
      group: rm.lid,
    };
  }
  if (rm.door) {
    set.door = rm.door;
    rm.door.set(p.door === 'open' ? 1 : 0);
  }
  if (rm.screenCanvas) set.screen = rm.screenCanvas;
  T3.cast.setAnchors({ ...R.ANCHORS, ...(door ? R.DOOR_ANCHORS : {}), ...(p.trackpad ? R.TRACKPAD_ANCHORS : {}) });
  return { floor: 0, set };
}
