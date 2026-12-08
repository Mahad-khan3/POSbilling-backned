import mongoose from 'mongoose';

export const EXPENSE_CATEGORIES = [
  'rent',
  'electricity',
  'internet',
  'transportation',
  'salaries',
  'maintenance',
  'packaging',
  'other',
];

const expenseSchema = new mongoose.Schema(
  {
    title: { type: String, required: true, trim: true },
    category: { type: String, enum: EXPENSE_CATEGORIES, default: 'other' },
    amount: { type: Number, required: true, min: 0 },
    paymentMethod: {
      type: String,
      enum: ['cash', 'bank_transfer', 'card', 'online', 'mobile_wallet'],
      default: 'cash',
    },
    note: { type: String, trim: true },
    expenseDate: { type: Date, default: Date.now },
    isDeleted: { type: Boolean, default: false },
    deletedAt: { type: Date, default: null },
    deletedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    reversalReason: { type: String, default: '', trim: true },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true }
);

expenseSchema.index({ expenseDate: -1 });

export default mongoose.model('Expense', expenseSchema);
