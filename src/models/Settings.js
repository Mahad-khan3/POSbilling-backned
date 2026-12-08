import mongoose from 'mongoose';

export const DEFAULT_PAYMENT_METHODS = [
  'cash',
  'bank_transfer',
  'card',
  'online',
  'mobile_wallet',
  'credit',
];

const settingsSchema = new mongoose.Schema(
  {
    key: { type: String, default: 'global', unique: true },
    businessName: { type: String, default: 'POS System', trim: true },
    logo: { type: String, default: '' },
    phone: { type: String, default: '', trim: true },
    email: { type: String, default: '', trim: true },
    address: { type: String, default: '', trim: true },
    currency: { type: String, default: 'PKR', trim: true },
    taxEnabled: { type: Boolean, default: false },
    taxRate: { type: Number, default: 0, min: 0 },
    invoicePrefix: { type: String, default: 'INV', uppercase: true, trim: true },
    invoiceNextNumber: { type: Number, default: 1, min: 1 },
    purchasePrefix: { type: String, default: 'PUR', uppercase: true, trim: true },
    purchaseNextNumber: { type: Number, default: 1, min: 1 },
    paymentMethods: { type: [String], default: DEFAULT_PAYMENT_METHODS },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true }
);

export default mongoose.model('Settings', settingsSchema);
