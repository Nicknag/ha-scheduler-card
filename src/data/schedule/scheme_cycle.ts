import { deepCompare } from '../../lib/deep_compare';
import { HomeAssistant } from '../../lib/types';
import { Time, TimeMode, Timeslot } from '../../types';
import { computeTimeOffset } from '../time/compute_time_offset';
import { computeTimestamp } from '../time/compute_timestamp';
import { roundTime } from '../time/round_time';
import { timeToString } from '../time/time_to_string';

/*
 * fork: scheme mode as a 24 hour cycle that starts at a chosen time ("start of day").
 *
 * The timeslots of a scheme cover 24 hours without gaps. The first timeslot starts at the start of day
 * (offset 0); times before it on the clock belong to the next day (day_offset / stop_day_offset 1).
 * Example, start of day 06:00:  06:00-22:00 comfort, 22:00-06:00 (next day) setback.
 * With a start of day of 00:00 this is exactly the upstream representation (no offsets, the last
 * timeslot ends at 00:00 = end of day), so such schedules stay compatible with the upstream component.
 *
 * Times are handled as seconds since the start (00:00) of the start day ("abs").
 */

const DAY = 24 * 3600;

const tod = (time: string | Time, hass: HomeAssistant) => computeTimestamp(time, hass);

export const isSchemeSlots = (slots: Timeslot[]) => slots.length > 0 && slots.every((s) => s.stop !== undefined);

export const startAbs = (slot: Timeslot, hass: HomeAssistant) => (slot.day_offset || 0) * DAY + tod(slot.start, hass);

export const stopAbs = (slot: Timeslot, hass: HomeAssistant) => {
  const ts = tod(slot.stop!, hass);
  if (slot.stop_day_offset) return DAY + ts;
  return ts === 0 ? DAY : ts; // 00:00 without offset is the end of the day (upstream)
};

export const hasStopOffset = (slots: Timeslot[]) => slots.some((s) => s.day_offset || s.stop_day_offset);

type CycleItem = { start: string; slot: Timeslot };

const slotData = (slot: Timeslot) => {
  const { start: _start, stop: _stop, day_offset: _o1, stop_day_offset: _o2, ...data } = slot;
  return data;
};

const sameData = (a: Timeslot, b: Timeslot) => deepCompare(slotData(a), slotData(b));

const emptySlot = (template: Timeslot): Timeslot => ({ ...template, actions: [] });

/** build the timeslots from boundaries in cyclic order; the first one is the start of day */
const fromCycle = (items: CycleItem[], hass: HomeAssistant): Timeslot[] => {
  const origin = tod(items[0].start, hass);
  const abs = items.map((item, i) => {
    if (i == 0) return origin;
    const t = tod(item.start, hass);
    return t >= origin ? t : t + DAY;
  });
  return items.map((item, i) => {
    const startOffset = abs[i] >= DAY ? 1 : 0;
    const stopStr = i < items.length - 1 ? items[i + 1].start : items[0].start;
    const stopAbsValue = i < items.length - 1 ? abs[i + 1] : origin + DAY;
    // 00:00 at the end of the start day is written the upstream way (00:00 without offset)
    const stopOffset = stopAbsValue > DAY || (stopAbsValue == DAY && tod(stopStr, hass) != 0) ? 1 : 0;
    const slot: Timeslot = { ...item.slot, start: item.start, stop: stopStr };
    delete slot.day_offset;
    delete slot.stop_day_offset;
    if (startOffset) slot.day_offset = 1;
    if (stopOffset) slot.stop_day_offset = 1;
    return slot;
  });
};

/** boundaries in cyclic order (start of each timeslot), gaps filled with empty timeslots */
const toCycle = (slots: Timeslot[], hass: HomeAssistant): CycleItem[] => {
  const sorted = [...slots].sort((a, b) => startAbs(a, hass) - startAbs(b, hass));
  const origin = startAbs(sorted[0], hass);
  const items: CycleItem[] = [];
  sorted.forEach((slot, i) => {
    items.push({ start: slot.start, slot: slotData(slot) as Timeslot });
    const end = stopAbs(slot, hass);
    const nextStart = i < sorted.length - 1 ? startAbs(sorted[i + 1], hass) : origin + DAY;
    if (end < nextStart) items.push({ start: slot.stop!, slot: emptySlot(slotData(slot) as Timeslot) });
  });
  // merge neighbouring empty timeslots
  return items.filter((item, i) => i == 0 || item.slot.actions.length || items[i - 1].slot.actions.length);
};

/** default start of day: the earliest start (on the clock) of a timeslot with an action */
export const defaultOriginIndex = (slots: Timeslot[], hass: HomeAssistant): number => {
  let best = -1;
  slots.forEach((slot, i) => {
    if (!slot.actions.length) return;
    if (best < 0 || tod(slot.start, hass) < tod(slots[best].start, hass)) best = i;
  });
  return best < 0 ? 0 : best;
};

const rotate = <T>(arr: T[], idx: number): T[] => [...arr.slice(idx), ...arr.slice(0, idx)];

/**
 * normalize the timeslots of a scheme to a cycle.
 * - origin 'keep': the first timeslot stays the start of day
 * - origin 'default': the earliest timeslot with an action becomes the start of day; a timeslot that was
 *   cut at the old start of day (same action on both sides, e.g. the upstream cut at midnight) is merged
 * - origin number: the timeslot with that index becomes the start of day
 */
