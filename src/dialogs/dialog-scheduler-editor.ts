import { mdiArrowLeft, mdiClose, mdiCogOutline, mdiSwapHorizontal } from '@mdi/js';
import { LitElement, PropertyValues, html, nothing } from 'lit';
import { notifyDialogClosed } from '../lib/dialog_closed';
import { customElement, property, state } from 'lit/decorators';
import { CardConfig, EditorMode, Schedule, ScheduleEntry } from '../types';
import { EditorDialogStyles } from '../card.styles';
import { localize } from '../localize/localize';
import { HomeAssistant } from '../lib/types';
import { validateSchedule } from '../data/schedule/validate_schedule';
import { GenericDialogParams } from './generic-dialog';
import { saveSchedule } from '../data/store/save_schedule';
import { handleWebsocketError } from '../data/store/handle_websocket_error';
import { deleteSchedule } from '../data/store/delete_schedule';
import { fireEvent } from '../lib/fire_event';
import { updateSchedule } from '../data/store/update_schedule';
import { fetchScheduleItem } from '../data/store/fetch_item';
import { deepCompare } from '../lib/deep_compare';
import { parseTimeBar } from '../data/time/parse_time_bar';
import { hassLocalize } from '../localize/hassLocalize';
import { convertSchemeToSingle } from '../data/schedule/convert_scheme_to_single';
import { isDefined } from '../lib/is_defined';
import { slugify } from '../lib/slugify';
import { formatDayRanges, seasonalIssues } from '../data/schedule/seasonal_check';
import { exportSchedule } from '../data/store/save_schedule';
import { computeTimeDisplay } from '../data/format/compute_time_display';
import { convertEventsToScheme, convertToEvents, eventIndices, stripDayOffsets } from '../data/schedule/convert_events';
import { hasDayOffset } from '../data/time/event_time';
import { isOriginPinned, isSchemeSlots, normalizeCycle } from '../data/schedule/scheme_cycle';

import './scheduler-main-panel';
import './scheduler-options-panel';
import './generic-dialog';
import { defaultSingleTimerConfig, defaultTimeSchemeConfig } from '../const';

export type SchedulerDialogParams = {
  schedule: Schedule;
  cardConfig: CardConfig;
  editItem?: string;
};

@customElement('dialog-scheduler-editor')
export class DialogSchedulerEditor extends LitElement {
  @property({ attribute: false }) public hass!: HomeAssistant;

  @state() private _params?: SchedulerDialogParams;

  @property({ type: Boolean, reflect: true }) public large = false;

  @state() schedule!: Schedule;
  @state() selectedEntry: number | null = 0;
  @state() selectedSlot: number | null = null;

  @state() _panel: 'main' | 'options' = 'main';

  @state() _viewMode: EditorMode = EditorMode.Single;
  set viewMode(mode: EditorMode) {
    // fork: the single mode is replaced by the standard mode (event list), which covers it
    if (mode == EditorMode.Single) mode = EditorMode.Events;
    this._viewMode = mode;

    if (mode == EditorMode.Events) {
      // fork: select the first event
      const idxs = eventIndices(this.schedule.entries[this.selectedEntry!].slots);
      this.selectedSlot = idxs.length ? idxs[0] : null;
    }
  }

  shouldUpdate(changedProps: PropertyValues) {
    if (changedProps.size == 1 && changedProps.has('hass') && isDefined(this.hass)) return false;
    return true;
  }

  public async showDialog(params: any): Promise<void> {
    this._params = params;
    this.schedule = params.schedule;
    this._panel = 'main';
    this.large = false;

    // fork: more than one action and all of them without a stop time -> event list
    const actionSlots = this.schedule.entries[this.selectedEntry!].slots.filter((e) => e.actions.length);
    const isEventsType =
      (actionSlots.length > 1 && actionSlots.every((e) => !isDefined(e.stop))) ||
      hasDayOffset(this.schedule.entries[this.selectedEntry!].slots);

    const isTimeSchemeType =
      this.schedule.entries[this.selectedEntry!].slots.filter((e) => e.actions.length && isDefined(e.stop)).length >
        0 ||
      this.schedule.entries[this.selectedEntry!].slots.filter((e) => e.actions.length).length > 1 ||
      this.schedule.entries[this.selectedEntry!].slots.length > 3;

    const slotIdx = this.schedule.entries[this.selectedEntry!].slots.findIndex((e) => e.actions.length);
    this.selectedSlot = slotIdx >= 0 ? slotIdx : null;

    this.viewMode = isEventsType
      ? EditorMode.Events
      : isTimeSchemeType
        ? EditorMode.Scheme
        : this._params?.cardConfig.default_editor == EditorMode.Scheme
          ? EditorMode.Scheme
          : EditorMode.Events;
    if (this._viewMode == EditorMode.Scheme) this._normalizeScheme();

    await this.updateComplete;
  }

