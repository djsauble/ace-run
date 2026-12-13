/**
 * The real shell around a small fake director, for testing the shell before the director exists.
 * `/?scene=shell-fake` shows the title; quick-start params work too (`&quick=1`, `&autoplay=casual`).
 * The fake walks loading, intro, aim, swing, flight, and outcome on presses (or timers for bots),
 * then a results screen, and renders a spinning box through the real GameRenderer.
 */
import * as THREE from 'three';
import type { DebugScene, GameMode, RoundConfig, Scorecard, Standing } from '../../core/types';
import type { Director, DirectorDeps, DirectorSnapshot, DirectorStage, RoundOptions } from '../../app/api';
import { startApp } from '../../app/shell';
import { courseById } from '../../courses';

function createFakeDirector(deps: DirectorDeps): Director {
  let active = false;
  let paused = false;
  let stage: DirectorStage = 'idle';
  let cfg: RoundConfig | null = null;
  let opts: RoundOptions = {};
  let hole = 0;
  let player = 0;
  let throwNo = 1;
  let timer = 0;
  let scores: number[][] = [];
  let box: THREE.Mesh | null = null;
  let gr: Awaited<ReturnType<DirectorDeps['renderer']>> | null = null;
  const roundOver: (() => void)[] = [];
  let fps = 0;

  function card(): Scorecard {
    const course = courseById(cfg!.courseId);
    return {
      courseName: course.name,
      mode: cfg!.mode as GameMode,
      holeNumbers: cfg!.holes,
      pars: cfg!.holes.map((n) => course.holes.find((h) => h.number === n)?.par ?? 3),
      lengths: cfg!.holes.map(() => 100),
      rows: cfg!.players.map((p, i) => ({
        name: p.name, golferId: p.golferId, color: p.color,
        scores: cfg!.holes.map((_, h) => scores[i][h] ?? 0),
        total: scores[i].reduce((a, b) => a + b, 0), toPar: 0, thru: scores[i].length,
      })),
      currentHole: Math.min(hole, cfg!.holes.length - 1),
    };
  }
  function standings(): Standing[] {
    return cfg!.players.map((p, i) => ({
      playerIndex: i, name: p.name, color: p.color, toPar: 0,
      total: scores[i].reduce((a, b) => a + b, 0), thru: scores[i].length, rank: i + 1, detail: '',
    }));
  }
  const bot = (): boolean => !!opts.autoplay?.[player];
  const scale = (): number => opts.timeScale ?? 1;

  function next(): void {
    if (throwNo < 2) {
      throwNo++;
      stage = 'aim';
      return;
    }
    scores[player].push(throwNo);
    throwNo = 1;
    if (player < cfg!.players.length - 1) {
      player++;
      stage = 'aim';
      return;
    }
    player = 0;
    hole++;
    deps.ui.setScorecard(card(), standings());
    if (hole >= cfg!.holes.length) {
      stage = 'results';
      deps.ui.hud.setVisible(false);
      deps.ui.show('results');
      for (const cb of roundOver) cb();
      return;
    }
    stage = 'holeSummary';
    deps.ui.show('holeSummary');
  }

  deps.ui.on('dismissed', (id) => {
    if (active && id === 'holeSummary' && stage === 'holeSummary') {
      stage = 'intro';
      timer = 0;
    }
  });

  return {
    async startRound(config, o = {}) {
      cfg = config;
      opts = o;
      active = true;
      paused = false;
      stage = 'loading';
      hole = 0;
      player = 0;
      throwNo = 1;
      scores = config.players.map(() => []);
      for (let i = 1; i <= 4; i++) {
        deps.ui.setLoading(i / 5, `Fake loading, step ${i}.`);
        await new Promise((r) => setTimeout(r, 60));
      }
      gr = await deps.renderer();
      box = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial({ color: '#32CD32' }));
      box.position.set(0, 1, -4);
      gr.scene.add(box);
      gr.camera.position.set(0, 1.5, 0);
      gr.camera.lookAt(0, 1, -4);
      deps.ui.setLoading(1, 'Ready.');
      deps.ui.show('none');
      deps.ui.hud.setVisible(false);
      stage = 'intro';
      timer = 0;
    },
    update(dt) {
      if (!active) return;
      fps = dt > 0 ? 1 / dt : 0;
      if (box) box.rotation.y += dt;
      gr?.render(dt);
      if (paused) return;
      const dev = deps.input.device(cfg!.players[player]?.device ?? 'kbm');
      timer += dt * scale();
      switch (stage) {
        case 'intro':
          if (timer > 0.5) stage = 'aim', timer = 0;
          break;
        case 'aim':
          if (bot() ? timer > 0.5 : dev.pressed('swing')) stage = 'swing', timer = 0;
          break;
        case 'swing':
          if (bot() ? timer > 0.5 : dev.pressed('swing')) stage = 'flight', timer = 0;
          break;
        case 'flight':
          if (timer > 1) stage = 'outcome', timer = 0;
          break;
        case 'outcome':
          if (bot() ? timer > 0.5 : dev.pressed('skip')) next(), (timer = 0);
          break;
        case 'holeSummary':
          if (bot() && timer > 1) deps.ui.show('none'), (stage = 'intro'), (timer = 0);
          break;
      }
    },
    get active() {
      return active;
    },
    get paused() {
      return paused;
    },
    pause() {
      paused = true;
    },
    resume() {
      paused = false;
    },
    endRound() {
      active = false;
      paused = false;
      stage = 'idle';
      if (box) {
        box.removeFromParent();
        box.geometry.dispose();
        (box.material as THREE.Material).dispose();
        box = null;
      }
    },
    applySettings() {
      gr?.setQuality(deps.settings.graphics, deps.settings.resolutionScale);
    },
    snapshot(): DirectorSnapshot {
      return {
        active, paused, stage, holeNumber: cfg?.holes[Math.min(hole, (cfg?.holes.length ?? 1) - 1)] ?? 0,
        holeIndex: hole, playerIndex: player, throwNumber: throwNo, scores: scores.map((s) => [...s]),
        toPar: scores.map(() => 0), lastOutcome: null, swing: null, setup: null, fps, error: null,
      };
    },
    on(_event, cb) {
      roundOver.push(cb);
    },
  };
}

const scene: DebugScene = ({ root }) => {
  // The shell sets __READY__ itself, at the title or once quick-start play begins.
  startApp(root, { createDirector: createFakeDirector });
};

export default scene;
