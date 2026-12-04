import { HomeAssistant } from '../../lib/types';
import { sunEvents } from '../../lib/sun_times';
import { getDateParts } from '../time/time_zone';

/*
 * fork: check a schedule against the sun times of the coming year (same rules as the component).
 *
 * Pairs whose order must not change:
 * - a timeslot with stop time: start must be before stop
 * - every pair of events (timeslots without stop): their order must stay the same (independent of the stored order)
 * The intended order is the one a pair has on most days. On the other days the component skips the
 * affected timeslots: their actions are not executed. A pair that is reversed on every day is treated as
 * intended (e.g. an overnight slot) and not reported.
 */

export type SeasonalIssue = {
  slots: number[]; // indices in the saved list of timeslots
  first: string;
  second: string;
  kind: 'slot' | 'events';
  offsets?: [number, number]; // fork: day offsets of first / second
  days: Date[]; // days on which the slots are skipped (noon UTC of that calendar day)
};

type Timeslot = { start: string; stop?: string; day_offset?: number; stop_day_offset?: number };

const OFFSET_PATTERN = /^(sunrise|sunset)([+-])(\d{2}):(\d{2})(?::\d{2})?$/;

const minutesOf = (time: string, sunrise: number | null, sunset: number | null): number | null => {
  const match = time.match(OFFSET_PATTERN);
  if (!match) {
    const parts = time.split(':').map(Number);
    return parts[0] * 60 + parts[1];
  }
  const base = match[1] == 'sunrise' ? sunrise : sunset;
  if (base === null) return null;
  const offset = Number(match[3]) * 60 + Number(match[4]);
  const value = match[2] == '-' ? base - offset : base + offset;
  return Math.min(Math.max(value, 0), 23 * 60 + 59);
};

const isReversed = (
  first: string,
  second: string,
  sunrise: number | null,
  sunset: number | null,
  offsets: [number, number] = [0, 0]
) => {
  const a = minutesOf(first, sunrise, sunset);
  // 00:00 without day offset is the end of the day
  const b = second.startsWith('00:00') && !offsets[1] ? 24 * 60 : minutesOf(second, sunrise, sunset);
  if (a === null || b === null) return null;
  return a + offsets[0] * 24 * 60 >= b + (second.startsWith('00:00') && !offsets[1] ? 0 : offsets[1] * 24 * 60);
};

export const seasonalIssues = (timeslots: Timeslot[], hass: HomeAssistant): SeasonalIssue[] => {
  const hasSun = (t: string) => OFFSET_PATTERN.test(t);
  const items: Omit<SeasonalIssue, 'days'>[] = [];
  timeslots.forEach((slot, idx) => {
    if (slot.stop && (hasSun(slot.start) || hasSun(slot.stop))) {
      // midnight at the start of the next day = end of the start day
      const stopOffset = slot.stop.startsWith('00:00') ? 0 : slot.stop_day_offset || 0;
      items.push({
        slots: [idx],
        first: slot.start,
        second: slot.stop,
        kind: 'slot',
        offsets: [slot.day_offset || 0, stopOffset],
      });
    }
  });
  const events = timeslots.map((s, i) => (s.stop ? -1 : i)).filter((i) => i >= 0);
  events.forEach((a, k) =>
    events.slice(k + 1).forEach((b) => {
      // events on different days never swap (next-day events are always later)
      if ((timeslots[a].day_offset || 0) != (timeslots[b].day_offset || 0)) return;
      if (hasSun(timeslots[a].start) || hasSun(timeslots[b].start))
        items.push({ slots: [a, b], first: timeslots[a].start, second: timeslots[b].start, kind: 'events' });
    })
  );
  if (!items.length) return [];

  const latitude = Number(hass.config?.latitude);
  const longitude = Number(hass.config?.longitude);
  if (!isFinite(latitude) || !isFinite(longitude)) return [];
  const timeZone = hass.config?.time_zone;

  // sun times (minutes after midnight in the HA time zone) for the coming 365 days
  const today = getDateParts(new Date(), timeZone);
  const days: { date: Date; sunrise: number | null; sunset: number | null }[] = [];
  for (let i = 0; i < 365; i++) {
    const date = new Date(Date.UTC(today.year, today.month - 1, today.day + i, 12));
    const ev = sunEvents(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate(), latitude, longitude);
    const toMin = (d: Date | null) => {
      if (!d) return null;
      const p = getDateParts(d, timeZone);
      return p.hours * 60 + p.minutes;
    };
    days.push({ date, sunrise: toMin(ev.rise), sunset: toMin(ev.set) });
  }

  const issues: SeasonalIssue[] = [];
  for (const item of items) {
    const results = days.map((d) => isReversed(item.first, item.second, d.sunrise, d.sunset, item.offsets));
    const known = results.filter((r) => r !== null) as boolean[];
    const nReversed = known.filter((r) => r).length;
    if (nReversed == 0 || nReversed == known.length) continue;
    const intendedReversed = nReversed > known.length / 2;
    const skippedDays = days.filter((_d, i) => results[i] !== null && results[i] !== intendedReversed).map((d) => d.date);
    issues.push({ ...item, days: skippedDays });
  }
  return issues;
};

/** group days into ranges, formatted like "14. Nov. – 28. Jan." */
export const formatDayRanges = (days: Date[], hass: HomeAssistant): string => {
  if (!days.length) return '';
  const today = getDateParts(new Date(), hass.config?.time_zone);
  const windowStart = new Date(Date.UTC(today.year, today.month - 1, today.day, 12));
  const fmt = new Intl.DateTimeFormat(hass.locale?.language || 'en', { day: 'numeric', month: 'short', timeZone: 'UTC' });
  let ranges: [Date, Date][] = [];
  days.forEach((day) => {
    const last = ranges[ranges.length - 1];
    if (last && day.getTime() - last[1].getTime() <= 86400000) last[1] = day;
    else ranges.push([day, day]);
  });
  // the 365 days start today: join a range at the end of the window with one at its start (same yearly period)
  if (ranges.length > 1) {
    const first = ranges[0];
    const last = ranges[ranges.length - 1];
    if (first[0].getTime() == windowStart.getTime() && last[1].getTime() == windowStart.getTime() + 364 * 86400000)
      ranges = [[last[0], first[1]], ...ranges.slice(1, -1)];
  }
  // order by calendar date
  const key = (d: Date) => d.getUTCMonth() * 31 + d.getUTCDate();
  ranges.sort((a, b) => key(a[0]) - key(b[0]));
  return ranges
    .map(([a, b]) => (a.getTime() == b.getTime() ? fmt.format(a) : `${fmt.format(a)} – ${fmt.format(b)}`))
    .join(', ');
};
