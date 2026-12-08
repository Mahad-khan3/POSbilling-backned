import Sale from '../models/Sale.js';
import SaleReturn from '../models/SaleReturn.js';
import Product from '../models/Product.js';
import Customer from '../models/Customer.js';
import Worker from '../models/Worker.js';
import Payment from '../models/Payment.js';
import { applyStockMovement } from '../services/stockService.js';
import { nextDocumentNumber } from '../services/numberService.js';
import { getSettings } from '../services/settingsService.js';
import { recordActivity } from '../services/activityService.js';

const PAYMENT_METHODS = ['cash', 'bank_transfer', 'card', 'online', 'mobile_wallet', 'credit'];

const round2 = (value) => Math.round((Number(value) + Number.EPSILON) * 100) / 100;
const escapeRegex = (value) => String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const startOfToday = () => {
  const date = new Date();
  date.setHours(0, 0, 0, 0);
  return date;
};

const startOfMonth = () => {
  const date = new Date();
  date.setDate(1);
  date.setHours(0, 0, 0, 0);
  return date;
};

const paymentStatusFor = (total, paid) => {
  if (paid >= total) return 'paid';
  if (paid > 0) return 'partial';
  return 'unpaid';
};

const generateInvoiceNumber = async () => nextDocumentNumber('sale');

const returnedQuantities = async (saleId) => {
  const returns = await SaleReturn.find({ sale: saleId }).select('items');
  const map = {};
  for (const record of returns) {
    for (const item of record.items) {
      const key = String(item.product);
      map[key] = (map[key] || 0) + item.quantity;
    }
  }
  return map;
};

export const createSale = async (req, res, next) => {
  try {
    const payload = req.body || {};
    const rawItems = Array.isArray(payload.items) ? payload.items : [];
    if (rawItems.length === 0) {
      return res.status(400).json({ success: false, message: 'Cart is empty' });
    }

    const quantities = new Map();
    for (const item of rawItems) {
      const productId = String(item.productId || item.product || '');
      const quantity = Number(item.quantity);
      if (!productId) {
        return res.status(400).json({ success: false, message: 'Invalid product in cart' });
      }
      if (!Number.isFinite(quantity) || quantity <= 0) {
        return res.status(400).json({ success: false, message: 'Invalid quantity in cart' });
      }
      quantities.set(productId, (quantities.get(productId) || 0) + Math.floor(quantity));
    }

    const products = await Product.find({ _id: { $in: [...quantities.keys()] } });
    const productMap = new Map(products.map((product) => [String(product._id), product]));

    const lines = [];
    for (const [productId, quantity] of quantities.entries()) {
      const product = productMap.get(productId);
      if (!product || product.isActive === false) {
        return res.status(400).json({ success: false, message: 'Product not available' });
      }
      if (product.stock < quantity) {
        return res.status(400).json({
          success: false,
          message: `Only ${product.stock} ${product.unit || 'units'} of ${product.name} available`,
        });
      }
      const unitPrice = round2(product.price);
      lines.push({
        product: product._id,
        name: product.name,
        sku: product.sku || '',
        quantity,
        unitPrice,
        unitCost: round2(product.costPrice),
        subtotal: round2(unitPrice * quantity),
      });
    }

    const subtotal = round2(lines.reduce((sum, line) => sum + line.subtotal, 0));
    const discountType = payload.discountType === 'percent' ? 'percent' : 'fixed';
    const discountValue = Math.max(0, Number(payload.discountValue) || 0);
    let discount = discountType === 'percent' ? round2((subtotal * discountValue) / 100) : round2(discountValue);
    discount = Math.min(discount, subtotal);

    const settings = await getSettings();
    const defaultTax = settings.taxEnabled ? Number(settings.taxRate) || 0 : 0;
    const taxRate = Math.max(
      0,
      Math.min(100, payload.taxRate === undefined ? defaultTax : Number(payload.taxRate) || 0)
    );
    const taxable = round2(subtotal - discount);
    const tax = round2((taxable * taxRate) / 100);
    const total = round2(taxable + tax);

    const paymentMethod = PAYMENT_METHODS.includes(payload.paymentMethod)
      ? payload.paymentMethod
      : 'cash';
    let paidAmount = Math.max(0, Number(payload.paidAmount) || 0);
    paidAmount = Math.min(round2(paidAmount), total);
    const dueAmount = round2(Math.max(0, total - paidAmount));
    const paymentStatus = paymentStatusFor(total, paidAmount);

    let customer = null;
    let customerName = String(payload.customerName || '').trim() || 'Walk-in Customer';
    if (payload.customerId) {
      customer = await Customer.findById(payload.customerId);
      if (!customer) {
        return res.status(400).json({ success: false, message: 'Selected customer not found' });
      }
      customerName = customer.name;
    }

    let worker = null;
    let workerName = '';
    if (payload.workerId) {
      worker = await Worker.findById(payload.workerId);
      if (!worker || worker.isActive === false) {
        return res.status(400).json({ success: false, message: 'Selected salesman not found' });
      }
      workerName = worker.name;
    }

    const invoiceNumber = await generateInvoiceNumber();
    const sale = await Sale.create({
      invoiceNumber,
      customer: customer ? customer._id : null,
      customerName,
      worker: worker ? worker._id : null,
      workerName,
      items: lines,
      subtotal,
      discountType,
      discount,
      taxRate,
      tax,
      total,
      paymentMethod,
      paidAmount,
      dueAmount,
      paymentStatus,
      status: 'completed',
      note: String(payload.note || '').trim(),
      soldAt: new Date(),
      createdBy: req.user._id,
    });

    const applied = [];
    try {
      for (const line of lines) {
        const result = await applyStockMovement({
          productId: line.product,
          type: 'sale',
          quantity: line.quantity,
          sign: -1,
          reference: invoiceNumber,
          note: `Sale #${invoiceNumber}`,
          userId: req.user._id,
        });
        if (result.error) {
          throw new Error(`Stock update failed for ${line.name}`);
        }
        applied.push(line);
      }
    } catch (error) {
      for (const line of applied) {
        await applyStockMovement({
          productId: line.product,
          type: 'return',
          quantity: line.quantity,
          sign: 1,
          reference: `${invoiceNumber}-RB`,
          note: 'Sale rollback',
          userId: req.user._id,
        });
      }
      await sale.deleteOne();
      return res.status(400).json({ success: false, message: error.message });
    }

    const populated = await Sale.findById(sale._id)
      .populate('createdBy', 'name')
      .populate('worker', 'name designation')
      .populate('customer', 'name phone email');

    if (paidAmount > 0) {
      await Payment.create({
        partyType: 'customer',
        customer: sale.customer || null,
        partyName: customerName,
        amount: paidAmount,
        method: paymentMethod,
        note: `Payment for ${invoiceNumber}`,
        allocations: [{ document: sale._id, documentNumber: invoiceNumber, amount: paidAmount }],
        createdBy: req.user._id,
      });
    }

    await recordActivity(req, {
      action: 'sale.create',
      entity: 'Sale',
      entityId: sale._id,
      description: `Invoice ${invoiceNumber} saved for ${customerName}`,
      meta: { total: sale.total, paymentStatus: sale.paymentStatus },
    });

    res.status(201).json({ success: true, data: populated });
  } catch (error) {
    next(error);
  }
};

