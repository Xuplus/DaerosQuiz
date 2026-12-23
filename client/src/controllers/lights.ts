import type { CSSProperties } from 'react';
import { WHITE, type Light } from '../../../shared/controllers';

/** Class and colour of a button lit like the controllers' (`.pad-light`): on the big screen's pads and on a phone standing in for one. */
export const lightProps = (l: Light) => ({
  className: `pad-light fx-${l.rgb ? l.effect : 'off'}${l.rgb === WHITE ? ' lit-white' : ''}`,
  style: (l.rgb ? { '--light': `#${l.rgb}` } : {}) as CSSProperties,
});
