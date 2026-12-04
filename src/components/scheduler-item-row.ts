import { CSSResultGroup, LitElement, css, html } from 'lit';
import { customElement, property } from 'lit/decorators';
import { CardConfig, Schedule, TRepeatType } from '../types';
import { localize } from '../localize/localize';
import { computeActionIcon } from '../data/format/compute_action_icon';
import { HomeAssistant } from '../lib/types';
import { computeScheduleDisplay } from '../data/format/compute_schedule_display';
import { unsafeHTML } from 'lit/directives/unsafe-html';
import { computeEntityIcon } from '../data/format/compute_entity_icon';
import { computeDomain } from '../lib/entity';

import './scheduler-relative-time';
import { DEFAULT_PRIMARY_INFO_DISPLAY, DEFAULT_SECONDARY_INFO_DISPLAY } from '../const';

@customElement('scheduler-item-row')
export class SchedulerItemRow extends LitElement {
  @property() hass!: HomeAssistant;
  @property() schedule_id!: string;
  @property() schedule!: Schedule;
  @property() config!: CardConfig;

  render() {
    try {
      const stateObj = this.hass.states[this.schedule.entity_id!];
      if (!stateObj) return html``;
      const disabled = ['off', 'completed'].includes(stateObj.state);
      const nextAction = this.schedule.entries[0].slots[this.schedule.next_entries[0] || 0].actions[0];

      let icon = computeActionIcon(nextAction, this.config.customize);
      if (this.config.display_options?.icon == 'entity') {
        let entityId = [nextAction.target?.entity_id || []].flat().shift();
        if (['script', 'notify'].includes(computeDomain(nextAction.service))) entityId = nextAction.service;
        if (entityId) icon = computeEntityIcon(entityId, this.config.customize, this.hass);
      }
      const hasRemovedEntity = ![nextAction.target?.entity_id || []]
        .flat()
        .every((entity_id) => Object.keys(this.hass.states).includes(entity_id));
      if (hasRemovedEntity) icon = 'mdi:help';

      return html`
        <ha-icon icon="${icon}" @click=${this._handleIconClick} class="${disabled ? 'disabled' : ''}"></ha-icon>

        <div
          class="info ${disabled ? 'disabled' : ''} ${hasRemovedEntity ? 'defective' : ''}"
          @click=${this._handleItemClick}
        >
          ${this.renderDisplayItem(this.config.display_options?.primary_info || DEFAULT_PRIMARY_INFO_DISPLAY)}
          <div class="secondary">
            ${this.renderDisplayItem(
              this.config.display_options?.secondary_info || DEFAULT_SECONDARY_INFO_DISPLAY,
              this.renderAfterCompletion()
            )}
          </div>
        </div>
        <div class="state">
          ${
            this.config.show_toggle_switches !== false
              ? html`<ha-switch
                  ?checked=${['on', 'triggered'].includes(stateObj.state || '')}
                  ?disabled=${stateObj.state == 'completed'}
                  @change=${this._toggleEnableDisable}
                ></ha-switch>`
              : ''
          }
        </div>
      `;
    } catch (e) {
      return html`
        <hui-warning .hass=${this.hass} @click=${this._handleItemClick}>
          <span style="white-space: normal"> Failed to display schedule ${this.schedule.entity_id}. Reason: ${e} </span>
        </hui-warning>
      `;
    }
  }

  /**
   * fork: small icons at the end of the last secondary line, with a tooltip:
   * - calendar: the schedule is limited to a date range
   * - stop / trash: the schedule stops / deletes itself after completion
   */
  private renderAfterCompletion() {
    const icons: { icon: string; text: string }[] = [];
    if (this.schedule.start_date || this.schedule.end_date) {
      const fmt = (date?: string) => {
        if (!date) return '…';
        const [y, m, d] = date.split('-').map(Number);
        return new Date(y, m - 1, d).toLocaleDateString(this.hass.locale?.language || undefined, {
          day: 'numeric',
          month: 'short',
          year: 'numeric',
        });
      };
      icons.push({
        icon: 'mdi:calendar-range',
        text: `${localize('ui.panel.editor.period', this.hass)}: ${fmt(this.schedule.start_date)} – ${fmt(this.schedule.end_date)}`,
      });
    }
    if (this.schedule.repeat_type == TRepeatType.Pause || this.schedule.repeat_type == TRepeatType.Single)
      icons.push({
        icon: this.schedule.repeat_type == TRepeatType.Pause ? 'mdi:stop' : 'mdi:trash-can-outline',
        text: localize(`ui.panel.editor.after_completion.${this.schedule.repeat_type}`, this.hass),
      });
    if (!icons.length) return null;
    return icons.map(
      (e) => html`<span class="after-completion" title="${e.text}"><ha-icon icon="${e.icon}"></ha-icon></span>`
    );
  }