  /**
   * Called by Home Assistant, e.g. for the phone's back button: from the settings panel go back to the main
   * panel and keep the dialog open, otherwise close it.
   */
  public closeDialog(): boolean {
    if (this._params && this._panel == 'options') {
      this._panel = 'main';
      window.history.pushState({ dialog: this.localName }, '');
      return false;
    }
    this._params = undefined;
    return true;
  }

  private _close() {
    this._params = undefined;
  }

  private _dialogClosed(ev: Event) {
    if (ev.target !== ev.currentTarget) return;
    this._close();
  }

  protected willUpdate(): void {
    (this.hass as any).loadBackendTranslation('config');
  }

  protected updated(changedProps: PropertyValues) {
    super.updated(changedProps);
    notifyDialogClosed(this, changedProps, this._params);
  }

  render() {
    if (!this._params) return html``;
    return html`
      <ha-dialog open @closed=${this._dialogClosed} width="${this.large ? 'full' : 'medium'}" prevent-scrim-close>
        <ha-dialog-header slot="header">
          ${
            this._panel == 'main'
              ? html`
                  <ha-icon-button
                    slot="navigationIcon"
                    data-dialog="close"
                    .label=${hassLocalize('ui.dialogs.more_info_control.dismiss', this.hass)}
                    .path=${mdiClose}
                  ></ha-icon-button>
                  <ha-icon-button
                    slot="actionItems"
                    .label=""
                    .path=${mdiCogOutline}
                    @click=${() => {
                      this._panel = 'options';
                    }}
                  ></ha-icon-button>
                `
              : html`
                  <ha-icon-button
                    slot="navigationIcon"
                    .label=${hassLocalize('ui.dialogs.more_info_control.dismiss', this.hass)}
                    .path=${mdiArrowLeft}
                    @click=${() => {
                      this._panel = 'main';
                    }}
                  ></ha-icon-button>
                `
          }
          <div slot="title" @click=${() => (this.large = !this.large)}>
            ${
              this._params.editItem
                ? this.schedule.name
                  ? this.schedule?.name
                  : localize('ui.panel.common.default_name', this.hass, '{id}', this._params.editItem)
                : localize('ui.panel.common.new_schedule', this.hass)
            }
          </div>
          ${
            this._panel == 'main'
              ? html`
                  <div slot="subtitle" class="mode-line">
                    ${this._renderModeLine()}
                  </div>
                `
              : nothing
          }
        </ha-dialog-header>

        <div class="content">
          ${
            this._panel == 'main'
              ? html`
                  ${
                    // fork: name field right away when creating a new schedule
                    !this._params.editItem
                      ? html`
                          <ha-input
                            class="name-input"
                            .label=${hassLocalize('ui.common.name', this.hass)}
                            .value=${this.schedule.name || ''}
                            @input=${(ev: InputEvent) => {
                              this.schedule = { ...this.schedule, name: (ev.target as HTMLInputElement).value.trim() };
                            }}
                          ></ha-input>
                        `
                      : nothing
                  }
                  <scheduler-main-panel
                    .hass=${this.hass}
                    .config=${this._params.cardConfig}
                    .schedule=${this.schedule}
                    .large=${this.large}
                    @change=${this._updateSchedule}
                    @setViewMode=${this._setViewMode}
                    .viewMode=${this._viewMode}
                    .selectedSlot=${this.selectedSlot}
                  >
                  </scheduler-main-panel>
                `
              : html`
                  <scheduler-options-panel
                    .hass=${this.hass}
                    .config=${this._params.cardConfig}
                    .schedule=${this.schedule}
                    @change=${this._updateSchedule}
                  >
                  </scheduler-options-panel>
                `
          }
        </div>

        <div class="buttons" slot="footer">
          <ha-button
            appearance="plain"
            @click=${this._handleDeleteClick}
            variant="danger"
            ?disabled=${!this.schedule.entity_id}
          >
            ${hassLocalize('ui.common.delete', this.hass)}
          </ha-button>
          <ha-button appearance="plain" @click=${this._handleSaveClick}>
            ${hassLocalize('ui.common.save', this.hass)}
          </ha-button>
        </div>
      </ha-dialog>
    `;
  }