export const normalizeCycle = (
  slots: Timeslot[],
  hass: HomeAssistant,
  origin: 'keep' | 'default' | number = 'keep'
): Timeslot[] => {
  if (!isSchemeSlots(slots)) return slots;
  let items = toCycle(slots, hass);
  if (origin == 'default' && items.length > 1 && sameData(items[0].slot, items[items.length - 1].slot)) {
    items = [{ ...items[items.length - 1] }, ...items.slice(1, -1)];
  }
  let idx = 0;
  if (origin == 'default') {
    const asSlots = items.map((e) => ({ ...e.slot, start: e.start }));
    idx = defaultOriginIndex(asSlots, hass);
  } else if (typeof origin == 'number') idx = Math.max(0, Math.min(origin, items.length - 1));
  return fromCycle(rotate(items, idx), hass);
};

const cycleItems = (slots: Timeslot[]): CycleItem[] => slots.map((s) => ({ start: s.start, slot: slotData(s) as Timeslot }));

/** whether the first timeslot is not the default start of day (the user chose it) */
export const isOriginPinned = (slots: Timeslot[], hass: HomeAssistant) =>
  isSchemeSlots(slots) && defaultOriginIndex(slots, hass) != 0;

/** the time string for a (limited) value; keeps the sunrise/sunset mode of the entered time */
const asString = (time: Time, absValue: number, hass: HomeAssistant) => {
  const fixed: Time = {
    mode: TimeMode.Fixed,
    hours: Math.floor((((absValue % DAY) + DAY) % DAY) / 3600),
    minutes: Math.round(((((absValue % DAY) + DAY) % DAY) % 3600) / 60),
  };
  if (time.mode == TimeMode.Fixed) return timeToString(fixed);
  const ref =
    time.mode == TimeMode.Sunrise
      ? hass.states['sun.sun'].attributes['next_rising']
      : hass.states['sun.sun'].attributes['next_setting'];
  const offset = computeTimeOffset(fixed, ref);
  return timeToString({ mode: time.mode, hours: offset.hours, minutes: offset.minutes });
};

/**
 * move the start of timeslot `idx` (the boundary between timeslot idx-1 and idx; idx 0 is the start of
 * day and also the end of the last timeslot). The time is placed between its neighbours (at least one
 * minute apart).
 */
export const moveBoundary = (slots: Timeslot[], idx: number, time: Time, hass: HomeAssistant): Timeslot[] => {
  const n = slots.length;
  idx = ((idx % n) + n) % n;
  const prev = idx > 0 ? startAbs(slots[idx - 1], hass) : startAbs(slots[n - 1], hass) - DAY;
  const next = stopAbs(slots[idx], hass);
  const old = startAbs(slots[idx], hass);
  const t = tod(time, hass);
  const candidates = [t - DAY, t, t + DAY, t + 2 * DAY];
  let value = candidates.find((c) => c > prev && c < next);
  let limited = false;
  if (value === undefined) {
    // outside the allowed range: take the nearest limit
    const nearest = candidates.reduce((a, b) => (Math.abs(b - old) < Math.abs(a - old) ? b : a));
    value = Math.min(Math.max(nearest, prev + 60), next - 60);
    limited = true;
  }
  const str = limited ? asString(time, value, hass) : timeToString(time);
  const items = cycleItems(slots);
  items[idx] = { ...items[idx], start: str };
  return fromCycle(items, hass);
};

/** split timeslot `idx` in the middle; the second half is empty (like the + button upstream) */
export const splitSlot = (slots: Timeslot[], idx: number, hass: HomeAssistant): Timeslot[] => {
  const a = startAbs(slots[idx], hass);
  const b = stopAbs(slots[idx], hass);
  let mid = a + (b - a) / 2;
  const rounded = roundTime(
    { mode: TimeMode.Fixed, hours: Math.floor((mid % DAY) / 3600), minutes: Math.round(((mid % DAY) % 3600) / 60) },
    15
  );
  const items = cycleItems(slots);
  items.splice(idx + 1, 0, { start: timeToString(rounded), slot: emptySlot(items[idx].slot) });
  return fromCycle(items, hass);
};

/** remove timeslot `idx`: the previous timeslot (cyclic) takes over its time */
export const removeSlot = (slots: Timeslot[], idx: number, hass: HomeAssistant): Timeslot[] => {
  if (slots.length <= 1) return slots;
  let items = cycleItems(slots);
  if (idx > 0) {
    items.splice(idx, 1);
    return fromCycle(items, hass);
  }
  // the first timeslot: the last one now ends at the next boundary, which becomes the start of day
  return fromCycle(items.slice(1), hass);
};

/** make timeslot `idx` the start of day */
export const setOrigin = (slots: Timeslot[], idx: number, hass: HomeAssistant): Timeslot[] =>
  fromCycle(rotate(cycleItems(slots), idx), hass);

/** seconds since the start of day (for the time bar) */
export const relStart = (slots: Timeslot[], slot: Timeslot, hass: HomeAssistant) =>
  startAbs(slot, hass) - startAbs(slots[0], hass);
export const relStop = (slots: Timeslot[], slot: Timeslot, hass: HomeAssistant) =>
  stopAbs(slot, hass) - startAbs(slots[0], hass);
