import { HomeAssistant } from '../../lib/types';
import { Schedule, ScheduleEntry, Timeslot } from '../../types';
import { computeTimestamp } from '../time/compute_timestamp';
import { parseTimeBar } from '../time/parse_time_bar';
import { eventTime, hasDayOffset, sortEvents } from '../time/event_time';

/*
 * fork: helpers for the event list editor.
 *
 * An event is a timeslot without a stop time (a "checkpoint"): its action is executed once at the
 * start time. The component supports any number of them. In the editor the slots of an entry are
 * kept in the same normalized form parseTimeBar produces: the events plus empty filler slots in
 * between. Filler slots have no actions and are dropped when the schedule is saved.
 */

export const isEventSlot = (slot: Timeslot) => slot.stop === undefined;

/** indices of the event slots within an entry */
export const eventIndices = (slots: Timeslot[]): number[] =>
  slots.map((slot, idx) => (isEventSlot(slot) ? idx : -1)).filter((idx) => idx >= 0);

/** sort the events, add filler slots, and return the slots for an entry */
export const buildEventSlots = (events: Timeslot[], hass: HomeAssistant): Timeslot[] => {
  // events on the next day: just the sorted events, without filler slots
  if (hasDayOffset(events)) return sortEvents(events, hass);
  const sorted = events
    .map((e) => ({ ...e, stop: undefined }))
    .sort((a, b) => eventTime(a, hass) - eventTime(b, hass));
  const schedule = parseTimeBar({ entries: [{ weekdays: [], slots: sorted }] } as unknown as Schedule, hass);
  return schedule.entries[0].slots;
};

/** convert a single-mode or scheme-mode schedule to events: every action fires at the start of its slot */
export const convertToEvents = (schedule: Schedule, hass: HomeAssistant): Schedule => ({
  ...schedule,
  entries: schedule.entries.map((entry): ScheduleEntry => {
    let events = entry.slots.filter((s) => s.actions.length || isEventSlot(s));
    if (!events.length)
      events = [{ start: '12:00:00', stop: undefined, actions: [], conditions: entry.slots[0].conditions }];
    return { ...entry, slots: buildEventSlots(events, hass) };
  }),
});

/** remove the day offsets (single and scheme mode have no next-day events); the events move to the same day */
export const stripDayOffsets = (schedule: Schedule, hass: HomeAssistant): Schedule => {
  if (!schedule.entries.some((entry) => hasDayOffset(entry.slots))) return schedule;
  return parseTimeBar(
    {
      ...schedule,
      entries: schedule.entries.map((entry) => ({
        ...entry,
        slots: entry.slots.map(({ day_offset: _offset, ...slot }) => slot),
      })),
    },
    hass
  );
};

/** convert events to a time scheme: each event becomes a slot lasting until the next event (last one until midnight) */
export const convertEventsToScheme = (schedule: Schedule, hass: HomeAssistant): Schedule => {
  schedule = stripDayOffsets(schedule, hass);
  schedule = {
    ...schedule,
    entries: schedule.entries.map((entry): ScheduleEntry => {
      const events = entry.slots
        .filter((s) => isEventSlot(s) || s.actions.length)
        .sort((a, b) => computeTimestamp(a.start, hass) - computeTimestamp(b.start, hass));
      const slots = events.map(
        (e, i): Timeslot => ({ ...e, stop: i < events.length - 1 ? events[i + 1].start : '00:00:00' })
      );
      return { ...entry, slots: slots.length ? slots : entry.slots };
    }),
  };
  return parseTimeBar(schedule, hass);
};