  _updateSchedule(ev: CustomEvent) {
    const changedProps = Object.keys(ev.detail);
    if (changedProps.includes('schedule')) {
      const schedule = ev.detail.schedule;
      this.schedule = schedule;
    }
    if (changedProps.includes('selectedSlot')) {
      this.selectedSlot = ev.detail.selectedSlot;
    }
  }

  /** fork: current mode (name + switch icon); the icon switches to the other mode */
  private _renderModeLine() {
    const isScheme = this._viewMode == EditorMode.Scheme;
    const other = isScheme ? EditorMode.Events : EditorMode.Scheme;
    const switchLabel = localize(`ui.panel.editor.toggle_${other}_mode`, this.hass);
    return html`
      <span>${localize(`ui.panel.editor.mode_name.${this._viewMode}`, this.hass)}</span>
      <ha-icon-button
        .path=${mdiSwapHorizontal}
        .label=${switchLabel}
        title=${switchLabel}
        @click=${(ev: Event) => {
          ev.stopPropagation();
          this._setViewMode(new CustomEvent('setViewMode', { detail: other }));
          (ev.currentTarget as HTMLElement).blur();
        }}
      ></ha-icon-button>
    `;
  }

  /**
   * fork: scheme mode is a 24h cycle from its start of day. Unless the user chose the start of day, it is the
   * earliest timeslot with an action (a cut at the old start of day, e.g. midnight, is merged).
   */
  private _normalizeScheme() {
    this.schedule = {
      ...this.schedule,
      entries: this.schedule.entries.map((entry) =>
        isSchemeSlots(entry.slots)
          ? { ...entry, slots: normalizeCycle(entry.slots, this.hass, isOriginPinned(entry.slots, this.hass) ? 'keep' : 'default') }
          : entry
      ),
    };
    const count = this.schedule.entries[this.selectedEntry || 0]?.slots.length || 0;
    if (this.selectedSlot !== null && this.selectedSlot >= count) this.selectedSlot = count ? 0 : null;
  }

  private async _handleSaveClick(ev: Event) {
    if (this._viewMode == EditorMode.Scheme) this._normalizeScheme();
    const error = validateSchedule(this.schedule, this.hass, this._params!.cardConfig.customize);
    if (error) {
      await new Promise<boolean>((resolve) => {
        const params: GenericDialogParams = {
          cancel: () => resolve(false),
          confirm: () => resolve(true),
          title: hassLocalize('state_badge.default.error', this.hass),
          description: localize(`ui.panel.editor.validation_errors.${error}`, this.hass),
          primaryButtonLabel: hassLocalize('ui.common.ok', this.hass),
        };

        fireEvent(ev.target as HTMLElement, 'show-dialog', {
          dialogTag: 'scheduler-generic-dialog',
          dialogImport: () => import('./generic-dialog'),
          dialogParams: params,
        });
      });
    } else if (this.schedule.schedule_id) {
      const oldSchedule = parseTimeBar(await fetchScheduleItem(this.hass, this.schedule.schedule_id!), this.hass);
      //do not save if there are no changes made
      if (deepCompare(this.schedule, oldSchedule)) {
        this._close();
        return;
      }

      if (!(await this._confirmSeasonalIssues(ev))) return;

      if (!oldSchedule.enabled) {
        const result = await new Promise((resolve) => {
          const params: GenericDialogParams = {
            title: localize('ui.dialog.enable_schedule.title', this.hass),
            description: localize('ui.dialog.enable_schedule.description', this.hass),
            primaryButtonLabel: hassLocalize('ui.common.yes', this.hass),
            secondaryButtonLabel: hassLocalize('ui.common.no', this.hass),
            cancel: () => {
              resolve(false);
            },
            confirm: () => {
              resolve(true);
            },
          };
          fireEvent(ev.target as HTMLElement, 'show-dialog', {
            dialogTag: 'scheduler-generic-dialog',
            dialogImport: () => import('./generic-dialog'),
            dialogParams: params,
          });
        });
        if (result) this.hass!.callService('switch', 'turn_on', { entity_id: oldSchedule.entity_id });
      }

      const updateEntityId = await this._askUpdateEntityId(ev, oldSchedule);

      updateSchedule(this.hass, this.schedule as Schedule & { schedule_id: string }, updateEntityId)
        .catch((e) => handleWebsocketError(e, this, this.hass))
        .then(() => {
          this._close();
        });
    } else {
      if (!(await this._confirmSeasonalIssues(ev))) return;
      saveSchedule(this.hass, this.schedule)
        .catch((e) => handleWebsocketError(e, this, this.hass))
        .then(() => {
          this._close();
        });
    }
  }

