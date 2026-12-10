// UI pieces shared by the issue panel and the global page.
import React from 'react';
import { Lozenge } from '@forge/react';

// Lozenge colour per lifecycle state.
const APPEARANCE = { DETECTED: 'new', ARMED: 'inprogress', FIRING: 'moved', FIRED: 'success', DISMISSED: 'default' };

export const StateLozenge = ({ state }) => <Lozenge appearance={APPEARANCE[state]}>{state}</Lozenge>;
