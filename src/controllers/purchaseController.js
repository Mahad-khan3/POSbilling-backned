import Purchase from '../models/Purchase.js';
import PurchaseReturn from '../models/PurchaseReturn.js';
import Product from '../models/Product.js';
import Supplier from '../models/Supplier.js';
import Payment from '../models/Payment.js';
import { applyStockMovement } from '../services/stockService.js';
import { nextDocumentNumber } from '../services/numberService.js';
import { recordActivity } from '../services/activityService.js';
import { escapeRegex, paymentStatusFor, rangeFilter, round2 } from '../utils/helpers.js';

const PAYMENT_METHODS = ['cash', 'bank_transfer', 'card', 'online', 'mobile_wallet', 'credit'];

const returnedQuantities = async (purchaseId) => {
  const returns = await PurchaseReturn.find({ purchase: purchaseId }).select('items');
  const map = {};
  for (const record of returns) {
    for (const item of record.items) {
      const key = String(item.product);
      map[key] = (map[key] || 0) + item.quantity;
    }
  }
  return map;
};

const refreshStatus = (purchase) => {
  const fullyReceived = purchase.items.every((item) => item.receivedQuantity >= item.quantity);
  if (fullyReceived) {
    purchase.status = 'received';
    if (!purchase.receivedAt) purchase.receivedAt = new Date();
  } else if (purchase.items.some((item) => item.receivedQuantity > 0)) {
    purchase.status = 'partial';
  } else {
    purchase.status = 'pending';
  }
};

export const createPurchase = async (req, res, next) => {
  try {
    const payload = req.body || {};
    const rawItems = Array.isArray(payload.items) ? payload.items : [];
    if (rawItems.length === 0) {
      return res.status(400).json({ success: false, message: 'Add at least one product' });
    }

    const grouped = new Map();
    for (const item of rawItems) {
      const productId = String(item.productId || item.product || '');
      const quantity = Math.floor(Number(item.quantity) || 0);
      const unitCost = Number(item.unitCost);
      if (!productId || quantity <= 0 || !Number.isFinite(unitCost) || unitCost < 0) {
        return res.status(400).json({ success: false, message: 'Invalid purchase item' });
      }
      const existing = grouped.get(productId);
      if (existing) {
        const totalQty = existing.quantity + quantity;
        existing.unitCost = round2(
          (existing.unitCost * existing.quantity + unitCost * quantity) / totalQty
        );
        existing.quantity = totalQty;
      } else {
        grouped.set(productId, { quantity, unitCost });
      }
    }

    const products = await Product.find({ _id: { $in: [...grouped.keys()] } });
    const productMap = new Map(products.map((product) => [String(product._id), product]));

    const lines = [];
    for (const [productId, info] of grouped.entries()) {
      const product = productMap.get(productId);
      if (!product) {
        return res.status(400).json({ success: false, message: 'Product not found' });
      }
      const unitCost = round2(info.unitCost);
      lines.push({
        product: product._id,
        name: product.name,
        sku: product.sku || '',
        quantity: info.quantity,
        receivedQuantity: 0,
        unitCost,
        subtotal: round2(unitCost * info.quantity),
      });
    }

    let supplier = null;
    let supplierName = String(payload.supplierName || '').trim() || 'Unknown Supplier';
    if (payload.supplierId) {
      supplier = await Supplier.findById(payload.supplierId);
      if (!supplier) {
        return res.status(400).json({ success: false, message: 'Supplier not found' });
      }
      supplierName = supplier.name;
    }

    const subtotal = round2(lines.reduce((sum, line) => sum + line.subtotal, 0));
    let discount = Math.max(0, Number(payload.discount) || 0);
    discount = Math.min(discount, subtotal);
    const taxRate = Math.max(0, Math.min(100, Number(payload.taxRate) || 0));
    const tax = round2(((subtotal - discount) * taxRate) / 100);
    const additionalCharges = Math.max(0, Number(payload.additionalCharges) || 0);
    const total = round2(subtotal - discount + tax + additionalCharges);

    const paymentMethod = PAYMENT_METHODS.includes(payload.paymentMethod)
      ? payload.paymentMethod
      : 'cash';
    let paidAmount = Math.max(0, Number(payload.paidAmount) || 0);
    paidAmount = Math.min(round2(paidAmount), total);
    const dueAmount = round2(Math.max(0, total - paidAmount));
    const paymentStatus = paymentStatusFor(total, paidAmount);

    const invoiceNumber = await nextDocumentNumber('purchase');
    const purchase = await Purchase.create({
      invoiceNumber,
      supplier: supplier ? supplier._id : null,
      supplierName,
      items: lines,
      subtotal,
      discount,
      taxRate,
      tax,
      additionalCharges,
      total,
      paidAmount,
      dueAmount,
      paymentStatus,
      status: 'pending',
      note: String(payload.note || '').trim(),
      purchasedAt: payload.purchasedAt ? new Date(payload.purchasedAt) : new Date(),
      createdBy: req.user._id,
    });

    if (paidAmount > 0) {
      await Payment.create({
        partyType: 'supplier',
        supplier: purchase.supplier || null,
        partyName: supplierName,
        amount: paidAmount,
        method: paymentMethod,
        note: `Payment for ${invoiceNumber}`,
        allocations: [{ document: purchase._id, documentNumber: invoiceNumber, amount: paidAmount }],
        createdBy: req.user._id,
      });
    }

    await recordActivity(req, {
      action: 'purchase.create',
      entity: 'Purchase',
      entityId: purchase._id,
      description: `Purchase ${invoiceNumber} created for ${supplierName} (stock not received)`,
      meta: { total: purchase.total },
    });

    const populated = await Purchase.findById(purchase._id).populate('supplier', 'name phone email');
    res.status(201).json({ success: true, data: populated });
  } catch (error) {
    next(error);
  }
};

