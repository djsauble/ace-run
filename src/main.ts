import './styles/base.css';

const scene = new URLSearchParams(location.search).get('scene');

// Both paths load lazily so a debug scene never pulls in app code, and the app never pulls in debug scenes.
if (scene) {
  import('./debug/index').then((m) => m.runDebugScene(scene)).catch(bootFailed);
} else {
  import('./app/index')
    .then((m) => m.startApp(document.getElementById('ui') as HTMLElement))
    .catch(bootFailed);
}

function bootFailed(err: unknown): void {
  const message = err instanceof Error ? err.message : String(err);
  window.__ERROR__ = message;
  console.error(err);
  const el = document.createElement('pre');
  el.textContent = `Ace Run could not start.\n${message}`;
  el.style.cssText = 'position:fixed;inset:16px auto auto 16px;margin:0;padding:16px;background:#343231;color:#FAF9F6;border-left:6px solid #32CD32;white-space:pre-wrap';
  document.body.appendChild(el);
}
