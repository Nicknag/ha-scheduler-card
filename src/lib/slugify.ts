/**
 * fork: approximation of Home Assistant's python slugify (unidecode based), used to preview the
 * entity ID a schedule name will produce. The component computes the real ID.
 */
export const slugify = (value: string): string =>
  value
    .toLowerCase()
    .replace(/ß/g, 'ss')
    .replace(/æ/g, 'ae')
    .replace(/œ/g, 'oe')
    .replace(/ø/g, 'o')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