export const listPurchases = async (req, res, next) => {
  try {
    const { status = '', paymentStatus = '', range = '', from = '', to = '', search = '' } = req.query;
    const filter = {};
    if (status && status !== 'all') filter.status = status;
    if (paymentStatus && paymentStatus !== 'all') filter.paymentStatus = paymentStatus;

    const dates = rangeFilter(range, from, to);
    if (dates) filter.purchasedAt = dates;

    if (search) {
      const regex = { $regex: escapeRegex(search), $options: 'i' };
      filter.$or = [{ invoiceNumber: regex }, { supplierName: regex }];
    }

    const pageNumber = Math.max(1, Number(req.query.page) || 1);
    const pageSize = Math.min(100, Math.max(1, Number(req.query.limit) || 10));

    const [items, total] = await Promise.all([
      Purchase.find(filter)
        .sort({ purchasedAt: -1, createdAt: -1 })
        .skip((pageNumber - 1) * pageSize)
        .limit(pageSize)
        .populate('supplier', 'name phone'),
      Purchase.countDocuments(filter),
    ]);

    res.json({
      success: true,
      data: items,
      pagination: {
        page: pageNumber,
        limit: pageSize,
        total,
        pages: Math.max(1, Math.ceil(total / pageSize)),
      },
    });
  } catch (error) {
    next(error);
  }
};

export const getPurchaseSummary = async (req, res, next) => {
  try {
    const now = new Date();
    const today = new Date(now);
    today.setHours(0, 0, 0, 0);
    const month = new Date(today);
    month.setDate(1);

    const [all, todayStats, monthStats, statuses, due] = await Promise.all([
      Purchase.aggregate([{ $match: { status: { $ne: 'cancelled' } } }, { $group: { _id: null, total: { $sum: '$total' }, count: { $sum: 1 } } }]),
      Purchase.aggregate([{ $match: { status: { $ne: 'cancelled' }, purchasedAt: { $gte: today } } }, { $group: { _id: null, total: { $sum: '$total' }, count: { $sum: 1 } } }]),
      Purchase.aggregate([{ $match: { status: { $ne: 'cancelled' }, purchasedAt: { $gte: month } } }, { $group: { _id: null, total: { $sum: '$total' }, count: { $sum: 1 } } }]),
      Purchase.aggregate([{ $group: { _id: '$status', count: { $sum: 1 } } }]),
      Purchase.aggregate([{ $match: { status: { $ne: 'cancelled' }, dueAmount: { $gt: 0 } } }, { $group: { _id: null, amount: { $sum: '$dueAmount' }, count: { $sum: 1 } } }]),
    ]);

    const statusMap = { pending: 0, partial: 0, received: 0, cancelled: 0 };
    for (const entry of statuses) statusMap[entry._id] = entry.count;

    res.json({
      success: true,
      data: {
        all: all[0] || { total: 0, count: 0 },
        today: todayStats[0] || { total: 0, count: 0 },
        month: monthStats[0] || { total: 0, count: 0 },
        status: statusMap,
        due: due[0] || { amount: 0, count: 0 },
      },
    });
  } catch (error) {
    next(error);
  }
};

