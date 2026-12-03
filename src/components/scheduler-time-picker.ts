import { mdiClockOutline, mdiWeatherSunsetDown, mdiWeatherSunsetUp } from '@mdi/js';
import { css, html, LitElement, nothing, TemplateResult } from 'lit';
import { customElement, property, state } from 'lit/decorators';
import { computeTimeOffset } from '../data/time/compute_time_offset';
import { parseTimeString } from '../data/time/parse_time_string';
import { Time, TimeMode } from '../types';
import { addTimeOffset } from '../data/time/add_time_offset';
import { HomeAssistant } from '../lib/types';
import { AmPmFormat, convertTo12Hour, convertTo24Hour, useAmPm } from '../lib/use_am_pm';
import { fireEvent } from '../lib/fire_event';
import { hassLocalize } from '../localize/hassLocalize';
import { roundTime } from '../data/time/round_time';

/*
 * fork: sun offsets
 * - no 4 hour limit any more; the component accepts any offset up to 23:59 and keeps the resulting time
 *   within the day (00:00 / 23:59), so the only limit is the time format.
 * - for sunrise/sunset modes hours/minutes hold the magnitude of the offset (always >= 0) and the
 *   direction is kept separately in `negative`. The up/down buttons always increase/decrease the number
 *   that is shown, and before/after can be toggled even when the offset is 0.
 */
const MAX_OFFSET_MINUTES = 23 * 60 + 59;

@customElement('scheduler-time-picker')
export class SchedulerTimePicker extends LitElement {
  @property({ attribute: false }) public hass!: HomeAssistant;

  set time(value: string) {
    this._setTime(parseTimeString(value));
  }

  @state() hours: number = 0;
  @state() minutes: number = 0;
  @state() mode: TimeMode = TimeMode.Fixed;
  /** fork: direction of a sun offset (true = before sunrise/sunset) */
  @state() negative = false;

  /** fork: store a (signed) time; sun offsets are split into magnitude + direction */
  private _setTime(time: { mode: TimeMode; hours: number; minutes: number }) {
    this.mode = time.mode;
    if (time.mode == TimeMode.Fixed) {
      this.hours = time.hours;
      this.minutes = time.minutes;
      return;
    }
    const total = Math.abs(time.hours) * 60 + Math.abs(time.minutes);
    // an offset of 0 has no direction, keep the one that was chosen
    if (total > 0) this.negative = time.hours < 0 || time.minutes < 0;
    this._setMagnitude(total);
  }

  private _setMagnitude(total: number) {
    total = Math.min(Math.max(total, 0), MAX_OFFSET_MINUTES);
    this.hours = Math.floor(total / 60);
    this.minutes = total % 60;
  }

  /** fork: the current value as a signed time (format used everywhere else in the card) */
  private _signedTime(): Time {
    if (this.mode == TimeMode.Fixed || !this.negative)
      return { mode: this.mode, hours: this.hours, minutes: this.minutes };
    return {
      mode: this.mode,
      hours: this.hours > 0 ? -this.hours : 0,
      minutes: this.minutes > 0 ? -this.minutes : 0,
    };
  }

  @property({ type: Boolean }) autoValidate = true;
  @property({ type: Boolean }) public required = true;

  @property({ type: Boolean }) disabled = false;

  @property({ type: String }) label = '';

  @property({ type: Boolean }) useAmPm = false;

  @property({ type: Boolean }) large = false;

  @property({ attribute: false }) stepSize = 10;

