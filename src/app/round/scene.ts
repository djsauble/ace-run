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

  constructor(gr: GameRenderer, settings: Settings, players: number) {
    this.gr = gr;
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
    // Built before the old one goes, so shared ground textures are not decoded twice.
    old?.dispose();
    for (let i = 0; i < this.resting.length; i++) this.setResting(i, null);
  }

  /** Start building a hole view in the background. Errors come back as null. */
  prebuild(world: HoleWorld): void {
    if (this.pending?.world === world) return;
    void this.pending?.view.then((v) => v?.dispose());
    const entry: { world: HoleWorld; view: Promise<HoleView | null>; ready: boolean } = { world, view: Promise.resolve(null), ready: false };
    entry.view = buildHoleView(this.gr, world)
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
    this.camera.update(dt);
    for (let i = 0; i < this.golferList.length; i++) {
      const g = this.golferList[i];
      if (g.object.visible) g.update(dt);
    }
    this.hole?.update(dt, this.gr.camera, wind);
    this.fx.update(dt, this.gr.camera);
    this.gr.render(dt);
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
  }
}
