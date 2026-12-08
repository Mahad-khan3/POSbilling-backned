import mongoose from 'mongoose';

const stockHistorySchema = new mongoose.Schema(
  {
    product: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', required: true },
    productName: { type: String, required: true },
    type: {
      type: String,
      enum: [
        'opening',
        'purchase',
        'sale',
        'stock_in',
        'stock_out',
        'adjustment',
        'damaged',
        'lost',
        'return',
        'purchase_return',
      ],
      required: true,
    },
    quantityChange: { type: Number, required: true },
    quantityBefore: { type: Number, default: 0 },
    quantityAfter: { type: Number, default: 0 },
    reference: { type: String, trim: true },
    note: { type: String, trim: true },
    performedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true }
);

stockHistorySchema.index({ product: 1, createdAt: -1 });

export default mongoose.model('StockHistory', stockHistorySchema);