  protected render(): TemplateResult {
    const _validateHourInput = (value: any, _nativeValidity: any) => {
      // fork: sun offsets may carry a sign in the compact picker
      const valid = value.match(this.mode == TimeMode.Fixed ? /^[1|2]?[0-9]$/ : /^[+-]?[1|2]?[0-9]$/) !== null;

      return {
        valid: valid,
        customError: !valid,
      };
    };

    const _validateMinuteInput = (value: any, _nativeValidity: any) => {
      const valid = value.match(/^[0-5]?[0-9]$/) !== null;

      return {
        valid: valid,
        customError: !valid,
      };
    };

    return html`
      <div class="time-input-wrap">
        <div class="input">
          ${this.label ? html`<span class="label">${this.label}</span>` : nothing}
          ${this.large ? nothing : this._renderTimeMode()}
          <div class="hours">
            ${
              this.large
                ? html`
                    <ha-button
                      appearance="plain"
                      @click=${() => this._addTimeOffset({ hours: 1 })}
                    >
                      <ha-icon icon="mdi:chevron-up"></ha-icon>
                    </ha-button>
                  `
                : nothing
            }
            <ha-input
              id="hour"
              inputmode="numeric"
              .value=${this.formatHours()}
              label=""
              name="hours"
              @change=${this._hoursChanged}
              @focusin=${this._onFocus}
              .required=${this.required}
              .autoValidate=${this.autoValidate}
              maxlength="2"
              max=${this.mode == TimeMode.Fixed ? (this.useAmPm ? 12 : 23) : 23}
              min=${this.mode != TimeMode.Fixed && !this.large ? -23 : 0}
              .disabled=${this.disabled}
              .validityTransform=${_validateHourInput}
            >
            </ha-input>
            ${
              this.large
                ? html`
                    <ha-button
                      appearance="plain"
                      @click=${() => this._addTimeOffset({ hours: -1 })}
                    >
                      <ha-icon icon="mdi:chevron-down"></ha-icon>
                    </ha-button>
                  `
                : nothing
            }
          </div>
          <div class="time-separator">:</div>
          <div class="minutes">
            ${
              this.large
                ? html`
                    <ha-button
                      appearance="plain"
                      @click=${() => this._addTimeOffset({ minutes: this.stepSize })}
                    >
                      <ha-icon icon="mdi:chevron-up"></ha-icon>
                    </ha-button>
                  `
                : nothing
            }
            <ha-input
              id="min"
              inputmode="numeric"
              .value=${this.formatMinutes()}
              label=""
              @change=${this._minutesChanged}
              @focusin=${this._onFocus}
              name="minutes"
              .required=${this.required}
              .autoValidate=${this.autoValidate}
              maxlength="2"
              max="59"
              min="0"
              .disabled=${this.disabled}
              .validityTransform=${_validateMinuteInput}
            >
            </ha-input>
            ${
              this.large
                ? html`
                    <ha-button
                      appearance="plain"
                      @click=${() => this._addTimeOffset({ minutes: -this.stepSize })}
                    >
                      <ha-icon icon="mdi:chevron-down"></ha-icon>
                    </ha-button>
                  `
                : nothing
            }
          </div>
          ${this._renderSuffix()} ${this.large ? this._renderTimeMode() : nothing}
        </div>
      </div>
    `;
  }

  _renderTimeMode() {
    if (!this.hass.states['sun.sun']) return nothing;

    if (this.large) {
      const _toggleTimeMode = () => {
        this._setTime(this._convertTimeMode());
        this._valueChanged();
      };

      return html`
        <div class="mode">
          ${
            this.hass.states['sun.sun']
              ? html`
                  <ha-button
                    appearance="${this.mode == TimeMode.Fixed ? 'plain' : 'accent'}"
                    variant="${this.mode == TimeMode.Fixed ? 'neutral' : 'brand'}"
                    @click=${_toggleTimeMode}
                  >
                    <ha-icon icon="mdi:theme-light-dark"></ha-icon>
                  </ha-button>
                `
              : nothing
          }
        </div>
      `;
    } else {
      const modeOptions = [TimeMode.Fixed, TimeMode.Sunrise, TimeMode.Sunset];

      const modeOptionLabels = {
        [TimeMode.Fixed]: hassLocalize('ui.components.selectors.selector.types.time', this.hass),
        [TimeMode.Sunrise]: hassLocalize('ui.panel.config.automation.editor.triggers.type.sun.sunrise', this.hass),
        [TimeMode.Sunset]: hassLocalize('ui.panel.config.automation.editor.triggers.type.sun.sunset', this.hass),
      };

      const modeOptionIcons = {
        [TimeMode.Fixed]: 'mdi:clock-outline',
        [TimeMode.Sunrise]: 'mdi:weather-sunset-up',
        [TimeMode.Sunset]: 'mdi:weather-sunset-down',
      };

      const buttonIcons = {
        [TimeMode.Fixed]: mdiClockOutline,
        [TimeMode.Sunrise]: mdiWeatherSunsetUp,
        [TimeMode.Sunset]: mdiWeatherSunsetDown,
      };

      const _handleMenuAction = (ev: CustomEvent) => {
        const newMode: TimeMode = ev.detail.item.value;
        if (this.mode == newMode) return;
        this._setTime(this._convertTimeMode(newMode));
        this._valueChanged();
      };

      return html`
        <ha-dropdown
          @wa-select=${_handleMenuAction}
          @wa-after-hide=${(ev: Event) => {
            ((ev.target as HTMLElement).firstElementChild as HTMLElement).blur();
          }}
          ?disabled=${this.disabled}
        >
          <ha-icon-button slot="trigger" .path=${buttonIcons[this.mode]} ?disabled=${this.disabled}> </ha-icon-button>
          ${modeOptions.map(
            (e) => html`
              <ha-dropdown-item
                ?noninteractive=${this.mode == e}
                value="${e}"
              >
                <ha-icon icon="${modeOptionIcons[e]}"></ha-icon>
                ${modeOptionLabels[e]}
              </ha-dropdown-item>
            `
          )}
        </ha-dropdown>
      `;
    }
  }

