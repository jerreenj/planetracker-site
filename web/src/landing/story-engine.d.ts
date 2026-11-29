export type StoryNav = { scene: string; visible: boolean };
export type StoryHooks = {
  /** Called when the current scene or the dock's visibility changes. */
  onNav?: (nav: StoryNav) => void;
  /** Where the globe engine lives, relative to the page. Default "globe/". */
  globeBase?: string;
};
/** Starts the scroll story on the rendered landing markup. Returns destroy(). */
export function startStory(hooks?: StoryHooks): () => void;
