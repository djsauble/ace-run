import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..', '..', '..');
const html = readFileSync(join(ROOT, 'index.html'), 'utf8');

/** Every <link> in index.html whose rel includes `rel`, as its attributes. */
function links(rel: string): Record<string, string>[] {
  const out: Record<string, string>[] = [];
  for (const tag of html.match(/<link\b[^>]*>/g) ?? []) {
    const attrs: Record<string, string> = {};
    for (const m of tag.matchAll(/([a-z-]+)="([^"]*)"/g)) attrs[m[1]] = m[2];
    if ((attrs.rel ?? '').split(/\s+/).includes(rel)) out.push(attrs);
  }
  return out;
}

/** A PNG's width and height, from its IHDR chunk. */
function pngSize(path: string): [number, number] {
  const b = readFileSync(path);
  expect(b.subarray(1, 4).toString('latin1'), `${path} is not a PNG`).toBe('PNG');
  return [b.readUInt32BE(16), b.readUInt32BE(20)];
}

// The site shares its github.io origin with another game, so a missing or empty icon shows that game's.
describe('favicon', () => {
  it('index.html declares an icon of its own, and no empty one', () => {
    const icons = links('icon');
    expect(icons.length).toBeGreaterThan(0);
    for (const icon of icons) {
      expect(icon.href, 'an icon without an href').toBeTruthy();
      expect(icon.href).not.toMatch(/^data:,?$/);
    }
    expect(icons.map((i) => i.type)).toContain('image/svg+xml');
    expect(html).toMatch(/<meta name="theme-color" content="#[0-9a-fA-F]{6}"/);
  });

  it('points every icon at a file in public/, under the base path', () => {
    const all = [...links('icon'), ...links('apple-touch-icon')];
    expect(links('apple-touch-icon')).toHaveLength(1);
    for (const { href, sizes, type } of all) {
      // A root-absolute href would miss the /<repo>/ base on GitHub Pages.
      expect(href.startsWith('%BASE_URL%'), `${href} does not start with %BASE_URL%`).toBe(true);
      const file = join(ROOT, 'public', href.slice('%BASE_URL%'.length));
      expect(existsSync(file), `${href} has no file in public/`).toBe(true);
      if (type === 'image/svg+xml') {
        expect(readFileSync(file, 'utf8')).toMatch(/^<svg[^>]*viewBox="0 0 32 32"/);
      } else {
        const [w, h] = pngSize(file);
        expect(w).toBe(h);
        if (sizes) expect(`${w}x${h}`).toBe(sizes);
      }
    }
    expect(pngSize(join(ROOT, 'public', 'apple-touch-icon.png'))).toEqual([180, 180]);
  });
});