  _renderSuffix() {
    if (this.large) {
      const _toggleAmPmClick = () => {
        const value = convertTo12Hour(this.hours).am_pm;
        const hours12 = convertTo12Hour(this.hours).hours;
        this.hours = convertTo24Hour(hours12, value == 'AM' ? AmPmFormat.PM : AmPmFormat.AM);

        this._valueChanged();
      };

      const _toggleBeforeAfterClick = () => {
        // fork: works for an offset of 0 too (upstream negated 0, so nothing changed)
        this.negative = !this.negative;
        this._valueChanged();
      };

      const _toggleSunriseSunsetClick = () => {
        this.mode = this.mode == TimeMode.Sunrise ? TimeMode.Sunset : TimeMode.Sunrise;
        this._valueChanged();
      };

      return html`
        <div class="suffix">
          ${
            this.useAmPm && this.mode == TimeMode.Fixed
              ? html`
                  <ha-button appearance="plain" @click=${_toggleAmPmClick}>
                    <span class="large"> ${convertTo12Hour(this.hours).am_pm == AmPmFormat.AM ? 'AM' : 'PM'} </span>
                  </ha-button>
                `
              : nothing
          }
          ${
            this.mode != TimeMode.Fixed
              ? html`
                  <ha-button appearance="plain" size="large" @click=${_toggleBeforeAfterClick}>
                    <span class="large">
                      ${
                        this.negative
                          ? this.hass
                              .localize('ui.panel.config.automation.editor.conditions.type.sun.before')
                              .trim()
                              .toLowerCase()
                          : this.hass
                              .localize('ui.panel.config.automation.editor.conditions.type.sun.after')
                              .trim()
                              .toLowerCase()
                      }
                    </span>
                  </ha-button>
                  <ha-button appearance="plain" @click=${_toggleSunriseSunsetClick}>
                    <ha-icon
                      icon="${this.mode == TimeMode.Sunrise ? 'mdi:weather-sunny' : 'mdi:weather-night'}"
                    ></ha-icon>
                  </ha-button>
                `
              : nothing
          }
        </div>
      `;
    } else {
      if (!this.useAmPm || this.mode != TimeMode.Fixed) return nothing;
      return html`
        <ha-select
          .required=${this.required}
          .value=${convertTo12Hour(this.hours).am_pm == AmPmFormat.AM ? 'AM' : 'PM'}
          .disabled=${this.disabled}
          name="amPm"
          naturalMenuWidth
          fixedMenuPosition
          @selected=${this._amPmChanged}
          @closed=${(ev: Event) => {
            ev.stopPropagation();
          }}
        >
          <ha-dropdown-item value="AM">AM</ha-dropdown-item>
          <ha-dropdown-item value="PM">PM</ha-dropdown-item>
        </ha-select>
      `;
    }
  }

