import { createContext, useContext } from 'react';
import { accessOf } from '../access.js';

/** What the signed-in person may do (access.js); App provides it. */
export const AccessContext = createContext(accessOf());
export const useAccess = () => useContext(AccessContext);
