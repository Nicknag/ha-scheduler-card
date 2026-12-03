/**
 * fork: sunrise / sunset for any date (NOAA sunrise equation, ~1 minute accuracy, same -0.833° horizon as
 * Home Assistant's sun integration). Used to check schedules against the sun times of the whole year.
 */
const RAD = Math.PI / 180;

const toJulian = (ms: number) => ms / 86400000 + 2440587.5;
const fromJulian = (j: number) => new Date((j - 2440587.5) * 86400000);

/** UTC instants of sunrise and sunset on the given calendar day (null if the sun does not rise/set) */
export const sunEvents = (
  year: number,
  month: number,
  day: number,
  latitude: number,
  longitude: number
): { rise: Date | null; set: Date | null } => {
  const n = Math.round(toJulian(Date.UTC(year, month - 1, day, 12)) - 2451545.0 + 0.0008);
  const jStar = n - longitude / 360;
  const M = (357.5291 + 0.98560028 * jStar) % 360;
  const C = 1.9148 * Math.sin(M * RAD) + 0.02 * Math.sin(2 * M * RAD) + 0.0003 * Math.sin(3 * M * RAD);
  const lambda = (M + C + 180 + 102.9372) % 360;
  const jTransit = 2451545.0 + jStar + 0.0053 * Math.sin(M * RAD) - 0.0069 * Math.sin(2 * lambda * RAD);
  const sinDecl = Math.sin(lambda * RAD) * Math.sin(23.4397 * RAD);
  const cosDecl = Math.cos(Math.asin(sinDecl));
  const cosOmega =
    (Math.sin(-0.833 * RAD) - Math.sin(latitude * RAD) * sinDecl) / (Math.cos(latitude * RAD) * cosDecl);
  if (cosOmega < -1 || cosOmega > 1) return { rise: null, set: null };
  const omega = Math.acos(cosOmega) / RAD;
  return { rise: fromJulian(jTransit - omega / 360), set: fromJulian(jTransit + omega / 360) };
};
