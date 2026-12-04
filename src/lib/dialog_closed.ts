import { PropertyValues } from 'lit';
import { fireEvent } from './fire_event';

/**
 * fork: tell Home Assistant's dialog manager that a dialog was closed (params went from set to unset), so it can
 * clean up its entry in the browser history. Without this, the phone's back button no longer works as expected.
 */
export const notifyDialogClosed = (el: HTMLElement, changedProps: PropertyValues, params: unknown) => {
  if (changedProps.has('_params') && changedProps.get('_params') && !params)
    fireEvent(el, 'dialog-closed', { dialog: el.localName });
};
