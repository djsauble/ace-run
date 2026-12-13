/// <reference types="vitest/config" />
import { existsSync, readdirSync, rmdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { defineConfig, type Plugin } from 'vite';

/** Answers with the project root, so tools/shot.mjs only reuses a dev server on :5199 that serves this checkout. */
function rootProbe(): Plugin {
  return {
    name: 'ace-run-root-probe',
    configureServer(server) {
      server.middlewares.use('/__ace-run-root', (_req, res) => {
        res.setHeader('content-type', 'text/plain; charset=utf-8');
        res.end(server.config.root);
      });
    },
  };
}

/** What tools/golfer-face.swift writes into public/golfers/<id>/ for a golfer added from a photo. */
const PHOTO_FILES = ['face.jpg', 'face.json', 'portrait.jpg', 'face-bake.json', 'face-bake.png'];

/**
 * A build with VITE_FRIEND_PHOTOS=0 never asks for a friend's photo (src/data/friends.ts), but Vite
 * still copies all of public/ into the output. This takes the photo files back out, so they are
 * not online at all. A photo golfer is any golfers/<id>/ holding the tool's face.json. The config
 * reads no app code, so editing the data does not restart the dev server.
 */
function friendPhotos(): Plugin {
  let off = false;
  let outDir = '';
  return {
    name: 'ace-run-friend-photos',
    apply: 'build',
    configResolved(config) {
      off = config.env.VITE_FRIEND_PHOTOS === '0';
      outDir = resolve(config.root, config.build.outDir);
    },
    writeBundle(options) {
      if (!off) return;
      const golfers = join(options.dir ?? outDir, 'golfers');
      if (!existsSync(golfers)) return;
      const removed: string[] = [];
      for (const id of readdirSync(golfers)) {
        const dir = join(golfers, id);
        if (!existsSync(join(dir, 'face.json'))) continue;
        for (const f of PHOTO_FILES) {
          if (!existsSync(join(dir, f))) continue;
          rmSync(join(dir, f));
          removed.push(`golfers/${id}/${f}`);
        }
        if (readdirSync(dir).length === 0) rmdirSync(dir);
      }
      this.info(`VITE_FRIEND_PHOTOS=0: left ${removed.length} friend photo files out of the build`);
    },
  };
}

export default defineConfig({
  plugins: [rootProbe(), friendPhotos()],
  test: {
    environment: 'node',
    include: ['src/**/__tests__/*.test.ts'],
  },
});
