import {
  mdiChevronLeft,
  mdiChevronRight,
  mdiDotsVertical,
  mdiPencil,
  mdiShapeRectanglePlus,
  mdiTrashCanOutline,
  mdiArrowCollapseUp,
} from '@mdi/js';
import { CSSResultGroup, LitElement, PropertyValues, css, html } from 'lit';
import { customElement, property, state } from 'lit/decorators';
import { TRepeatType, Action, CardConfig, EditorMode, Schedule, ScheduleEntry, TWeekday, Time, Timeslot } from '../types';
import { actionConfig } from '../data/actions/action_config';
import { formatWeekdayDisplay } from '../data/days';
import { defaultSelectorValue } from '../data/selectors/default_selector_value';
import { isSupportedSelector } from '../data/selectors/is_supported_selector';
import { selectorConfig } from '../data/selectors/selector_config';
import { NumberSelector, Selector } from '../lib/selector';
import { DialogSelectActionParams } from './dialog-select-action';
import { DialogSelectWeekdayParams } from './dialog-select-weekdays';

import { computeDomain } from '../lib/entity';
import { computeTimestamp } from '../data/time/compute_timestamp';
import { HomeAssistant } from '../lib/types';
import { localize } from '../localize/localize';
import { insertTimeslot } from '../data/schedule/insert_timeslot';
import { removeTimeslot } from '../data/schedule/remove_timeslot';
import { formatFieldDisplay } from '../data/format/format_field_display';
import { formatActionDisplay } from '../data/format/format_action_display';
import { computeActionIcon } from '../data/format/compute_action_icon';
import { fireEvent } from '../lib/fire_event';
import { useAmPm } from '../lib/use_am_pm';
import { capitalizeFirstLetter } from '../lib/capitalize_first_letter';
import { hassLocalize } from '../localize/hassLocalize';
import { isDefined } from '../lib/is_defined';
import { moveTimeslot } from '../data/schedule/move_timeslot';
import { computeEntityDisplay } from '../data/format/compute_entity_display';
import { DEFAULT_TIME_STEP } from '../const';
import { HassEntity } from 'home-assistant-js-websocket';
import { buildEventSlots, eventIndices } from '../data/schedule/convert_events';
import { eventTime } from '../data/time/event_time';
import { moveBoundary, relStart, relStop, removeSlot, setOrigin, splitSlot } from '../data/schedule/scheme_cycle';
import { computeTimeDisplay } from '../data/format/compute_time_display';
import { addTimeOffset } from '../data/time/add_time_offset';
import { parseTimeString } from '../data/time/parse_time_string';
import { timeToString } from '../data/time/time_to_string';

import '../components/scheduler-timeslot-editor';
import '../components/scheduler-time-picker';
import '../components/scheduler-entity-picker';
import '../dialogs/dialog-select-weekdays';
import '../dialogs/dialog-select-action';
import '../components/scheduler-collapsible-section';
import '../components/scheduler-settings-row';
import '../components/scheduler-combo-selector';

@customElement('scheduler-main-panel')
export class SchedulerMainPanel extends LitElement {
  @property({ attribute: false }) public hass!: HomeAssistant;
  @property({ attribute: false }) public config!: CardConfig;
  @property({ attribute: false }) public viewMode!: EditorMode;
  @property({ attribute: false }) public selectedSlot: number | null = null;
  @property({ type: Boolean }) large = false;

  @state() schedule!: Schedule;
  @state() selectedEntry: number | null = 0;
  /** fork: row swiped away, waiting for cancel / delete */
  @state() private _swipeConfirm: string | null = null;

  shouldUpdate(changedProps: PropertyValues): boolean {
    if (changedProps.get('schedule')) {
      this.dispatchEvent(new CustomEvent('change', { detail: { schedule: this.schedule } }));
    }
    return true;
  }

  render() {
    return html`
      ${this.schedule.entries.map(
      (entry, num) => html`
          <div class="editor-header">
            <div class="weekdays">
              <span>
                ${localize('ui.panel.editor.repeated_days', this.hass)}:
                ${formatWeekdayDisplay(entry.weekdays, 'short', this.hass)}
                ${
                  // fork: show when the schedule stops / deletes itself after completion
                  this.schedule.repeat_type == TRepeatType.Pause || this.schedule.repeat_type == TRepeatType.Single
                    ? html`<span class="after-completion">
                        <ha-icon
                          icon="${this.schedule.repeat_type == TRepeatType.Pause ? 'mdi:stop' : 'mdi:trash-can-outline'}"
                        ></ha-icon>
                        ${localize(`ui.panel.editor.after_completion.${this.schedule.repeat_type}`, this.hass)}
                      </span>`
                    : ''
                }
              </span>
              <ha-icon-button
                .path=${mdiPencil}
                @click=${(ev: Event) => this._showWeekdayDialog(ev, num)}
              ></ha-icon-button>
            </div>
          </div>

          ${this.viewMode == EditorMode.Scheme
          ? html`
                  <div class="editor-header">
                    <div class="weekdays">${this.hass.localize('ui.dialogs.helper_settings.input_datetime.time')}:</div>
                    ${this.renderActionButtons()}
                  </div>
                  <scheduler-timeslot-editor
                    .hass=${this.hass}
                    .config=${this.config}
                    .schedule=${entry}
                    .selectedSlot=${this.selectedSlot}
                    @update=${(ev: CustomEvent) => this._handleUpdate(ev, num)}
                    .large=${this.large}
                  >
                  </scheduler-timeslot-editor>
                  ${this.renderSchemeList(num)}
                `
          : this.viewMode == EditorMode.Events
            ? html`
                  <div class="editor-header">
                    <div class="weekdays">${this.hass.localize('ui.dialogs.helper_settings.input_datetime.time')}:</div>
                    ${this.renderEventActionButtons(num)}
                  </div>
                  ${this.renderEvents(num)}
                `
            : html`
                  ${this.hass.localize('ui.dialogs.helper_settings.input_datetime.time')}:
                  <scheduler-time-picker
                    .hass=${this.hass}
                    .time=${this.schedule.entries[this.selectedEntry!].slots[this.selectedSlot!].start}
                    @value-changed=${this._startTimeChanged}
                    ?useAmPm=${useAmPm(this.hass.locale)}
                    .stepSize=${this.config.time_step || DEFAULT_TIME_STEP}
                    large
                  >
                  </scheduler-time-picker>
                `
        }
        `
    )}
      ${this.renderSlotBox()}
    `;
  }