export const getPurchase = async (req, res, next) => {
  try {
    const purchase = await Purchase.findById(req.params.id)
      .populate('supplier', 'name phone email address')
      .populate('createdBy', 'name');
    if (!purchase) {
      return res.status(404).json({ success: false, message: 'Purchase not found' });
    }

    const returns = await PurchaseReturn.find({ purchase: purchase._id }).sort({ returnedAt: -1 });
    const returnedMap = {};
    for (const record of returns) {
      for (const item of record.items) {
        const key = String(item.product);
        returnedMap[key] = (returnedMap[key] || 0) + item.quantity;
      }
    }

    const items = purchase.items.map((item) => {
      const returned = returnedMap[String(item.product)] || 0;
      return {
        product: item.product,
        name: item.name,
        sku: item.sku,
        quantity: item.quantity,
        receivedQuantity: item.receivedQuantity,
        returned,
        remainingToReceive: Math.max(0, item.quantity - item.receivedQuantity),
        returnable: Math.max(0, item.receivedQuantity - returned),
        unitCost: item.unitCost,
        subtotal: item.subtotal,
      };
    });

    res.json({ success: true, data: { purchase, items, returns } });
  } catch (error) {
    next(error);
  }
};

export const receivePurchase = async (req, res, next) => {
  try {
    const purchase = await Purchase.findById(req.params.id);
    if (!purchase) {
      return res.status(404).json({ success: false, message: 'Purchase not found' });
    }
    if (purchase.status === 'cancelled') {
      return res.status(400).json({ success: false, message: 'Cannot receive a cancelled purchase' });
    }

    const requests = Array.isArray(req.body.items) ? req.body.items : null;
    const requested = new Map();
    if (requests) {
      for (const request of requests) {
        const key = String(request.productId || request.product || '');
        const quantity = Math.floor(Number(request.quantity) || 0);
        if (key && quantity > 0) requested.set(key, (requested.get(key) || 0) + quantity);
      }
    }

    const plan = [];
    for (const item of purchase.items) {
      const remaining = item.quantity - item.receivedQuantity;
      const quantity = requests ? requested.get(String(item.product)) || 0 : remaining;
      if (quantity <= 0) continue;
      if (quantity > remaining) {
        return res.status(400).json({
          success: false,
          message: `Cannot receive more than ${remaining} of ${item.name}`,
        });
      }
      plan.push({ item, quantity });
    }

    if (plan.length === 0) {
      return res.status(400).json({ success: false, message: 'Nothing left to receive' });
    }

    let receivedTotal = 0;
    for (const step of plan) {
      const result = await applyStockMovement({
        productId: step.item.product,
        type: 'purchase',
        quantity: step.quantity,
        sign: 1,
        reference: purchase.invoiceNumber,
        note: `Goods received for ${purchase.invoiceNumber}`,
        userId: req.user._id,
      });
      if (result.error) {
        return res.status(400).json({ success: false, message: 'Failed to update stock' });
      }
      step.item.receivedQuantity += step.quantity;
      receivedTotal += step.quantity;
    }

    refreshStatus(purchase);
    await purchase.save();

    await recordActivity(req, {
      action: 'purchase.receive',
      entity: 'Purchase',
      entityId: purchase._id,
      description: `${receivedTotal} units received on ${purchase.invoiceNumber}`,
      meta: { receivedTotal, status: purchase.status },
    });

    const populated = await Purchase.findById(purchase._id).populate('supplier', 'name phone');
    res.json({ success: true, data: populated });
  } catch (error) {
    next(error);
  }
};

export const recordPurchasePayment = async (req, res, next) => {
  try {
    const purchase = await Purchase.findById(req.params.id);
    if (!purchase) {
      return res.status(404).json({ success: false, message: 'Purchase not found' });
    }
    if (purchase.status === 'cancelled') {
      return res.status(400).json({ success: false, message: 'Purchase is cancelled' });
    }
    if (purchase.dueAmount <= 0) {
      return res.status(400).json({ success: false, message: 'Purchase is already fully paid' });
    }

    let amount = round2(Number(req.body.amount) || 0);
    if (amount <= 0) {
      return res.status(400).json({ success: false, message: 'Enter a valid payment amount' });
    }
    amount = Math.min(amount, purchase.dueAmount);
    const method = PAYMENT_METHODS.includes(req.body.method) ? req.body.method : 'cash';

    purchase.paidAmount = round2(purchase.paidAmount + amount);
    purchase.dueAmount = round2(Math.max(0, purchase.total - purchase.paidAmount));
    purchase.paymentStatus = paymentStatusFor(purchase.total, purchase.paidAmount);
    await purchase.save();

    await Payment.create({
      partyType: 'supplier',
      supplier: purchase.supplier || null,
      partyName: purchase.supplierName,
      amount,
      method,
      note: `Payment for ${purchase.invoiceNumber}`,
      allocations: [{ document: purchase._id, documentNumber: purchase.invoiceNumber, amount }],
      createdBy: req.user._id,
    });

    await recordActivity(req, {
      action: 'purchase.payment',
      entity: 'Purchase',
      entityId: purchase._id,
      description: `Payment of ${amount} on ${purchase.invoiceNumber}`,
      meta: { amount },
    });

    res.json({ success: true, data: purchase });
  } catch (error) {
    next(error);
  }
};

