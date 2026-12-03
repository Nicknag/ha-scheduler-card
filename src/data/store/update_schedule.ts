import { HomeAssistant } from '../../lib/types';
import { Schedule } from '../../types';
import { exportSchedule } from './save_schedule';

export const updateSchedule = (
  hass: HomeAssistant,
  schedule: Schedule & { schedule_id: string },
  updateEntityId = false
): Promise<boolean> => {
  const config = exportSchedule(schedule);
  // fork: only send the flag when it is set, the upstream component rejects unknown keys
  return hass.callApi('POST', 'scheduler/edit', updateEntityId ? { ...config, update_entity_id: true } : config);
};