  private _convertTimeMode(newMode?: TimeMode) {
    const tsSunrise = this.hass.states['sun.sun'].attributes['next_rising'];
    const tsSunset = this.hass.states['sun.sun'].attributes['next_setting'];

    if ((newMode && newMode != TimeMode.Fixed) || this.mode == TimeMode.Fixed) {
      // fork: when switching between sunrise and sunset, start from the fixed time the current value represents
      const fixed = this.mode == TimeMode.Fixed ? this._signedTime() : this._convertTimeMode();
      const sunriseOffset = computeTimeOffset({ hours: fixed.hours, minutes: fixed.minutes }, tsSunrise);
      const sunsetOffset = computeTimeOffset({ hours: fixed.hours, minutes: fixed.minutes }, tsSunset);

      // fork: offsets can come back with mixed signs (-4h +25m means 4:25 before), so compare magnitudes.
      // Upstream added them up (-4h +25m = -3:35), which picked the wrong event and slipped past the 4h limit.
      const offsetMinsSunrise = Math.abs(sunriseOffset.hours) * 60 + Math.abs(sunriseOffset.minutes);
      const offsetMinsSunset = Math.abs(sunsetOffset.hours) * 60 + Math.abs(sunsetOffset.minutes);

      const mode = newMode
        ? newMode
        : Math.abs(offsetMinsSunrise) <= Math.abs(offsetMinsSunset)
          ? TimeMode.Sunrise
          : TimeMode.Sunset;
      const offsetTime = mode == TimeMode.Sunrise ? sunriseOffset : sunsetOffset;

      return {
        mode: mode,
        hours: offsetTime.hours,
        minutes: offsetTime.minutes,
      };
    } else {
      let fixedTime = this.mode == TimeMode.Sunrise ? parseTimeString(tsSunrise) : parseTimeString(tsSunset);
      const signed = this._signedTime();
      fixedTime = addTimeOffset(fixedTime, { hours: signed.hours, minutes: signed.minutes });

      return {
        mode: TimeMode.Fixed,
        hours: fixedTime.hours,
        minutes: fixedTime.minutes,
      };
    }
  }

  private _hoursChanged(ev: InputEvent) {
    if (this.mode != TimeMode.Fixed) {
      // fork: sun offset, the typed number is the magnitude; a sign (compact picker) sets the direction
      const raw = String((ev.target as HTMLInputElement).value).trim();
      if (raw.startsWith('-')) this.negative = true;
      else if (raw.startsWith('+')) this.negative = false;
      const hours = Math.min(Math.abs(Number(raw)) || 0, 23);
      this._setMagnitude(hours * 60 + this.minutes);
      this._valueChanged();
      return;
    }
    let value = Number((ev.target as HTMLInputElement).value);
    if (this.useAmPm) {
      const amPm = convertTo12Hour(this.hours).am_pm;
      value = convertTo24Hour(value, amPm);
    }
    this.hours = value;
    this._valueChanged();
  }

  private _minutesChanged(ev: InputEvent) {
    const value = Number((ev.target as HTMLInputElement).value);
    this.minutes = this.mode == TimeMode.Fixed ? value : Math.min(Math.abs(value) || 0, 59);
    this._valueChanged();
  }

  private _amPmChanged(ev: CustomEvent) {
    const value = ev.detail.value;
    const oldValue = convertTo12Hour(this.hours).am_pm;
    if (oldValue == value) return;
    const hours12 = convertTo12Hour(this.hours).hours;
    this.hours = convertTo24Hour(hours12, value == 'AM' ? AmPmFormat.AM : AmPmFormat.PM);
    this._valueChanged();
  }

  private _addTimeOffset(offset: { hours?: number; minutes?: number }) {
    if (this.mode != TimeMode.Fixed) {
      // fork: up/down change the number shown, independent of before/after
      let total = this.hours * 60 + this.minutes + (offset.hours || 0) * 60 + (offset.minutes || 0);
      if (offset.minutes) total = Math.round(total / this.stepSize) * this.stepSize;
      this._setMagnitude(total);
      this._valueChanged();
      return;
    }
    let time: Time = { mode: this.mode, hours: this.hours, minutes: this.minutes };

    time = addTimeOffset(time, offset);
    if (offset.minutes) time = roundTime(time, this.stepSize);

    this.hours = time.hours;
    this.minutes = time.minutes;
    this._valueChanged();
  }

  private _valueChanged() {
    const value: Time = this._signedTime();
    fireEvent(this, 'value-changed', {
      value,
    });
  }

  private _onFocus(ev: FocusEvent) {
    (ev.currentTarget as HTMLInputElement).select();
  }

  private formatHours() {
    const isNegative = this.mode != TimeMode.Fixed && this.negative;
    const hours = this.useAmPm && this.mode == TimeMode.Fixed ? convertTo12Hour(this.hours).hours : this.hours;
    if (isNegative && !this.large) return '-' + Math.abs(hours).toFixed();
    else if (this.mode != TimeMode.Fixed && !this.large) return '+' + Math.abs(hours).toFixed();
    else if (this.large) return Math.abs(hours);
    else return hours.toFixed();
  }

