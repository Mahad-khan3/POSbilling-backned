import Settings from '../models/Settings.js';
import Sale from '../models/Sale.js';
import Purchase from '../models/Purchase.js';
import { getSettings } from './settingsService.js';

export const nextDocumentNumber = async (type = 'sale') => {
  const settings = await getSettings();
  const isPurchase = type === 'purchase';
  const prefix =
    (isPurchase ? settings.purchasePrefix : settings.invoicePrefix) || (isPurchase ? 'PUR' : 'INV');
  const field = isPurchase ? 'purchaseNextNumber' : 'invoiceNextNumber';
  const Model = isPurchase ? Purchase : Sale;

  let seq = Math.max(1, Number(settings[field]) || 1);
  let candidate = `${prefix}-${String(seq).padStart(4, '0')}`;
  while (await Model.exists({ invoiceNumber: candidate })) {
    seq += 1;
    candidate = `${prefix}-${String(seq).padStart(4, '0')}`;
  }

  await Settings.updateOne({ key: 'global' }, { $set: { [field]: seq + 1 } });
  return candidate;
};
