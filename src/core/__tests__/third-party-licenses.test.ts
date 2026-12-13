import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..', '..', '..');
const NOTICES_PATH = 'public/assets/credits/third-party-licenses.txt';
const text = (path: string) => readFileSync(path, 'utf8').replace(/\r\n/g, '\n');

/** The package's own license file, whatever its spelling (LICENSE, LICENSE.md, licence.txt). */
function licenseOf(name: string): string {
  const dir = join(ROOT, 'node_modules', name);
  const file = readdirSync(dir).find((f) => /^licen[cs]e(\.(md|txt))?$/i.test(f));
  if (!file) throw new Error(`${name} has no LICENSE file in node_modules`);
  return text(join(dir, file)).trim();
}

describe('third-party licenses', () => {
  const notices = text(join(ROOT, NOTICES_PATH));
  const deps = Object.keys((JSON.parse(text(join(ROOT, 'package.json'))) as { dependencies?: Record<string, string> }).dependencies ?? {});

  // Runtime dependencies are bundled into the shipped scripts, and minifying strips their headers,
  // so this file under public/ is the only copy of their notices that reaches the live site.
  it('carry every runtime dependency’s license word for word', () => {
    expect(deps.length).toBeGreaterThan(0);
    for (const name of deps) {
      expect(notices, `${NOTICES_PATH} has no section for ${name}`).toContain(`\n${name} (`);
      expect(notices, `${name}'s LICENSE differs from ${NOTICES_PATH}; copy it in again`).toContain(licenseOf(name));
    }
  });
});