  private formatMinutes() {
    return Math.abs(this.minutes).toString().padStart(2, '0');
  }

  static styles = css`
    :host {
      display: flex;
      flex-direction: row;
      flex-wrap: wrap;
      column-gap: 4px;
      align-items: center;
    }
    .time-input-wrap {
      display: flex;
      border-radius: var(--mdc-shape-small, 4px) var(--mdc-shape-small, 4px) 0 0;
      overflow: hidden;
      position: relative;
      direction: ltr;
    }
    :host([large]) .time-input-wrap {
      width: 100%;
    }
    div.input {
      display: flex;
    }
    :host([large]) div.input {
      width: 100%;
    }
    div.hours,
    div.minutes {
      display: flex;
      flex-direction: column;
      width: min-content;
    }
    div.hours ha-icon,
    div.minutes ha-icon {
      --mdc-icon-size: 42px;
    }
    .time-separator {
      background-color: var(--ha-color-form-background);
      color: var(--ha-color-text-secondary);
      border-bottom: 1px solid var(--ha-color-border-neutral-loud);
      box-sizing: border-box;
      height: 56px;
      width: 9px;
      display: flex;
      align-items: center;
      align-self: center;
      justify-content: center;
      font-size: 16px;
      font-weight: 600;
    }
    :host([disabled]) .time-separator {
      background-color: var(--ha-color-form-background-disabled);
      opacity: 0.5;
    }
    :host([large]) .time-separator {
      background: none;
      border: none;
      font-size: 36px;
    }
    ha-input {
      width: 40px;
      --mdc-shape-small: 0;
      --text-field-appearance: none;
      --text-field-padding-top: 0;
      --text-field-padding-bottom: 0;
      --text-field-padding-start: 4px;
      --text-field-padding-end: 4px;
      --text-field-suffix-padding-left: 2px;
      --text-field-suffix-padding-right: 0;
      --ha-input-text-align: center;
      --ha-input-padding-top: 0px;
      --ha-input-padding-bottom: 0px;
    }
    ha-input::part(wa-input) {
      text-align: center;
    }
    ha-input::part(wa-hint) {
      height: 0;
      min-height: 0;
    }
    ha-input::part(wa-base) {
      padding: var(--ha-space-1);
    }
    ha-input#hour::part(wa-base) {
      border-top-right-radius: 0px;
    }
    ha-input#min::part(wa-base) {
      border-top-left-radius: 0px;
    }
    :host([large]) ha-input#hour::part(wa-base),
    :host([large]) ha-input#min::part(wa-base) {
      border-top-right-radius: var(--ha-border-radius-sm);
      border-top-left-radius: var(--ha-border-radius-sm);
    }
    :host([large]) ha-input {
      width: 75px;
      --wa-form-control-value-font-size: 42px;
    }
    div.suffix {
      display: flex;
      flex-direction: row;
      flex-grow: 1;
      align-items: center;
      flex-wrap: wrap;
      align-content: center;
    }
    div.mode {
      display: flex;
      align-items: center;
    }
    :host([large]) div.suffix ha-icon,
    :host([large]) div.mode ha-icon {
      --mdc-icon-size: 32px;
    }
    ha-select {
      --mdc-shape-small: 0;
      width: 90px;
    }
    .label {
      display: flex;
      justify-content: center;
      align-self: center;
      white-space: nowrap;
    }
    ha-dropdown-menu {
      display: flex;
      align-items: flex-end;
      margin-right: 4px;
      padding-bottom: 4px;
    }
    ha-dropdown-menu ha-icon-button {
      color: var(--secondary-text-color);
    }
    ha-dropdown-item[disabled] ha-icon {
      color: var(--disabled-text-color);
    }
    ha-dropdown-item[noninteractive] {
      background-color: rgba(var(--rgb-primary-color), 0.12);
      color: var(--sidebar-selected-text-color);
    }
    ha-dropdown-item[noninteractive] ha-icon {
      color: var(--sidebar-selected-text-color);
    }
    ha-button {
      --ha-button-border-radius: 8px;
      --button-color-fill-loud-hover: var(--ha-color-primary-50);
    }
    ha-button span.large {
      font-size: 16px;
      text-transform: uppercase;
    }
    @media all and (max-width: 450px), all and (max-height: 500px) {
      ha-button {
        --wa-form-control-padding-inline: 10px;
      }
    }
  `;
}