  /**
   * fork: warn when the order of a timeslot or of two events changes over the year (sun times move). On the
   * days where the order differs from most of the year, the component skips these actions.
   * Returns true to save, false to go back to the editor.
   */
  private async _confirmSeasonalIssues(ev: Event): Promise<boolean> {
    const issues = seasonalIssues(exportSchedule(this.schedule).timeslots as any, this.hass);
    if (!issues.length) return true;

    const lines = issues.map((issue) => {
      const what =
        issue.kind == 'slot'
          ? localize('ui.dialog.seasonal_check.slot', this.hass, '{time}', computeTimeDisplay(issue.first, issue.second, this.hass))
          : localize(
              'ui.dialog.seasonal_check.events',
              this.hass,
              ['{time1}', '{time2}'],
              [computeTimeDisplay(issue.first, undefined, this.hass), computeTimeDisplay(issue.second, undefined, this.hass)]
            );
      return html`<li><b>${what}</b><br />${formatDayRanges(issue.days, this.hass)}</li>`;
    });

    return new Promise<boolean>((resolve) => {
      const params: GenericDialogParams = {
        title: localize('ui.dialog.seasonal_check.title', this.hass),
        description: html`
          <p>${localize('ui.dialog.seasonal_check.description', this.hass)}</p>
          <ul>
            ${lines}
          </ul>
        `,
        primaryButtonLabel: localize('ui.dialog.seasonal_check.save', this.hass),
        secondaryButtonLabel: localize('ui.dialog.seasonal_check.back', this.hass),
        confirm: () => resolve(true),
        cancel: () => resolve(false),
      };
      fireEvent(ev.target as HTMLElement, 'show-dialog', {
        dialogTag: 'scheduler-generic-dialog',
        dialogImport: () => import('./generic-dialog'),
        dialogParams: params,
      });
    });
  }

  /**
   * fork: when the name changed and the entity ID would change with it, ask whether to change the
   * entity ID as well. Default (primary button, closing the dialog) is to keep it.
   */
  private async _askUpdateEntityId(ev: Event, oldSchedule: Schedule): Promise<boolean> {
    const newName = (this.schedule.name || '').trim();
    const oldName = (oldSchedule.name || '').trim();
    if (newName == oldName || !oldSchedule.entity_id) return false;

    const newEntityId = `switch.schedule_${slugify(newName) || this.schedule.schedule_id}`;
    if (newEntityId == oldSchedule.entity_id) return false;

    return new Promise<boolean>((resolve) => {
      const params: GenericDialogParams = {
        title: localize('ui.dialog.update_entity_id.title', this.hass),
        description: html`
          ${localize('ui.dialog.update_entity_id.description', this.hass)}
          <p><code>${oldSchedule.entity_id}</code><br />→ <code>${newEntityId}</code></p>
          <p>${localize('ui.dialog.update_entity_id.warning', this.hass)}</p>
        `,
        primaryButtonLabel: localize('ui.dialog.update_entity_id.keep', this.hass),
        secondaryButtonLabel: localize('ui.dialog.update_entity_id.change', this.hass),
        confirm: () => resolve(false),
        cancel: () => resolve(false),
        secondary: () => resolve(true),
      };
      fireEvent(ev.target as HTMLElement, 'show-dialog', {
        dialogTag: 'scheduler-generic-dialog',
        dialogImport: () => import('./generic-dialog'),
        dialogParams: params,
      });
    });
  }

  private async _handleDeleteClick(ev: Event) {
    await new Promise<boolean>((resolve) => {
      const params: GenericDialogParams = {
        cancel: () => resolve(false),
        confirm: () => resolve(true),
        title: localize('ui.dialog.confirm_delete.title', this.hass),
        description: localize('ui.dialog.confirm_delete.description', this.hass),
        primaryButtonLabel: hassLocalize('ui.common.ok', this.hass),
        secondaryButtonLabel: hassLocalize('ui.common.cancel', this.hass),
      };

      fireEvent(ev.target as HTMLElement, 'show-dialog', {
        dialogTag: 'scheduler-generic-dialog',
        dialogImport: () => import('./generic-dialog'),
        dialogParams: params,
      });
    }).then((res) => {
      if (!res) return;
      deleteSchedule(this.hass, this._params!.editItem!)
        .catch((e) => handleWebsocketError(e, this, this.hass))
        .then(() => {
          this._close();
        });
    });
  }

