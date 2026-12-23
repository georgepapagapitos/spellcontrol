import { createContext } from 'react';

/** The pathname being navigated to while its page isn't showing yet, else null. */
export const NavPendingContext = createContext<string | null>(null);
