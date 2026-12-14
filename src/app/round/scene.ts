/**
 * Everything the round draws: the hole view, the golfers, the discs, the camera director, and the
 * flight effects. The director decides what they show; this owns their lifetimes.
 */
import type { PerspectiveCamera } from 'three';
import type {
  CharacterView, DiscDef, DiscView, GameRenderer, GolferDef, HoleView, HoleWorld, Settings, WindState,
} from '../../core/types';
import { buildHoleView, createCharacter, createDiscView } from '../../render';
import { createAceCameraDirector, type AceCameraDirector } from '../../render/camera';
import { whenCharacterReady } from '../../render/character';
import { createAceFlightFx, type AceFlightFx } from '../../render/fx';
import { registerWorld } from '../../render/fx/registry';
import { isAceRenderer, type AceRenderer } from '../../render/renderer';
import { jobEnd, jobStart, JOBS_ON } from '../../render/jobs';
import { acquireWaterNormals } from '../../render/terrain/textures';

export class RoundScene {
  readonly gr: GameRenderer;
  readonly camera: AceCameraDirector;
  readonly fx: AceFlightFx;
  world: HoleWorld | null = null;
  hole: HoleView | null = null;
  private golfers = new Map<string, CharacterView>();
  /** The same golfers as a list, so the frame loop walks them without an iterator. */
  private golferList: CharacterView[] = [];
  /** Per player, one view per disc model thrown, so a resting disc stays put while others throw. */
  private discs: Map<string, DiscView>[] = [];
  /** Per player, the disc view left lying on the course, or null. */
  private resting: (DiscView | null)[] = [];
  private pending: { world: HoleWorld; view: Promise<HoleView | null>; ready: boolean } | null = null;
  private disposed = false;
  /** The renderer's own API, for compiling and uploading a hole before it shows; null for another renderer. */
  private readonly ace: AceRenderer | null;
  /** Lets go of shared textures held for the round (holdShared). */
  private readonly held: (() => void)[] = [];

  constructor(gr: GameRenderer, settings: Settings, players: number) {
    this.gr = gr;
    this.ace = isAceRenderer(gr) ? gr : null;
    this.camera = createAceCameraDirector(gr, settings);
    this.fx = createAceFlightFx(gr);
    for (let i = 0; i < players; i++) {
      this.discs.push(new Map());
      this.resting.push(null);
    }
  }

  get threeCamera(): PerspectiveCamera {
    return this.gr.camera;
  }

  /** Put a built hole in the scene, replacing the last one. setHole also shares the world with the effects. */
  showHole(world: HoleWorld, view: HoleView): void {
    const old = this.hole;
    this.world = world;
    this.hole = view;
    this.gr.scene.add(view.object);
    this.camera.setHole(world);
    this.fx.setWorld(world);
    // The old hole's programs stay made: the new one's own were compiled ahead, and anything made
    // later in the round (a deer, a first throw) finds its program from an earlier hole.
    this.ace?.keepPrograms();
    // Built before the old one goes, so shared ground textures are not decoded twice.
    old?.dispose();
    for (let i = 0; i < this.resting.length; i++) this.setResting(i, null);
  }

  /**
   * Start building a hole view in the background, once `before` settles (work made elsewhere that
   * the build takes, such as the worker's horizon map). Errors come back as null.
   */
  prebuild(world: HoleWorld, before?: Promise<unknown>): void {
    if (this.pending?.world === world) return;
    void this.pending?.view.then((v) => v?.dispose());
    const entry: { world: HoleWorld; view: Promise<HoleView | null>; ready: boolean } = { world, view: Promise.resolve(null), ready: false };
    entry.view = (before ?? Promise.resolve())
      .catch(() => undefined)
      .then(() => buildHoleView(this.gr, world))
      .then(async (v) => {
        // Compiled and uploaded behind the summary or the loading screen, not on the flyover's first frames.
        if (this.ace && !this.disposed) await this.ace.prepare(v.object);
        return v;
      })
      .catch((err: unknown) => {
        console.error('Hole view failed to build.', err);
        return null;
      })
      .then((v) => {
        entry.ready = true;
        return v;
      });
    this.pending = entry;
  }

  /** True once the background build for this world has finished. */
  isReady(world: HoleWorld): boolean {
    return this.pending?.world === world && this.pending.ready;
  }

