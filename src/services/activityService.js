import ActivityLog from '../models/ActivityLog.js';

export const recordActivity = async (
  req,
  { action, entity = '', entityId = '', description = '', meta = {} }
) => {
  try {
    await ActivityLog.create({
      action,
      entity,
      entityId: entityId ? String(entityId) : '',
      description,
      meta,
      user: req?.user?._id,
    });
  } catch {
    // Activity logging should never break the main request
  }
};