  setViewMode(mode: EditorMode) {
    this.dispatchEvent(new CustomEvent('setViewMode', { detail: mode }));
  }

  /** fork: scheme mode list (one row per timeslot, empty ones as "no action"); marks / sets the start of day */
  renderSchemeList(entryIdx: number) {
    const slots = this.schedule.entries[entryIdx].slots;
    const nextDay = localize('ui.panel.editor.next_day', this.hass);
    return html`
      <div class="event-list scheme-list">
        ${slots.map((slot, i) => {
          const endsNextDay = slot.stop_day_offset && !String(slot.stop).startsWith('00:00');
          const setDayStart = localize('ui.panel.editor.set_day_start', this.hass);
          return this._renderListRow({
            key: `s${entryIdx}-${i}`,
            n: i + 1,
            time: `${computeTimeDisplay(slot.start, slot.stop, this.hass)}${endsNextDay ? ` (${nextDay})` : ''}`,
            slot,
            noActionLabel: localize('ui.panel.editor.no_action_slot', this.hass),
            noActionIcon: 'mdi:minus',
            selected: i === this.selectedSlot,
            select: () => {
              this.selectedEntry = entryIdx;
              this._updateSelectedSlot(i);
            },
            canDelete: slots.length > 2,
            remove: () => {
              this.selectedEntry = entryIdx;
              this._updateEntry({ slots: removeSlot(this.schedule.entries[entryIdx].slots, i, this.hass) });
              const count = this.schedule.entries[entryIdx].slots.length;
              this._updateSelectedSlot(Math.min(Math.max(i - 1, 0), count - 1));
            },
            headButton: html`
              <ha-icon-button
                class="day-start ${i == 0 ? 'first' : ''}"
                .path=${mdiArrowCollapseUp}
                .label=${setDayStart}
                title=${setDayStart}
                @click=${(ev: Event) => {
                  ev.stopPropagation();
                  if (i == 0) return;
                  this.selectedEntry = entryIdx;
                  this._updateEntry({ slots: setOrigin(slots, i, this.hass) });
                  this._updateSelectedSlot(0);
                }}
              ></ha-icon-button>
            `,
          });
        })}
      </div>
    `;
  }

  /** fork: standard mode list, one row per event */
  renderEvents(entryIdx: number) {
    const slots = this.schedule.entries[entryIdx].slots;
    const idxs = eventIndices(slots);
    return html`
      <div class="event-list">
        ${idxs.map((slotIdx, k) => {
          const slot = slots[slotIdx];
          return this._renderListRow({
            key: `e${entryIdx}-${slotIdx}`,
            n: k + 1,
            time: `${computeTimeDisplay(slot.start, undefined, this.hass)}${
              slot.day_offset ? ` (${localize('ui.panel.editor.next_day', this.hass)})` : ''
            }`,
            slot,
            noActionLabel: localize('ui.panel.editor.no_action', this.hass),
            noActionIcon: 'mdi:help-circle-outline',
            selected: slotIdx === this.selectedSlot,
            select: () => {
              this.selectedEntry = entryIdx;
              this._updateSelectedSlot(slotIdx);
            },
            canDelete: idxs.length > 1,
            remove: () => {
              this.selectedEntry = entryIdx;
              this._removeEvent(slotIdx);
            },
          });
        })}
      </div>
    `;
  }

  /**
   * fork: one row of the event / time slot list: number, time (with an optional button top right), and the action
   * as text with its icon in front; only the first entity is named, the rest as "+n more".
   * Small screens: no delete button, swipe the row sideways; the space behind it then offers cancel / delete.
   */
  private _renderListRow(o: {
    key: string;
    n: number;
    time: string;
    slot: Timeslot;
    noActionLabel: string;
    noActionIcon: string;
    selected: boolean;
    select: () => void;
    canDelete: boolean;
    remove: () => void;
    headButton?: unknown;
  }) {
    const action = o.slot.actions.length ? o.slot.actions[0] : undefined;
    const confirm = this._swipeConfirm === o.key;
    let label = o.noActionLabel;
    if (action) {
      const entityIds = [action.target?.entity_id || []].flat();
      let entities = '';
      if (entityIds.length) {
        entities = computeEntityDisplay(entityIds[0], this.hass, this.config.customize);
        if (entityIds.length > 1)
          entities += ` ${localize('ui.panel.editor.more_entities', this.hass, '{n}', String(entityIds.length - 1))}`;
        entities += ': ';
      }
      label = capitalizeFirstLetter(entities + formatActionDisplay(action, this.hass, this.config.customize, false, true));
    }
    return html`
      <div class="swipe-wrap ${confirm ? 'swiping confirm' : ''}">
        <div class="swipe-bg">
          ${
            confirm
              ? html`
                  <button class="swipe-cancel" @click=${() => this._swipeCancel()}>
                    ${hassLocalize('ui.common.cancel', this.hass)}
                  </button>
                  <button
                    class="swipe-delete"
                    @click=${() => {
                      this._swipeCancel(false);
                      o.remove();
                    }}
                  >
                    <ha-svg-icon .path=${mdiTrashCanOutline}></ha-svg-icon>${hassLocalize('ui.common.delete', this.hass)}
                  </button>
                `
              : html`<ha-svg-icon .path=${mdiTrashCanOutline}></ha-svg-icon><ha-svg-icon .path=${mdiTrashCanOutline}></ha-svg-icon>`
          }
        </div>
        <div
          class="event-row ${o.selected ? 'selected' : ''}"
          @click=${(ev: Event) => {
            if ((ev.currentTarget as any)._swiped) return;
            o.select();
          }}
          @touchstart=${(ev: TouchEvent) => this._swipeStart(ev)}
          @touchmove=${(ev: TouchEvent) => this._swipeMove(ev)}
          @touchend=${(ev: TouchEvent) => this._swipeEnd(ev, o.key, o.canDelete)}
          @touchcancel=${(ev: TouchEvent) => this._swipeReset(ev.currentTarget as HTMLElement)}
        >
          <span class="badge">${o.n}</span>
          <div class="event-body">
            <div class="event-head">
              <span class="event-time"
                >${o.time}<ha-icon
                  class="action-icon"
                  icon="${action ? computeActionIcon(action, this.config.customize) : o.noActionIcon}"
                ></ha-icon
              ></span>
              ${o.headButton || ''}
            </div>
            <div class="event-action ${action ? '' : 'missing'}">
              ${label}
            </div>
          </div>
          <ha-icon-button
            class="row-delete"
            .path=${mdiTrashCanOutline}
            .label=${hassLocalize('ui.common.delete', this.hass)}
            ?disabled=${!o.canDelete}
            @click=${(ev: Event) => {
              ev.stopPropagation();
              o.remove();
            }}
          ></ha-icon-button>
        </div>
      </div>
    `;
  }

