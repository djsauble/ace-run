/** Hooks the screenshot and e2e tools read. */
declare global {
  interface Window {
    /** Set once the page has drawn what a screenshot should show. */
    __READY__?: boolean;
    /** Set to a message when boot or a debug scene fails. */
    __ERROR__?: string;
    /** Autoplay and e2e hooks, set by the app. */
    __game?: unknown;
  }
}

export {};