  /** The prebuilt view for this world, building it now if it was not started. */
  async takeHole(world: HoleWorld): Promise<HoleView> {
    if (this.pending?.world !== world) this.prebuild(world);
    const p = this.pending!;
    this.pending = null;
    const view = await p.view;
    if (!view) throw new Error(`Hole ${world.number} could not be drawn.`);
    if (this.disposed) {
      view.dispose();
      throw new Error('round ended while a hole was loading');
    }
    return view;
  }

  /**
   * Compile and upload whatever in the scene has not drawn yet (golfers, discs, effects) while the
   * loading screen is up.
   */
  async prepareAll(): Promise<void> {
    if (this.ace && !this.disposed) await this.ace.prepare(this.gr.scene);
  }

  /**
   * Make the shared textures a later hole of the round will want while the round loads, and keep
   * them for the round, so the hole that first needs one does not make it behind a summary.
   */
  holdShared(water: boolean): void {
    if (!this.ace || this.disposed) return;
    if (water) this.held.push(acquireWaterNormals(this.ace).release);
  }

  /** Build each golfer once. Slow the first time, so callers yield between them for the loading bar. */
  async addGolfer(def: GolferDef): Promise<CharacterView> {
    let v = this.golfers.get(def.id);
    if (!v) {
      v = createCharacter(def);
      v.object.visible = false;
      this.gr.scene.add(v.object);
      this.golfers.set(def.id, v);
      this.golferList.push(v);
      await whenCharacterReady(v);
    }
    return v;
  }

  golfer(id: string): CharacterView | null {
    return this.golfers.get(id) ?? null;
  }

  /** Only the golfer up shows. */
  showOnlyGolfer(id: string | null): void {
    for (const [k, v] of this.golfers) v.object.visible = k === id;
  }

  disc(player: number, def: DiscDef): DiscView {
    const map = this.discs[player];
    let v = map.get(def.id);
    if (!v) {
      v = createDiscView(def);
      v.setVisible(false);
      this.gr.scene.add(v.object);
      map.set(def.id, v);
    }
    return v;
  }

  /** The disc a player left on the course. Null picks it up. */
  setResting(player: number, view: DiscView | null): void {
    const old = this.resting[player];
    if (old && old !== view) old.setVisible(false);
    this.resting[player] = view;
    if (view) view.setVisible(true);
  }

  restingDisc(player: number): DiscView | null {
    return this.resting[player] ?? null;
  }

  /** Advance animation and draw. Camera first, then everything that reads the camera. */
  frame(dt: number, wind: WindState): void {
    const j = jobStart();
    this.camera.update(dt);
    for (let i = 0; i < this.golferList.length; i++) {
      const g = this.golferList[i];
      if (g.object.visible) g.update(dt);
    }
    this.hole?.update(dt, this.gr.camera, wind);
    this.fx.update(dt, this.gr.camera);
    jobEnd('views update', j);
    if (!JOBS_ON) {
      this.gr.render(dt);
      return;
    }
    // A frame that made programs compiled shaders; one that made textures uploaded them.
    const info = this.gr.three.info;
    const programs = info.programs?.length ?? 0;
    const textures = info.memory.textures;
    const geometries = info.memory.geometries;
    const r = jobStart();
    this.gr.render(dt);
    const made = info.programs?.length ?? 0;
    const name = made > programs ? 'render: shader compile'
      : info.memory.textures > textures ? 'render: texture upload'
        : info.memory.geometries > geometries ? 'render: geometry upload' : 'render';
    if (made > programs) {
      const names = info.programs!.slice(programs).map((p) => `${p.name}|${String(p.cacheKey)}`);
      performance.measure(name, { start: r, end: performance.now(), detail: names });
    } else jobEnd(name, r);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.hole?.dispose();
    this.hole = null;
    void this.pending?.view.then((v) => v?.dispose());
    this.pending = null;
    this.fx.dispose();
    for (const g of this.golferList) g.dispose();
    this.golfers.clear();
    this.golferList.length = 0;
    for (const m of this.discs) {
      for (const d of m.values()) {
        d.object.removeFromParent();
        d.dispose();
      }
      m.clear();
    }
    // The camera director has no way to forget a world; the shared registry does.
    registerWorld(this.gr, null);
    this.ace?.releasePrograms();
    for (const r of this.held.splice(0)) r();
  }
}
