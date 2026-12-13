/**
 * Feeds the HUD the same model 60 times (as the same object and as an equal copy) and counts DOM
 * mutations. An unchanged model must cost nothing.
 *   npm run shot -- --url "/?scene=ui-hud&phase=swing&players=4" --script src/ui/flows/hud-diff.mjs --out shots/ui-hud-diff.png
 */
export default async function hudDiff(page) {
  const n = await page.evaluate(() => window.__hud.mutationsOnRepeat());
  console.log(`hud-diff: ${n} DOM mutations over 60 repeat updates`);
  if (n !== 0) throw new Error(`hud-diff: expected 0 mutations, got ${n}`);
}