  private renderDisplayItem(displayItem: string | string[], suffix: unknown = null) {
    const replacePreservedTags = (input: string) => {
      const parts = input.split('<relative-time></relative-time>');
      if (parts.length > 1) {
        const ts = this.schedule.timestamps![this.schedule.next_entries[0] || 0];
        return html`
          ${parts[0] ? unsafeHTML(parts[0]) : ''}
          <scheduler-relative-time .hass=${this.hass} .datetime=${new Date(ts)}> </scheduler-relative-time>
          ${parts[1] ? unsafeHTML(parts[1]) : ''}
        `;
      }
      const res = input.match(/^(<tag>[^<]*<\/tag>)+$/);
      if (res !== null) {
        const tags = input.split(/<tag>([^<]*)<\/tag>/).filter((e) => e);
        return html` <div class="tags">${tags?.map((e) => html`<span class="tag">${e}</span>`)}</div>`;
      }
      return unsafeHTML(input);
    };

    const lines = computeScheduleDisplay(this.schedule, displayItem, this.hass, this.config.customize).filter(
      (e) => e.length
    );
    if (!lines.length && suffix) return html`${suffix}<br />`;
    return lines.map((e, i) => html`${replacePreservedTags(e)}${i == lines.length - 1 && suffix ? suffix : ''}<br />`);
  }

  private _handleItemClick(_ev: Event) {
    const myEvent = new CustomEvent('editClick', { detail: { schedule_id: this.schedule_id } });
    this.dispatchEvent(myEvent);
  }

  private _handleIconClick(_ev: Event) {
    const myEvent = new CustomEvent('editClick', { detail: { schedule_id: this.schedule_id } });
    this.dispatchEvent(myEvent);
  }

  private _toggleEnableDisable(ev: Event) {
    const checked = (ev.target as HTMLInputElement).checked;
    this.hass.callService('switch', checked ? 'turn_on' : 'turn_off', { entity_id: this.schedule.entity_id });
  }

  static get styles(): CSSResultGroup {
    return css`
      :host {
        display: flex;
        align-items: center;
        flex-direction: row;
      }
      span.after-completion {
        display: inline-flex;
        vertical-align: text-bottom;
        margin-inline-start: 4px;
        cursor: help;
      }
      span.after-completion ha-icon {
        --mdc-icon-size: 16px;
      }
      .info {
        margin-left: 16px;
        margin-right: 8px;
        margin-inline-start: 16px;
        margin-inline-end: 8px;
        flex: 1 1 30%;
        transition: color 0.2s ease-in-out;
        cursor: pointer;
        line-height: var(--ha-line-height-normal);
      }
      .info,
      .info > * {
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .flex ::slotted(*) {
        margin-left: 8px;
        margin-inline-start: 8px;
        margin-inline-end: initial;
        min-width: 0;
      }
      .flex ::slotted([slot='secondary']) {
        margin-left: 0;
        margin-inline-start: 0;
        margin-inline-end: initial;
      }
      .secondary,
      ha-relative-time {
        color: var(--secondary-text-color);
        transition: color 0.2s ease-in-out;
      }
      .state {
        text-align: var(--float-end);
      }
      .value {
        direction: ltr;
      }
      ha-icon {
        display: flex;
        flex: 0 0 40px;
        color: var(--state-icon-color);
        transition: color 0.2s ease-in-out;
        cursor: pointer;
        align-items: center;
        justify-content: center;
      }
      ha-icon.disabled {
        color: var(--disabled-text-color);
      }
      div.disabled {
        --primary-text-color: var(--disabled-text-color);
        --secondary-text-color: var(--disabled-text-color);
        --state-icon-color: var(--disabled-text-color);
        color: var(--disabled-text-color);
      }
      div.tags {
        display: flex;
        gap: 5px;
        flex-wrap: wrap;
      }
      span.tag {
        height: 28px;
        border-radius: 14px;
        background: rgba(var(--rgb-primary-color), 0.4);
        color: var(--primary-text-color);
        line-height: 1.25rem;
        font-size: 0.875rem;
        padding: 0px 12px;
        display: flex;
        align-items: center;
        box-sizing: border-box;
      }
      .defective {
        text-decoration: line-through;
      }
    `;
  }
}
