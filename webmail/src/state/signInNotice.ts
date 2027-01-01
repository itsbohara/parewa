import { createStore } from './store';

/** Why the sign-in screen is showing, when there is something to say. */
export const signInNotice = createStore<string | null>(null);
