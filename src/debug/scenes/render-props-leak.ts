/**
 * Which GPU textures outlive their hole view: runs render-terrain-hole with mem=<n> (build and
 * dispose n views) and lists every texture still on the GPU, newest first.
 *
 *   /?scene=render-props-leak&course=cedar-hollow&hole=11&mem=5
 *
 * Results land in window.__PROPS_LEAK__.
 */
import { EventDispatcher, Object3D, type Texture, type WebGLRenderer } from 'three';
import type { DebugScene } from '../../core/types';
import terrainHole from './render-terrain-hole';

declare global {
  interface Window {
    __PROPS_LEAK__?: unknown;
  }
}

const scene: DebugScene = async (ctx) => {
  // three registers a 'dispose' listener on a texture when it first uploads it, and removes it on dispose.
  const live = new Map<Texture, number>();
  const where = new Map<Texture, string>();
  let serial = 0;
  let drawing = '';
  let wrapped = false;
  const o3 = Object3D.prototype as unknown as { onBeforeRender: (r: WebGLRenderer) => void };
  const obr = o3.onBeforeRender;
  o3.onBeforeRender = function (r: WebGLRenderer) {
    if (wrapped) return;
    wrapped = true;
    const rbd = r.renderBufferDirect;
    r.renderBufferDirect = function (camera, sc, geometry, material, object, group) {
      drawing = `${sc ? 'view' : 'shadow'} ${object.name} [${material.type} ${material.name}]`;
      rbd.call(r, camera, sc, geometry, material, object, group);
      drawing = '';
    };
  };
  const proto = EventDispatcher.prototype as unknown as {
    addEventListener(type: string, fn: unknown): void;
    removeEventListener(type: string, fn: unknown): void;
  };
  const add = proto.addEventListener;
  const remove = proto.removeEventListener;
  proto.addEventListener = function (this: Texture, type: string, fn: unknown) {
    if (type === 'dispose' && this.isTexture && (fn as { name?: string }).name === 'onTextureDispose') {
      live.set(this, serial++);
      where.set(this, drawing || 'outside a draw');
    }
    add.call(this, type, fn);
  };
  proto.removeEventListener = function (this: Texture, type: string, fn: unknown) {
    if (type === 'dispose' && this.isTexture && (fn as { name?: string }).name === 'onTextureDispose') live.delete(this);
    remove.call(this, type, fn);
  };
  let innerReady!: () => void;
  const done = new Promise<void>((r) => (innerReady = r));
  void terrainHole({ ...ctx, ready: () => innerReady() });
  await done;
  o3.onBeforeRender = obr;
  proto.addEventListener = add;
  proto.removeEventListener = remove;
  const rows = [...live.entries()].sort((a, b) => b[1] - a[1]).map(([t, n]) => {
    const img = t.image as { width?: number; height?: number; constructor?: { name: string } } | null;
    return `${n} ${t.constructor.name} '${t.name}' ${img?.constructor?.name ?? '-'} ${img?.width ?? '?'}x${img?.height ?? '?'} ${t.isRenderTargetTexture ? 'rt' : ''} <- ${where.get(t)}`;
  });
  window.__PROPS_LEAK__ = { live: rows.length, rows, memory: (window.__RENDER_TERRAIN__ as { memory?: unknown } | undefined)?.memory ?? null };
  ctx.ready();
};

export default scene;