export const listSales = async (req, res, next) => {
  try {
    const { status = '', paymentStatus = '', range = '', search = '', from = '', to = '', worker = '' } = req.query;
    const filter = {};

    if (status && status !== 'all') filter.status = status;
    if (paymentStatus && paymentStatus !== 'all') filter.paymentStatus = paymentStatus;
    if (worker && worker !== 'all') filter.worker = worker;

    if (range === 'today') filter.soldAt = { $gte: startOfToday() };
    else if (range === 'month') filter.soldAt = { $gte: startOfMonth() };
    else if (range === 'custom' && (from || to)) {
      filter.soldAt = {};
      if (from) filter.soldAt.$gte = new Date(from);
      if (to) {
        const end = new Date(to);
        end.setHours(23, 59, 59, 999);
        filter.soldAt.$lte = end;
      }
    }

    if (search) {
      const regex = { $regex: escapeRegex(search), $options: 'i' };
      filter.$or = [{ invoiceNumber: regex }, { customerName: regex }, { workerName: regex }];
    }

    const pageNumber = Math.max(1, Number(req.query.page) || 1);
    const pageSize = Math.min(100, Math.max(1, Number(req.query.limit) || 10));

    const [items, total] = await Promise.all([
      Sale.find(filter)
        .sort({ soldAt: -1, createdAt: -1 })
        .skip((pageNumber - 1) * pageSize)
        .limit(pageSize)
        .populate('customer', 'name phone')
        .populate('worker', 'name designation'),
      Sale.countDocuments(filter),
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

export const getSalesSummary = async (req, res, next) => {
  try {
    const [result] = await Sale.aggregate([
      {
        $facet: {
          all: [
            { $match: { status: 'completed' } },
            { $group: { _id: null, total: { $sum: '$total' }, count: { $sum: 1 } } },
          ],
          today: [
            { $match: { status: 'completed', soldAt: { $gte: startOfToday() } } },
            { $group: { _id: null, total: { $sum: '$total' }, count: { $sum: 1 } } },
          ],
          month: [
            { $match: { status: 'completed', soldAt: { $gte: startOfMonth() } } },
            { $group: { _id: null, total: { $sum: '$total' }, count: { $sum: 1 } } },
          ],
          payments: [
            { $match: { status: 'completed' } },
            {
              $group: {
                _id: '$paymentStatus',
                count: { $sum: 1 },
                due: { $sum: '$dueAmount' },
              },
            },
          ],
          cancelled: [{ $match: { status: 'cancelled' } }, { $count: 'count' }],
        },
      },
    ]);

    const pick = (facet) => facet[0] || { total: 0, count: 0 };
    const payments = { paid: { count: 0, due: 0 }, partial: { count: 0, due: 0 }, unpaid: { count: 0, due: 0 } };
    for (const entry of result.payments) {
      payments[entry._id] = { count: entry.count, due: round2(entry.due) };
    }

    const dueAmount = round2(payments.partial.due + payments.unpaid.due);
    const dueCount = payments.partial.count + payments.unpaid.count;

    res.json({
      success: true,
      data: {
        today: pick(result.today),
        month: pick(result.month),
        all: pick(result.all),
        payments,
        due: { amount: dueAmount, count: dueCount },
        cancelled: result.cancelled[0]?.count || 0,
      },
    });
  } catch (error) {
    next(error);
  }
};

export const getSale = async (req, res, next) => {
  try {
    const sale = await Sale.findById(req.params.id)
      .populate('createdBy', 'name')
      .populate('worker', 'name designation')
      .populate('customer', 'name phone email address');
    if (!sale) {
      return res.status(404).json({ success: false, message: 'Sale not found' });
    }

    const returns = await SaleReturn.find({ sale: sale._id })
      .sort({ createdAt: -1 })
      .populate('createdBy', 'name');

    const returnedMap = {};
    for (const record of returns) {
      for (const item of record.items) {
        const key = String(item.product);
        returnedMap[key] = (returnedMap[key] || 0) + item.quantity;
      }
    }

    const returnable = sale.items
      .map((item) => {
        const already = returnedMap[String(item.product)] || 0;
        return {
          product: item.product,
          name: item.name,
          quantity: item.quantity,
          unitPrice: item.unitPrice,
          returned: already,
          remaining: item.quantity - already,
        };
      })
      .filter((item) => item.remaining > 0);

    res.json({ success: true, data: { sale, returns, returnable } });
  } catch (error) {
    next(error);
  }
};

export const cancelSale = async (req, res, next) => {
  try {
    const sale = await Sale.findById(req.params.id);
    if (!sale) {
      return res.status(404).json({ success: false, message: 'Sale not found' });
    }
    if (sale.status === 'cancelled') {
      return res.status(400).json({ success: false, message: 'Sale is already cancelled' });
    }

    const returnedMap = await returnedQuantities(sale._id);
    for (const item of sale.items) {
      const remaining = item.quantity - (returnedMap[String(item.product)] || 0);
      if (remaining > 0) {
        await applyStockMovement({
          productId: item.product,
          type: 'return',
          quantity: remaining,
          sign: 1,
          reference: sale.invoiceNumber,
          note: 'Sale cancelled',
          userId: req.user._id,
        });
      }
    }

    sale.status = 'cancelled';
    sale.cancelledAt = new Date();
    sale.cancelledBy = req.user._id;
    await sale.save();

    await recordActivity(req, {
      action: 'sale.cancel',
      entity: 'Sale',
      entityId: sale._id,
      description: `Sale ${sale.invoiceNumber} cancelled and stock restored`,
      meta: { total: sale.total },
    });

    res.json({ success: true, data: sale });
  } catch (error) {
    next(error);
  }
};

export const createReturn = async (req, res, next) => {
  try {
    const sale = await Sale.findById(req.params.id);
    if (!sale) {
      return res.status(404).json({ success: false, message: 'Sale not found' });
    }
    if (sale.status === 'cancelled') {
      return res.status(400).json({ success: false, message: 'Cannot return a cancelled sale' });
    }

    const requests = Array.isArray(req.body.items) ? req.body.items : [];
    if (requests.length === 0) {
      return res.status(400).json({ success: false, message: 'Select items to return' });
    }

    const returnedMap = await returnedQuantities(sale._id);
    const saleItems = new Map(sale.items.map((item) => [String(item.product), item]));

    const returnItems = [];
    for (const request of requests) {
      const key = String(request.productId || request.product || '');
      const quantity = Math.floor(Number(request.quantity) || 0);
      const saleItem = saleItems.get(key);
      if (!saleItem) {
        return res.status(400).json({ success: false, message: 'Return item is not part of this sale' });
      }
      const remaining = saleItem.quantity - (returnedMap[key] || 0);
      if (quantity <= 0 || quantity > remaining) {
        return res.status(400).json({
          success: false,
          message: `Invalid return quantity for ${saleItem.name}`,
        });
      }
      returnItems.push({
        product: saleItem.product,
        name: saleItem.name,
        quantity,
        unitPrice: saleItem.unitPrice,
        subtotal: round2(saleItem.unitPrice * quantity),
      });
    }

    const restock = req.body.restock !== false;
    const refundAmount = round2(returnItems.reduce((sum, item) => sum + item.subtotal, 0));
    const existingCount = await SaleReturn.countDocuments({ sale: sale._id });
    let seq = existingCount + 1;
    let returnNumber = `${sale.invoiceNumber}-RET-${String(seq).padStart(2, '0')}`;
    while (await SaleReturn.exists({ returnNumber })) {
      seq += 1;
      returnNumber = `${sale.invoiceNumber}-RET-${String(seq).padStart(2, '0')}`;
    }

    const record = await SaleReturn.create({
      returnNumber,
      sale: sale._id,
      customer: sale.customer || null,
      invoiceNumber: sale.invoiceNumber,
      customerName: sale.customerName,
      items: returnItems,
      refundAmount,
      restock,
      reason: String(req.body.reason || '').trim(),
      returnedAt: new Date(),
      createdBy: req.user._id,
    });

    if (restock) {
      for (const item of returnItems) {
        await applyStockMovement({
          productId: item.product,
          type: 'return',
          quantity: item.quantity,
          sign: 1,
          reference: returnNumber,
          note: req.body.reason ? String(req.body.reason).trim() : 'Sales return',
          userId: req.user._id,
        });
      }
    }

    const populated = await SaleReturn.findById(record._id).populate('createdBy', 'name');

    await recordActivity(req, {
      action: 'sale.return',
      entity: 'SaleReturn',
      entityId: record._id,
      description: `Return ${returnNumber} for ${sale.invoiceNumber} (${restock ? 'restocked' : 'damaged'})`,
      meta: { refundAmount, restock },
    });

    res.status(201).json({ success: true, data: populated });
  } catch (error) {
    next(error);
  }
};

export const listReturns = async (req, res, next) => {
  try {
    const { search = '' } = req.query;
    const filter = {};
    if (search) {
      const regex = { $regex: escapeRegex(search), $options: 'i' };
      filter.$or = [{ invoiceNumber: regex }, { returnNumber: regex }, { customerName: regex }];
    }

    const pageNumber = Math.max(1, Number(req.query.page) || 1);
    const pageSize = Math.min(100, Math.max(1, Number(req.query.limit) || 10));

    const [items, total] = await Promise.all([
      SaleReturn.find(filter)
        .sort({ returnedAt: -1 })
        .skip((pageNumber - 1) * pageSize)
        .limit(pageSize)
        .populate('createdBy', 'name'),
      SaleReturn.countDocuments(filter),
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

export const recordPayment = async (req, res, next) => {
  try {
    const sale = await Sale.findById(req.params.id);
    if (!sale) {
      return res.status(404).json({ success: false, message: 'Sale not found' });
    }
    if (sale.status === 'cancelled') {
      return res.status(400).json({ success: false, message: 'Cannot pay a cancelled sale' });
    }
    if (sale.dueAmount <= 0) {
      return res.status(400).json({ success: false, message: 'This invoice is already fully paid' });
    }

    let amount = round2(Number(req.body.amount) || 0);
    if (amount <= 0) {
      return res.status(400).json({ success: false, message: 'Enter a valid payment amount' });
    }
    amount = Math.min(amount, sale.dueAmount);

    sale.paidAmount = round2(sale.paidAmount + amount);
    sale.dueAmount = round2(Math.max(0, sale.total - sale.paidAmount));
    sale.paymentStatus = paymentStatusFor(sale.total, sale.paidAmount);
    await sale.save();

    await Payment.create({
      partyType: 'customer',
      customer: sale.customer || null,
      partyName: sale.customerName,
      amount,
      method: sale.paymentMethod,
      note: `Payment for ${sale.invoiceNumber}`,
      allocations: [{ document: sale._id, documentNumber: sale.invoiceNumber, amount }],
      createdBy: req.user._id,
    });

    await recordActivity(req, {
      action: 'sale.payment',
      entity: 'Sale',
      entityId: sale._id,
      description: `Payment of ${amount} recorded on ${sale.invoiceNumber}`,
      meta: { amount, paymentStatus: sale.paymentStatus },
    });

    res.json({ success: true, data: sale });
  } catch (error) {
    next(error);
  }
};