export const createPurchaseReturn = async (req, res, next) => {
  try {
    const purchase = await Purchase.findById(req.params.id);
    if (!purchase) {
      return res.status(404).json({ success: false, message: 'Purchase not found' });
    }
    if (purchase.status === 'cancelled') {
      return res.status(400).json({ success: false, message: 'Cannot return a cancelled purchase' });
    }

    const requests = Array.isArray(req.body.items) ? req.body.items : [];
    if (requests.length === 0) {
      return res.status(400).json({ success: false, message: 'Select items to return' });
    }

    const returnedMap = await returnedQuantities(purchase._id);
    const purchaseItems = new Map(purchase.items.map((item) => [String(item.product), item]));

    const returnItems = [];
    for (const request of requests) {
      const key = String(request.productId || request.product || '');
      const quantity = Math.floor(Number(request.quantity) || 0);
      const item = purchaseItems.get(key);
      if (!item) {
        return res.status(400).json({ success: false, message: 'Item is not part of this purchase' });
      }
      const returnable = item.receivedQuantity - (returnedMap[key] || 0);
      if (quantity <= 0 || quantity > returnable) {
        return res.status(400).json({
          success: false,
          message: `Invalid return quantity for ${item.name} (max ${returnable})`,
        });
      }
      returnItems.push({
        product: item.product,
        name: item.name,
        quantity,
        unitCost: item.unitCost,
        subtotal: round2(item.unitCost * quantity),
      });
    }

    const products = await Product.find({
      _id: { $in: returnItems.map((item) => item.product) },
    });
    const stockMap = new Map(products.map((product) => [String(product._id), product.stock]));
    for (const item of returnItems) {
      if ((stockMap.get(String(item.product)) || 0) < item.quantity) {
        return res.status(400).json({
          success: false,
          message: `Not enough stock available to return ${item.name}`,
        });
      }
    }

    const refundAmount = round2(returnItems.reduce((sum, item) => sum + item.subtotal, 0));
    const existingCount = await PurchaseReturn.countDocuments({ purchase: purchase._id });
    let seq = existingCount + 1;
    let returnNumber = `${purchase.invoiceNumber}-PRET-${String(seq).padStart(2, '0')}`;
    while (await PurchaseReturn.exists({ returnNumber })) {
      seq += 1;
      returnNumber = `${purchase.invoiceNumber}-PRET-${String(seq).padStart(2, '0')}`;
    }

    const record = await PurchaseReturn.create({
      returnNumber,
      purchase: purchase._id,
      invoiceNumber: purchase.invoiceNumber,
      supplier: purchase.supplier || null,
      supplierName: purchase.supplierName,
      items: returnItems,
      refundAmount,
      reason: String(req.body.reason || '').trim(),
      returnedAt: new Date(),
      createdBy: req.user._id,
    });

    for (const item of returnItems) {
      await applyStockMovement({
        productId: item.product,
        type: 'purchase_return',
        quantity: item.quantity,
        sign: -1,
        reference: returnNumber,
        note: req.body.reason ? String(req.body.reason).trim() : 'Purchase return',
        userId: req.user._id,
      });
    }

    await recordActivity(req, {
      action: 'purchase.return',
      entity: 'PurchaseReturn',
      entityId: record._id,
      description: `Return ${returnNumber} on ${purchase.invoiceNumber}`,
      meta: { refundAmount },
    });

    const populated = await PurchaseReturn.findById(record._id).populate('createdBy', 'name');
    res.status(201).json({ success: true, data: populated });
  } catch (error) {
    next(error);
  }
};

export const listPurchaseReturns = async (req, res, next) => {
  try {
    const { search = '' } = req.query;
    const filter = {};
    if (search) {
      const regex = { $regex: escapeRegex(search), $options: 'i' };
      filter.$or = [{ invoiceNumber: regex }, { returnNumber: regex }, { supplierName: regex }];
    }

    const pageNumber = Math.max(1, Number(req.query.page) || 1);
    const pageSize = Math.min(100, Math.max(1, Number(req.query.limit) || 10));

    const [items, total] = await Promise.all([
      PurchaseReturn.find(filter)
        .sort({ returnedAt: -1 })
        .skip((pageNumber - 1) * pageSize)
        .limit(pageSize)
        .populate('createdBy', 'name'),
      PurchaseReturn.countDocuments(filter),
    ]);

    res.json({
      success: true,
      data: items,
      pagination: {
        page: pageNumber,
        limit: pageSize,
        total,
        pages: Math.max(1, Math.ceil(total / pageSize)),
      },
    });
  } catch (error) {
    next(error);
  }
};
