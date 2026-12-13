/** The app: boot, the frame loop, and the director behind it (DESIGN §17). */
import { startApp as startShell } from './shell';

/** The pinned entry point. Debug scenes that need a stand-in director import shell.ts directly. */
export function startApp(root: HTMLElement): void {
  startShell(root);
}
