/**
 * LIVING WIDGETS: the key UI elements of a screen re-created as live components from the element reads (type,
 * the verified values and labels, the traced chart shape, the style sampled from the screenshot) and placed exactly over the
 * original element on the screen plane, so the real screen reads as coming alive. The widget's own background (the sampled
 * colour and radius) hides the original pixels under it — no plates, no bands. Only verified values and the real chart shape
 * are drawn; rows, bars and buttons animate the screen's own pixels.
 * One component file per widget type; WIDGETS maps a type to its component (extend by adding a file and a line here).
 */
import React from 'react';
import type {WidgetType} from '../types.js';
import {NumberWidget} from './number.js';
import {RingWidget} from './ring.js';
import {LineWidget} from './line.js';
import {BarsWidget} from './bars.js';
import {RowsWidget} from './rows.js';
import {StatusWidget} from './status.js';
import {ButtonWidget} from './button.js';
import type {WidgetProps} from './shared.js';

export type {WidgetProps} from './shared.js';
export const WIDGETS: Record<WidgetType, React.FC<WidgetProps>> = {
  NUMBER: NumberWidget, KPI: NumberWidget, RING: RingWidget, LINE: LineWidget, AREA: LineWidget, BARS: BarsWidget,
  TABLE: RowsWidget, LIST: RowsWidget, STATUS: StatusWidget, BUTTON: ButtonWidget,
};
/** The living widget of one element (element px: w × h), drawn inside the element's own box. */
export const LivingWidget: React.FC<WidgetProps> = props => {const C = WIDGETS[props.spec.type]; return C ? <C {...props}/> : null;};
