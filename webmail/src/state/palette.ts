import { createStore } from './store';

/** Whether the command palette is open. Any screen can open it. */
export const paletteStore = createStore(false);
export const openPalette = () => paletteStore.set(true);
export const closePalette = () => paletteStore.set(false);
