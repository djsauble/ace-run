/**
 * URLs for files in public/. The built site may live under a subpath (GitHub Pages serves it at
 * /<repo>/), so a root path like "/golfers/x.png" would miss. Vite sets import.meta.env.BASE_URL to
 * that subpath at build time. Under plain Node (tsx tools) there is no import.meta.env, and the
 * base stays "/", so tools and tests see the same root paths as before.
 */

/** Vite's base URL, or "/" when no Vite env is present. Always ends in "/". */
export function baseUrl(): string {
  const base = import.meta.env?.BASE_URL;
  if (typeof base !== 'string' || base === '') return '/';
  return base.endsWith('/') ? base : `${base}/`;
}

/** URL of `path` inside public/, with or without a leading slash: "golfers/a.png" or "/golfers/a.png". */
export function publicUrl(path: string, base: string = baseUrl()): string {
  const b = base === '' ? '/' : base.endsWith('/') ? base : `${base}/`;
  return b + path.replace(/^\/+/, '');
}
