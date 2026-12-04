import { HomeAssistant } from '../../lib/types';
import { computeTimestamp } from './compute_timestamp';

/*
 * fork: events on the next day. A timeslot without stop time can have day_offset 1: it runs on the day
 * after the day the schedule starts on (e.g. 22:00 on, next day 08:00 off).
 */

type EventLike = { start: string; stop?: string; day_offset?: number };

/** seconds since the start of the start day, including the day offset */
export const eventTime = (slot: EventLike, hass: HomeAssistant) =>
  (slot.day_offset || 0) * 24 * 3600 + computeTimestamp(slot.start, hass);

export const hasDayOffset = (slots: EventLike[]) => slots.some((slot) => slot.day_offset);

/** events sorted by day and time; no filler slots (a day offset does not fit on a 24h time bar) */
export const sortEvents = <T extends EventLike>(events: T[], hass: HomeAssistant): T[] =>
  events.map((e) => ({ ...e, stop: undefined })).sort((a, b) => eventTime(a, hass) - eventTime(b, hass));
