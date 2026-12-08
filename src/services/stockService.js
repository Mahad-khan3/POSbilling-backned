import Product from '../models/Product.js';
import StockHistory from '../models/StockHistory.js';

export const applyStockMovement = async ({
  productId,
  type,
  quantity,
  sign,
  reference,
  note,
  userId,
}) => {
  if (!Number.isFinite(quantity) || quantity <= 0) {
    return { error: 'invalid_quantity' };
  }

  const delta = sign * quantity;
  const query =
    delta < 0 ? { _id: productId, stock: { $gte: quantity } } : { _id: productId };

  const product = await Product.findOneAndUpdate(
    query,
    { $inc: { stock: delta } },
    { new: true }
  );

  if (!product) {
    const existing = await Product.findById(productId);
    if (!existing) return { error: 'not_found' };
    return { error: 'insufficient', available: existing.stock };
  }

  const quantityBefore = product.stock - delta;
  const quantityAfter = product.stock;

  const entry = await StockHistory.create({
    product: product._id,
    productName: product.name,
    type,
    quantityChange: delta,
    quantityBefore,
    quantityAfter,
    reference,
    note,
    performedBy: userId,
  });

  return { product, entry };
};