  private _swipeRow?: HTMLElement;

  private _swipeStart(ev: TouchEvent) {
    const row = ev.currentTarget as any;
    if (this._swipeConfirm) this._swipeCancel();
    const t = ev.touches[0];
    row._swipe = { x: t.clientX, y: t.clientY, dx: 0, active: false, dead: false };
    row._swiped = false;
  }

  private _swipeMove(ev: TouchEvent) {
    const row = ev.currentTarget as any;
    const s = row._swipe;
    if (!s || s.dead) return;
    const t = ev.touches[0];
    const dx = t.clientX - s.x;
    const dy = t.clientY - s.y;
    if (!s.active) {
      if (Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx)) {
        s.dead = true; // vertical scroll
        return;
      }
      if (Math.abs(dx) < 12) return;
      s.active = true;
      row.parentElement.classList.add('swiping');
      row.style.transition = 'none';
    }
    s.dx = dx;
    row.style.transform = `translateX(${dx}px)`;
    if (ev.cancelable) ev.preventDefault();
  }

  /** far enough: slide the row out and show cancel / delete in its place, otherwise snap back */
  private _swipeEnd(ev: TouchEvent, key: string, canDelete: boolean) {
    const row = ev.currentTarget as HTMLElement & { _swipe?: any; _swiped?: boolean };
    const s = row._swipe;
    if (!s || !s.active) return;
    row._swiped = true;
    setTimeout(() => (row._swiped = false), 400);
    const width = row.offsetWidth || 300;
    if (!canDelete || Math.abs(s.dx) < width * 0.35) {
      this._swipeReset(row);
      return;
    }
    row._swipe = undefined;
    row.style.transition = 'transform 0.15s ease-out';
    row.style.transform = `translateX(${s.dx > 0 ? width : -width}px)`;
    this._swipeRow = row;
    this._swipeConfirm = key;
  }

  /** close the cancel / delete buttons; animated slides the row back in */
  private _swipeCancel(animated = true) {
    const row = this._swipeRow;
    this._swipeRow = undefined;
    this._swipeConfirm = null;
    if (!row) return;
    if (animated) this._swipeReset(row);
    else {
      row.style.transition = 'none';
      row.style.transform = '';
      row.parentElement?.classList.remove('swiping');
    }
  }

  private _swipeReset(row: HTMLElement) {
    row.style.transition = 'transform 0.15s ease-out';
    row.style.transform = '';
    (row as any)._swipe = undefined;
    setTimeout(() => {
      if (row !== this._swipeRow) row.parentElement?.classList.remove('swiping');
    }, 150);
  }

  /** fork: previous / next / add / delete for the standard mode, like the scheme mode buttons */
  renderEventActionButtons(entryIdx: number) {
    const slots = this.schedule.entries[entryIdx].slots;
    const idxs = eventIndices(slots);
    const pos = this.selectedSlot === null ? -1 : idxs.indexOf(this.selectedSlot);
    const select = (ev: Event, idx: number | undefined) => {
      if (idx === undefined) return;
      this.selectedEntry = entryIdx;
      this._updateSelectedSlot(idx);
      (ev.target as HTMLElement).blur();
    };
    return html`
      <div class="actions">
        <ha-icon-button .path=${mdiChevronLeft} @click=${(ev: Event) => select(ev, idxs[pos - 1])} ?disabled=${pos < 1}>
        </ha-icon-button>
        <ha-icon-button
          .path=${mdiChevronRight}
          @click=${(ev: Event) => select(ev, idxs[pos + 1])}
          ?disabled=${pos < 0 || pos >= idxs.length - 1}
        >
        </ha-icon-button>
        <ha-icon-button
          .path=${mdiShapeRectanglePlus}
          @click=${(ev: Event) => {
            this.selectedEntry = entryIdx;
            this._addEvent();
            (ev.target as HTMLElement).blur();
          }}
        >
        </ha-icon-button>
        <ha-icon-button
          .path=${mdiTrashCanOutline}
          @click=${(ev: Event) => {
            if (pos < 0) return;
            this.selectedEntry = entryIdx;
            this._removeEvent(this.selectedSlot!);
            (ev.target as HTMLElement).blur();
          }}
          ?disabled=${pos < 0 || idxs.length <= 1}
        >
        </ha-icon-button>
      </div>
    `;
  }

  /** fork: replace the events of the selected entry and select the event at position `selectPos` (sorted order) */
  _setEvents(events: Timeslot[], selected: Timeslot | null) {
    const sorted = [...events].sort((a, b) => eventTime(a, this.hass) - eventTime(b, this.hass));
    const pos = selected ? sorted.indexOf(selected) : -1;
    const slots = buildEventSlots(sorted, this.hass);
    this._updateEntry({ slots: slots });
    const idxs = eventIndices(slots);
    this._updateSelectedSlot(idxs.length ? idxs[Math.min(Math.max(pos, 0), idxs.length - 1)] : null);
  }

  _currentEvents(): Timeslot[] {
    const slots = this.schedule.entries[this.selectedEntry!].slots;
    return eventIndices(slots).map((i) => slots[i]);
  }

  _addEvent() {
    const slots = this.schedule.entries[this.selectedEntry!].slots;
    const events = this._currentEvents();
    const ref =
      this.selectedSlot !== null && slots[this.selectedSlot] && slots[this.selectedSlot].stop === undefined
        ? slots[this.selectedSlot]
        : events[events.length - 1];
    // new event one hour after the selected one; past midnight it goes to the next day
    // (or 12:00 if that does not fit either)
    let start = '12:00:00';
    let dayOffset = 0;
    if (ref) {
      const ts = computeTimestamp(ref.start, this.hass) + 3600;
      const next = timeToString(addTimeOffset(parseTimeString(ref.start), { hours: 1 }));
      if (ts < 24 * 3600) {
        start = next;
        dayOffset = ref.day_offset || 0;
      } else if (!ref.day_offset) {
        start = next;
        dayOffset = 1;
      }
    }
    const newEvent: Timeslot = {
      start: start,
      stop: undefined,
      ...(dayOffset ? { day_offset: dayOffset } : {}),
      actions: [],
      conditions: slots[0].conditions,
    };
    this._setEvents([...events, newEvent], newEvent);
  }

  _removeEvent(slotIdx: number) {
    const slots = this.schedule.entries[this.selectedEntry!].slots;
    const events = this._currentEvents();
    if (events.length <= 1) return;
    const removed = slots[slotIdx];
    const remaining = events.filter((e) => e !== removed);
    const selected =
      this.selectedSlot !== null && this.selectedSlot !== slotIdx && remaining.includes(slots[this.selectedSlot])
        ? slots[this.selectedSlot]
        : remaining[0];
    this._setEvents(remaining, selected);
  }

  /** fork: move the selected event to the next day / back to the start day */
  _toggleDayOffset() {
    const slots = this.schedule.entries[this.selectedEntry!].slots;
    const current = slots[this.selectedSlot!];
    const { day_offset: offset, ...rest } = current;
    const updated: Timeslot = offset ? rest : { ...rest, day_offset: 1 };
    this._setEvents(this._currentEvents().map((e) => (e === current ? updated : e)), updated);
  }

  _eventTimeChanged(ev: CustomEvent) {
    const value = ev.detail.value as Time;
    const slots = this.schedule.entries[this.selectedEntry!].slots;
    const current = slots[this.selectedSlot!];
    const updated: Timeslot = { ...current, start: timeToString(value) };
    this._setEvents(this._currentEvents().map((e) => (e === current ? updated : e)), updated);
  }

  renderActionButtons() {
    if (this.selectedSlot === null || this.selectedEntry === null) return html``;

    // fork: duration of the selected timeslot (also over midnight)
    const entrySlots = this.schedule.entries[this.selectedEntry].slots;
    const selected = entrySlots[this.selectedSlot];
    const delta =
      selected.stop !== undefined
        ? relStop(entrySlots, selected, this.hass) - relStart(entrySlots, selected, this.hass)
        : 0;

    return html`
      <div class="actions">
        <ha-icon-button
          .path=${mdiChevronLeft}
          @click=${(ev: Event) => {
        this._updateSelectedSlot(this.selectedSlot! - 1);
        (ev.target as HTMLElement).blur();
      }}
          ?disabled=${this.selectedSlot === null || this.selectedSlot < 1}
        >
        </ha-icon-button>
        <ha-icon-button
          .path=${mdiChevronRight}
          @click=${(ev: Event) => {
        this._updateSelectedSlot(this.selectedSlot! + 1);
        (ev.target as HTMLElement).blur();
      }}
          ?disabled=${this.selectedSlot === null || this.selectedSlot > this.schedule.entries[this.selectedEntry].slots.length - 2}
        >
        </ha-icon-button>
        <ha-icon-button .path=${mdiShapeRectanglePlus} @click=${this._addTimeslot} ?disabled=${delta < 1800}>
        </ha-icon-button>
        <ha-icon-button
          .path=${mdiTrashCanOutline}
          @click=${this._removeTimeslot}
          ?disabled=${this.schedule.entries[this.selectedEntry].slots.length <= 2}
        >
        </ha-icon-button>
      </div>
    `;
  }

  /** fork: the settings of the selected event / time slot in a box, labelled "Ereignis 2" / "Zeitfenster 2" */
  renderSlotBox() {
    const content = this.renderSlot();
    if (this.selectedEntry === null || this.selectedSlot === null) return content;
    const slots = this.schedule.entries[this.selectedEntry].slots;
    const slot = slots[this.selectedSlot];
    if (!slot) return content;
    let n: number;
    let key: string;
    if (this.viewMode == EditorMode.Events) {
      if (slot.stop !== undefined) return content;
      n = eventIndices(slots).indexOf(this.selectedSlot) + 1;
      key = 'ui.panel.editor.event_n';
    } else {
      n = this.selectedSlot + 1;
      key = 'ui.panel.editor.timeslot_n';
    }
    return html`
      <fieldset class="slot-box">
        <legend>${localize(key, this.hass, '{n}', String(n))}</legend>
        ${content}
      </fieldset>
    `;
  }

  renderSlot() {
    if (this.selectedEntry === null || this.selectedSlot === null) {
      return html` <div class="slot-placeholder">${localize('ui.panel.editor.select_timeslot', this.hass)}</div> `;
    }
    const slot = this.schedule.entries[this.selectedEntry].slots[this.selectedSlot];
    if (this.viewMode == EditorMode.Events) {
      // fork: event list mode, edit the selected event
      if (!slot || slot.stop !== undefined)
        return html` <div class="slot-placeholder">${localize('ui.panel.editor.select_event', this.hass)}</div> `;
      return html`
        <div class="two-column">
          <div class="column">
            <scheduler-time-picker
              .hass=${this.hass}
              label="${this.hass.localize('ui.dialogs.helper_settings.input_datetime.time')}:"
              .time=${slot.start}
              @value-changed=${this._eventTimeChanged}
              ?useAmPm=${useAmPm(this.hass.locale)}
              .stepSize=${this.config.time_step || DEFAULT_TIME_STEP}
            >
            </scheduler-time-picker>
            <ha-button
              class="next-day"
              appearance="${slot.day_offset ? 'accent' : 'plain'}"
              variant="${slot.day_offset ? 'brand' : 'neutral'}"
              @click=${this._toggleDayOffset}
            >
              <ha-icon slot="start" icon="mdi:calendar-arrow-right"></ha-icon>
              ${localize('ui.panel.editor.next_day', this.hass)}
            </ha-button>
          </div>
        </div>
        ${localize('ui.panel.editor.action', this.hass)}: ${this._renderActionConfig()}
      `;
    }
    const isLastSlot = this.selectedSlot === this.schedule.entries[this.selectedEntry!].slots.length - 1;
    let endTime = slot.stop;
    if (!endTime && this.selectedSlot < this.schedule.entries[this.selectedEntry].slots.length - 1)
      endTime = this.schedule.entries[this.selectedEntry].slots[this.selectedSlot + 1].start;
    if (!endTime) endTime = slot.start;

    return html`
      ${this.viewMode == EditorMode.Scheme
        ? html` <div class="two-column">
              <div class="column">
                <scheduler-time-picker
                  .hass=${this.hass}
                  label="${localize('ui.panel.editor.start_time', this.hass)}${slot.day_offset ? ` (${localize('ui.panel.editor.next_day', this.hass)})` : ''}:"
                  .time=${slot.start}
                  @value-changed=${this._startTimeChanged}
                  ?useAmPm=${useAmPm(this.hass.locale)}
                  .stepSize=${this.config.time_step || DEFAULT_TIME_STEP}
                >
                </scheduler-time-picker>
              </div>
              <div class="column">
                <scheduler-time-picker
                  .hass=${this.hass}
                  label="${localize('ui.panel.editor.stop_time', this.hass)}${slot.stop_day_offset && !String(slot.stop).startsWith('00:00') ? ` (${localize('ui.panel.editor.next_day', this.hass)})` : ''}:"
                  .time=${endTime}
                  @value-changed=${this._stopTimeChanged}
                  ?useAmPm=${useAmPm(this.hass.locale)}
                  .stepSize=${this.config.time_step || DEFAULT_TIME_STEP}
                >
                </scheduler-time-picker>
              </div>
            </div>`
        : ''
      }
      ${localize('ui.panel.editor.action', this.hass)}: ${this._renderActionConfig()}
    `;
  }

  _renderActionConfig() {
    const slot: Timeslot = { ...this.schedule.entries[this.selectedEntry!].slots[this.selectedSlot!] };
    const action = slot.actions.length ? slot.actions[0] : undefined;
    if (!action)
      return html`
        <div>
          <ha-button appearance="plain" @click=${this._showActionDialog}>
            <ha-icon slot="start" icon="mdi:plus"></ha-icon>
            ${localize('ui.panel.editor.add_action', this.hass)}
          </ha-button>
        </div>
      `;

    const config = actionConfig(action, this.config.customize, this.hass);
    const domain = config.target?.domain || computeDomain(action.service);

    // fork: in event list mode every event has its own entity
    const hasFixedEntity =
      isDefined(config?.target?.entity_id) ||
      (this.viewMode != EditorMode.Events && this.schedule.entries[this.selectedEntry!].slots.some(
        (e) =>
          e.actions.length && isDefined(actionConfig(e.actions[0], this.config.customize, this.hass)?.target?.entity_id)
      ));

    if (config === undefined) return html``;

    //if (!config || !config.fields) return html``;
    const fields = Object.keys(config.fields || {}).filter((e) =>
      isSupportedSelector(action, e, this.hass!, this.config.customize)
    );

    let heading = '';

    let entityIds = [action.target?.entity_id || []].flat();
    if (!entityIds.length && ['notify', 'script'].includes(domain)) entityIds = [action.service];

    if (entityIds.length) {
      heading += entityIds.map((e) => computeEntityDisplay(e, this.hass, this.config.customize)).join(', ');
      heading += ': ';
    }
    heading += formatActionDisplay(action, this.hass, this.config.customize, false, true);

    return html`
      <scheduler-collapsible-section ?expanded=${true} ?disabled=${true}>
        <div slot="header" class="header">
          <ha-icon slot="icon" icon="${computeActionIcon(action, this.config.customize)}"></ha-icon>
          <span>${capitalizeFirstLetter(heading)}</span>
        </div>

        <ha-dropdown
          slot="contextMenu"
          @wa-select=${this._actionItemOptionsClick}
          @wa-after-hide=${(ev: Event) => {
        ((ev.target as HTMLElement).firstElementChild as HTMLElement).blur();
      }}
          placement="bottom-end"
        >
          <ha-icon-button slot="trigger" .path=${mdiDotsVertical}> </ha-icon-button>
          <ha-dropdown-item value="change_type">
            <ha-icon icon="mdi:pencil"></ha-icon>
            ${hassLocalize('ui.panel.lovelace.editor.card.conditional.change_type', this.hass)}
          </ha-dropdown-item>
          <ha-dropdown-item variant="danger" value="delete">
            <ha-icon icon="mdi:delete"></ha-icon>
            ${hassLocalize('ui.common.delete', this.hass)}
          </ha-dropdown-item>
        </ha-dropdown>

        <div slot="content">
          ${config.target
        ? html`
                  <scheduler-settings-row>
                    <span slot="heading">${hassLocalize('ui.components.entity.entity-picker.entity', this.hass)}</span>
                    <scheduler-entity-picker
                      .hass=${this.hass}
                      .config=${this.config}
                      .domain=${domain}
                      .filterFunc=${(stateObj: HassEntity) => (config.supported_features ? ((stateObj.attributes.supported_features || 0) & config.supported_features) > 0 : true)}
                      @value-changed=${this._selectEntity}
                      .value=${[action.target?.entity_id || []].flat()}
                      ?multiple=${true}
                      ?disabled=${hasFixedEntity}
                    >
                    </scheduler-entity-picker>
                  </scheduler-settings-row>
                `
        : ''
      }
          ${fields.map((field) => {
        const selector = selectorConfig(
          action.service,
          action.target?.entity_id,
          field,
          this.hass!,
          this.config.customize
        );
        if (selector === null) return '';
        const optional: boolean | undefined =
          config.fields![field].optional || ((selector as NumberSelector).number || {}).optional;
        const checked = optional ? Object.keys(action.service_data).includes(field) : true;
        return html`
              <scheduler-settings-row ?showPrefix=${optional}>
                ${optional
            ? html`
                        <ha-checkbox
                          slot="prefix"
                          ?checked=${checked}
                          @change=${(ev: Event) => this._toggleOptionalField(ev, field, selector)}
                        >
                        </ha-checkbox>
                      `
            : ''
          }
                <span slot="heading"> ${formatFieldDisplay(action, field, this.hass, this.config.customize)} </span>
                <scheduler-combo-selector
                  .hass=${this.hass}
                  .config=${selector}
                  ?disabled=${!checked}
                  .value=${Object.keys(action.service_data).includes(field) ? action.service_data[field] : undefined}
                  @value-changed=${(ev: CustomEvent) => this._selectField(field, ev)}
                >
                </scheduler-combo-selector>
              </scheduler-settings-row>
            `;
      })}
        </div>
      </scheduler-collapsible-section>
    `;
  }

  _selectField(field: string, ev: CustomEvent) {
    const value = ev.detail.value;

    const slot: Timeslot = { ...this.schedule.entries[this.selectedEntry!].slots[this.selectedSlot!] };
    const action: Action =
      value !== undefined
        ? {
          ...slot.actions[0],
          service_data: {
            ...slot.actions[0].service_data,
            [field]: value,
          },
        }
        : {
          ...slot.actions[0],
          service_data: Object.fromEntries(
            Object.entries(slot.actions[0].service_data).filter(([key]) => key != field)
          ),
        };
    this._updateSlot({ actions: [action] });
  }

  _toggleOptionalField(ev: Event, field: string, selector: Selector) {
    const checked = (ev.target as HTMLInputElement).checked;
    const value = checked ? defaultSelectorValue(selector) : undefined;
    if (checked) {
      this._selectField(
        field,
        new CustomEvent('value-changed', { detail: { value: isDefined(value) ? value : null } })
      );
    } else {
      this._selectField(field, new CustomEvent('value-changed', { detail: { value: undefined } }));
    }
  }

  _selectEntity(ev: CustomEvent) {
    const entity = ev.detail.value as string | string[] | undefined;
    if (!entity) return;

    if (this.viewMode == EditorMode.Events) {
      // fork: only change the entity of the selected event
      const slot = this.schedule.entries[this.selectedEntry!].slots[this.selectedSlot!];
      if (!slot.actions.length) return;
      this._updateSlot({ actions: [{ ...slot.actions[0], target: { entity_id: entity } }] });
      return;
    }

    this.schedule.entries[this.selectedEntry!].slots.forEach((slot, idx) => {
      if (!slot.actions.length) return;
      const action: Action = {
        ...slot.actions[0],
        target: {
          entity_id: entity,
        },
      };
      this._updateSlot({ actions: [action] }, idx);
    });
  }

  _handleUpdate(ev: CustomEvent, entry: number) {
    this.selectedEntry = entry;
    if (ev.detail.hasOwnProperty('selectedSlot')) {
      this._updateSelectedSlot(ev.detail.selectedSlot);
      this.selectedSlot = ev.detail.selectedSlot;
    } else if (ev.detail.hasOwnProperty('slots')) {
      this._updateEntry({ slots: ev.detail.slots });
    }
  }

  _updateSelectedSlot(slot: number | null) {
    this.dispatchEvent(new CustomEvent('change', { detail: { selectedSlot: slot } }));
  }

  _updateEntry(update: Partial<ScheduleEntry>) {
    let entry: ScheduleEntry = { ...this.schedule.entries[this.selectedEntry!] };
    entry = { ...entry, ...update };
    this.schedule = {
      ...this.schedule,
      entries: Object.assign(this.schedule.entries, {
        [this.selectedEntry!]: entry,
      }),
    };
  }

  _updateSlot(update: Partial<Timeslot>, slotIdx = this.selectedSlot!) {
    let slot: Timeslot = { ...this.schedule.entries[this.selectedEntry!].slots[slotIdx] };
    slot = { ...slot, ...update };
    this._updateEntry({
      slots: Object.assign(this.schedule.entries[this.selectedEntry!].slots, {
        [slotIdx]: slot,
      }),
    });
  }

  async _showWeekdayDialog(ev: Event, entry: number) {
    this.selectedEntry = entry;
    await new Promise<TWeekday[] | null>((resolve) => {
      const params: DialogSelectWeekdayParams = {
        weekdays: [...this.schedule.entries[entry].weekdays],
        cancel: () => resolve(null),
        confirm: (out) => resolve(out),
      };

      fireEvent(ev.target as HTMLElement, 'show-dialog', {
        dialogTag: 'dialog-select-weekdays',
        dialogImport: () => import('./dialog-select-weekdays'),
        dialogParams: params,
      });
    }).then((res: TWeekday[] | null) => {
      if (!res) return;
      this._updateEntry({ weekdays: res });
    });
  }

  async _showActionDialog(ev: Event) {
    let filteredDomains: string[] = [];
    let filteredEntities: string[] = [];

    this.schedule.entries.forEach((entry) => {
      entry.slots.forEach((slot) => {
        slot.actions.forEach((action) => {
          filteredEntities = [...filteredEntities, ...[action.target?.entity_id || []].flat()];
          filteredDomains = [
            ...filteredDomains,
            ...[computeDomain(action.service), ...[action.target?.entity_id || []].flat()].map(computeDomain),
          ];
        });
      });
    });
    filteredDomains = [...new Set(filteredDomains)];
    filteredEntities = [...new Set(filteredEntities)];

    await new Promise<Action | null>((resolve) => {
      const params: DialogSelectActionParams = {
        cancel: () => resolve(null),
        confirm: (out: Action) => resolve(out),
        domainFilter: filteredDomains.length ? filteredDomains : undefined,
        entityFilter: filteredEntities.length ? filteredEntities : undefined,
        cardConfig: this.config,
      };

      fireEvent(ev.target as HTMLElement, 'show-dialog', {
        dialogTag: 'dialog-select-action',
        dialogImport: () => import('./dialog-select-action'),
        dialogParams: params,
      });
    }).then((res: Action | null) => {
      if (!res) return;
      const slot: Timeslot = { ...this.schedule.entries[this.selectedEntry!].slots[this.selectedSlot!] };
      const target = this.schedule.entries[this.selectedEntry!].slots.find((e) =>
        e.actions.length ? e.actions[0].target?.entity_id : undefined
      );
      let action = { ...res };
      if (target && action.target) action = { ...action, target: target.actions[0].target };
      this._updateSlot({ actions: [action] });
    });
  }

  _actionItemOptionsClick(ev: CustomEvent) {
    const option: 'delete' | 'change_type' = ev.detail.item.value;
    switch (option) {
      case 'change_type':
        this._showActionDialog(ev);
        break;
      case 'delete':
        this._updateSlot({ actions: [] });
        break;
    }
  }

  _stopTimeChanged(ev: CustomEvent) {
    const value = ev.detail.value as Time;
    if (this.viewMode == EditorMode.Scheme) {
      // fork: the end of a timeslot is the start of the next one (the end of the last one is the start of day)
      const slots = this.schedule.entries[this.selectedEntry!].slots;
      this._updateEntry({ slots: moveBoundary(slots, Number(this.selectedSlot) + 1, value, this.hass) });
      return;
    }
    const [slots, slotIdxOut] = moveTimeslot(
      [...this.schedule.entries[this.selectedEntry!].slots],
      Number(this.selectedSlot),
      { stop: value },
      this.hass
    );
    this._updateEntry({ slots: slots });
    if (slotIdxOut != this.selectedSlot) this._updateSelectedSlot(slotIdxOut);
  }

  _startTimeChanged(ev: CustomEvent) {
    const value = ev.detail.value as Time;
    if (this.viewMode == EditorMode.Scheme) {
      const slots = this.schedule.entries[this.selectedEntry!].slots;
      this._updateEntry({ slots: moveBoundary(slots, Number(this.selectedSlot), value, this.hass) });
      return;
    }
    const [slots, slotIdxOut] = moveTimeslot(
      [...this.schedule.entries[this.selectedEntry!].slots],
      Number(this.selectedSlot),
      { start: value },
      this.hass
    );
    this._updateEntry({ slots: slots });
    if (slotIdxOut != this.selectedSlot) this._updateSelectedSlot(slotIdxOut);
  }

  _addTimeslot(ev: Event) {
    if (this.selectedEntry === null || this.selectedSlot === null) return;
    if (this.viewMode == EditorMode.Scheme) {
      // fork: split within the 24h cycle
      this._updateEntry({ slots: splitSlot(this.schedule.entries[this.selectedEntry].slots, this.selectedSlot, this.hass) });
      (ev.target as HTMLElement).blur();
      return;
    }
    this.schedule = insertTimeslot(this.schedule, this.selectedEntry, this.selectedSlot, this.hass);
    (ev.target as HTMLElement).blur();
  }

  _removeTimeslot(ev: Event) {
    if (this.selectedEntry === null || this.selectedSlot === null) return;
    if (this.viewMode == EditorMode.Scheme) {
      const idx = this.selectedSlot;
      this._updateEntry({ slots: removeSlot(this.schedule.entries[this.selectedEntry].slots, idx, this.hass) });
      const count = this.schedule.entries[this.selectedEntry].slots.length;
      this._updateSelectedSlot(Math.min(Math.max(idx - 1, 0), count - 1));
      (ev.target as HTMLElement).blur();
      return;
    }
    this.schedule = removeTimeslot(this.schedule, this.selectedEntry, this.selectedSlot);
    if (this.selectedSlot >= this.schedule.entries[this.selectedEntry].slots.length)
      this.selectedSlot = this.schedule.entries[this.selectedEntry].slots.length - 1;
    (ev.target as HTMLElement).blur();
  }

  static get styles(): CSSResultGroup {
    return css`
      :host {
        position: relative;
      }
      .two-column {
        display: flex;
        flex-direction: row;
        margin: 16px 0px;
        flex-wrap: wrap;
        gap: 10px;
      }
      .two-column .column {
        display: flex;
        flex-direction: column;
        flex: 0 1 auto;
      }
      div.editor-header {
        display: flex;
        flex-direction: row;
        flex-wrap: wrap;
      }
      .weekdays {
        display: flex;
        flex: 1;
        align-items: center;
        white-space: nowrap;
      }
      span.after-completion {
        display: flex;
        align-items: center;
        gap: 4px;
        color: var(--secondary-text-color);
        font-size: 0.9em;
      }
      span.after-completion ha-icon {
        --mdc-icon-size: 16px;
      }
      .weekdays-actions {
        display: flex;
        align-items: center;
      }
      div.actions {
        display: flex;
        align-items: end;
        margin: -4px 0px 0px 0px;
      }
      @media all and (max-width: 150px) {
        div.editor-header {
          flex-direction: column;
          margin-top: 0px;
        }
        div.actions {
          align-self: flex-end;
        }
      }
      ha-button.next-day {
        align-self: flex-start;
        margin-top: 4px;
      }
      div.event-list {
        display: flex;
        flex-direction: column;
        margin: 8px 0px;
      }
      div.swipe-wrap {
        position: relative;
        border-radius: 8px;
        overflow: hidden;
      }
      div.swipe-bg {
        display: none;
        position: absolute;
        inset: 0;
        background: var(--error-color, #db4437);
        color: #fff;
        align-items: center;
        justify-content: space-between;
        padding: 0 20px;
      }
      div.swipe-wrap.swiping div.swipe-bg {
        display: flex;
      }
      div.swipe-wrap.confirm div.swipe-bg {
        padding: 0;
        background: none;
        gap: 2px;
      }
      div.swipe-bg button {
        flex: 1;
        height: 100%;
        border: none;
        font: inherit;
        font-weight: 500;
        cursor: pointer;
        display: flex;
        align-items: center;
        justify-content: center;
        gap: 6px;
      }
      div.swipe-bg button.swipe-cancel {
        background: rgba(var(--rgb-primary-text-color, 128, 128, 128), 0.15);
        color: var(--primary-text-color);
        border-radius: 8px 0 0 8px;
      }
      div.swipe-bg button.swipe-delete {
        background: var(--error-color, #db4437);
        color: #fff;
        border-radius: 0 8px 8px 0;
      }
      div.swipe-wrap.swiping div.event-row {
        background-color: var(--card-background-color, var(--ha-card-background, #fff));
      }
      div.event-row {
        position: relative;
        display: flex;
        align-items: center;
        gap: 12px;
        padding: 6px 4px 6px 12px;
        border-radius: 8px;
        cursor: pointer;
        min-height: 48px;
        box-sizing: border-box;
        touch-action: pan-y;
      }
      div.event-row:hover {
        background-image: linear-gradient(rgba(var(--rgb-primary-color), 0.08), rgba(var(--rgb-primary-color), 0.08));
      }
      div.event-row.selected {
        background-image: linear-gradient(rgba(var(--rgb-primary-color), 0.16), rgba(var(--rgb-primary-color), 0.16));
      }
      div.event-row .badge {
        flex: 0 0 auto;
        width: 22px;
        height: 22px;
        border-radius: 50%;
        background: var(--primary-color);
        color: var(--text-primary-color, #fff);
        font-size: 12px;
        font-weight: 600;
        display: flex;
        align-items: center;
        justify-content: center;
      }
      fieldset.slot-box {
        border: 1px solid var(--divider-color);
        border-radius: 12px;
        padding: 4px 12px 12px;
        margin: 12px 0 8px;
        min-width: 0;
      }
      fieldset.slot-box legend {
        padding: 0 6px;
        font-weight: 500;
        color: var(--primary-color);
      }
      div.event-row .event-body {
        flex: 1;
        min-width: 0;
        display: flex;
        flex-direction: column;
        gap: 2px;
      }
      div.event-row .event-head {
        display: flex;
        align-items: flex-start;
        gap: 4px;
        min-height: 24px;
      }
      div.event-row .event-time {
        flex: 1;
        min-width: 0;
        font-weight: 500;
        padding-top: 2px;
      }
      div.event-row .event-head ha-icon-button {
        flex: 0 0 auto;
        margin: -10px 0 -12px 0;
        --mdc-icon-button-size: 40px;
        --mdc-icon-size: 22px;
      }
      /* the first row is the start of day: no "set as start of day" button */
      div.event-row ha-icon-button.day-start.first {
        visibility: hidden;
      }
      div.event-row .event-action {
        color: var(--secondary-text-color);
        overflow-wrap: anywhere;
      }
      div.event-row .event-time ha-icon.action-icon {
        --mdc-icon-size: 16px;
        margin-inline-start: 6px;
        vertical-align: -2px;
        color: var(--secondary-text-color);
      }
      div.event-row .event-action.missing {
        font-style: italic;
      }
      div.scheme-list {
        margin-top: 12px;
      }
      /* fork: small screens: no delete button (swipe the row sideways, or use the delete button above the list) */
      @media all and (max-width: 450px) {
        div.event-row {
          gap: 10px;
          padding-right: 0px;
        }
        div.event-row ha-icon-button.row-delete {
          display: none;
        }
      }
      div.slot-placeholder {
        padding: 20px 0px 0px 0px;
      }
      scheduler-collapsible-section .header ha-icon {
        margin-right: 6px;
      }
      scheduler-collapsible-section .header span {
        flex: 1;
      }
      scheduler-list-item.warning,
      scheduler-list-item.warning ha-icon {
        color: var(--error-color);
      }
    `;
  }
}
