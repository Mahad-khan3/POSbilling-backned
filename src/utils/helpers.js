export const round2 = (value) => Math.round((Number(value) + Number.EPSILON) * 100) / 100;

export const escapeRegex = (value) => String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export const startOfDay = (date = new Date()) => {
  const start = new Date(date);
  start.setHours(0, 0, 0, 0);
  return start;
};

export const startOfMonth = (date = new Date()) => {
  const start = startOfDay(date);
  start.setDate(1);
  return start;
};

export const startOfYear = (date = new Date()) => {
  const start = startOfMonth(date);
  start.setMonth(0);
  return start;
};

export const endOfDay = (date) => {
  const end = new Date(date);
  end.setHours(23, 59, 59, 999);
  return end;
};

export const rangeFilter = (range = '', from = '', to = '') => {
  const now = new Date();
  if (range === 'today') return { $gte: startOfDay(now) };
  if (range === '7d' || range === 'week') {
    const start = startOfDay(new Date(now.getTime() - 6 * 86400000));
    return { $gte: start };
  }
  if (range === 'month') return { $gte: startOfMonth(now) };
  if (range === 'year') return { $gte: startOfYear(now) };
  if (range === 'custom' && (from || to)) {
    const filter = {};
    if (from) filter.$gte = startOfDay(new Date(from));
    if (to) filter.$lte = endOfDay(new Date(to));
    return filter;
  }
  return null;
};

export const paymentStatusFor = (total, paid) => {
  if (paid >= total) return 'paid';
  if (paid > 0) return 'partial';
  return 'unpaid';
};