  _setViewMode(ev: CustomEvent) {
    const viewMode: EditorMode = ev.detail;
    const multipleActionsDefined =
      this.schedule.entries[this.selectedEntry!].slots.filter((e) => e.actions.length).length > 1;

    // fork: event list mode. Converting to events keeps every action (at the start of its slot).
    if (viewMode == EditorMode.Events) {
      this.schedule = convertToEvents(this.schedule, this.hass);
      this.viewMode = viewMode;
      return;
    }
    if (this._viewMode == EditorMode.Events && viewMode == EditorMode.Single) {
      // fork: single mode has no next-day events
      this.schedule = stripDayOffsets(this.schedule, this.hass);
    }
    if (viewMode == EditorMode.Scheme && this._viewMode == EditorMode.Events) {
      // each event becomes a slot lasting until the next event
      this.schedule = convertEventsToScheme(this.schedule, this.hass);
      const slotIdx = this.schedule.entries[this.selectedEntry!].slots.findIndex((e) => e.actions.length);
      this.selectedSlot = slotIdx >= 0 ? slotIdx : 0;
      this.viewMode = viewMode;
      return;
    }

    if (viewMode == EditorMode.Scheme) {
      this.viewMode = viewMode;
      const isDefaultSchedule = deepCompare([...this.schedule.entries], [...defaultSingleTimerConfig.entries]);
      if (isDefaultSchedule) {
        this.schedule = { ...this.schedule, entries: [...defaultTimeSchemeConfig.entries] };
      } else {
        // Convert any checkpoint slots (stop === undefined, used by single-timer mode) to
        // duration slots so they display correctly in the scheme editor, which no longer
        // has a checkbox to toggle checkpoint mode.
        const hasCheckpoints = this.schedule.entries.some((e) => e.slots.some((s) => s.stop === undefined));
        if (hasCheckpoints) {
          this.schedule = {
            ...this.schedule,
            entries: this.schedule.entries.map((entry) => ({
              ...entry,
              slots: entry.slots.map((slot, idx, arr) => {
                if (slot.stop !== undefined) return slot;
                // Use next slot's start as stop; fall back to '00:00:00' which,
                // when used as a stop time, is treated as the end of the 24-hour day.
                const nextSlot = arr[idx + 1];
                return { ...slot, stop: nextSlot ? nextSlot.start : '00:00:00' };
              }),
            })),
          };
        }
      }
      this._normalizeScheme();
      return;
    } else if (viewMode == EditorMode.Single && !multipleActionsDefined) {
      const isDefaultSchedule = deepCompare([...this.schedule.entries], [...defaultTimeSchemeConfig.entries]);
      if (isDefaultSchedule) {
        this.schedule = { ...this.schedule, entries: [...defaultSingleTimerConfig.entries] };
      } else {
        const schedule = {
          ...this.schedule,
          entries: this.schedule.entries.map((e) => {
            let idx = e.slots.findIndex((e) => e.actions.length);
            if (idx < 0) idx = Math.floor(e.slots.length / 2);
            return <ScheduleEntry>{
              ...e,
              slots: e.slots.map((e, i) => (i == idx ? { ...e, stop: undefined } : null)).filter(isDefined),
            };
          }),
        };
        this.schedule = parseTimeBar(schedule, this.hass);
      }
      this.viewMode = viewMode;
      return;
    }

    new Promise<boolean>((resolve) => {
      const params: GenericDialogParams = {
        title: localize('ui.dialog.confirm_migrate.title', this.hass),
        description: localize('ui.dialog.confirm_migrate.description', this.hass),
        primaryButtonLabel: this.hass.localize('ui.common.yes'),
        secondaryButtonLabel: this.hass.localize('ui.common.no'),
        cancel: () => {
          resolve(false);
        },
        confirm: () => {
          resolve(true);
        },
      };

      fireEvent(ev.target as HTMLElement, 'show-dialog', {
        dialogTag: 'scheduler-generic-dialog',
        dialogImport: () => import('./generic-dialog'),
        dialogParams: params,
      });
    }).then((res: boolean) => {
      if (!res) return;
      this.schedule = convertSchemeToSingle(this.schedule);
      this.viewMode = viewMode;
    });
  }

  static styles = EditorDialogStyles;
}
