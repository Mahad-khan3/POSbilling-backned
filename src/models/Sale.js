import mongoose from 'mongoose';

const saleItemSchema = new mongoose.Schema(
  {
    product: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', required: true },
    name: { type: String, required: true },
    sku: { type: String, default: '' },
    quantity: { type: Number, required: true, min: 1 },
    unitPrice: { type: Number, required: true, min: 0 },
    unitCost: { type: Number, default: 0, min: 0 },
    subtotal: { type: Number, required: true, min: 0 },
  },
  { _id: false }
);

const saleSchema = new mongoose.Schema(
  {
    invoiceNumber: { type: String, required: true, unique: true, uppercase: true, trim: true },
    customer: { type: mongoose.Schema.Types.ObjectId, ref: 'Customer', default: null },
    customerName: { type: String, default: 'Walk-in Customer', trim: true },
    worker: { type: mongoose.Schema.Types.ObjectId, ref: 'Worker', default: null },
    workerName: { type: String, default: '', trim: true },
    items: { type: [saleItemSchema], required: true },
    subtotal: { type: Number, default: 0 },
    discountType: { type: String, enum: ['fixed', 'percent'], default: 'fixed' },
    discount: { type: Number, default: 0, min: 0 },
    taxRate: { type: Number, default: 0, min: 0 },
    tax: { type: Number, default: 0, min: 0 },
    total: { type: Number, required: true, min: 0 },
    paymentMethod: {
      type: String,
      enum: [
        'cash',
        'card',
        'upi',
        'bank',
        'other',
        'bank_transfer',
        'online',
        'mobile_wallet',
        'credit',
      ],
      default: 'cash',
    },
    paidAmount: { type: Number, default: 0, min: 0 },
    dueAmount: { type: Number, default: 0, min: 0 },
    paymentStatus: {
      type: String,
      enum: ['paid', 'partial', 'unpaid'],
      default: 'unpaid',
    },
    status: { type: String, enum: ['completed', 'cancelled'], default: 'completed' },
    note: { type: String, default: '', trim: true },
    soldAt: { type: Date, default: Date.now },
    cancelledAt: { type: Date, default: null },
    cancelledBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true }
);

saleSchema.index({ soldAt: -1 });
saleSchema.index({ customer: 1 });
saleSchema.index({ worker: 1, soldAt: -1 });

export default mongoose.model('Sale', saleSchema);
