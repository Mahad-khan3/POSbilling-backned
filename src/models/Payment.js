import mongoose from 'mongoose';

const allocationSchema = new mongoose.Schema(
  {
    document: { type: mongoose.Schema.Types.ObjectId, required: true },
    documentNumber: { type: String, default: '' },
    amount: { type: Number, required: true, min: 0 },
  },
  { _id: false }
);

const paymentSchema = new mongoose.Schema(
  {
    partyType: { type: String, enum: ['customer', 'supplier'], required: true },
    customer: { type: mongoose.Schema.Types.ObjectId, ref: 'Customer', default: null },
    supplier: { type: mongoose.Schema.Types.ObjectId, ref: 'Supplier', default: null },
    partyName: { type: String, default: '', trim: true },
    amount: { type: Number, required: true, min: 0 },
    method: {
      type: String,
      enum: ['cash', 'bank_transfer', 'card', 'online', 'mobile_wallet', 'credit'],
      default: 'cash',
    },
    note: { type: String, default: '', trim: true },
    allocations: { type: [allocationSchema], default: [] },
    paidAt: { type: Date, default: Date.now },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true }
);

paymentSchema.index({ partyType: 1, paidAt: -1 });

export default mongoose.model('Payment', paymentSchema);
