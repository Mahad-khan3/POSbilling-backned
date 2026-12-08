import Supplier from '../models/Supplier.js';
import Purchase from '../models/Purchase.js';
import PurchaseReturn from '../models/PurchaseReturn.js';
import Payment from '../models/Payment.js';
import { recordActivity } from '../services/activityService.js';
import { escapeRegex, paymentStatusFor, round2 } from '../utils/helpers.js';

const enrich = async (suppliers) => {
  if (suppliers.length === 0) return [];
  const ids = suppliers.map((supplier) => supplier._id);

  const [purchaseStats, returnStats, paymentStats] = await Promise.all([
    Purchase.aggregate([
      { $match: { supplier: { $in: ids }, status: { $ne: 'cancelled' } } },
      {
        $group: {
          _id: '$supplier',
          count: { $sum: 1 },
          total: { $sum: '$total' },
          due: { $sum: '$dueAmount' },
          lastPurchase: { $max: '$purchasedAt' },
        },
      },
    ]),
    PurchaseReturn.aggregate([
      { $match: { supplier: { $in: ids } } },
      { $group: { _id: '$supplier', count: { $sum: 1 }, refund: { $sum: '$refundAmount' } } },
    ]),
    Payment.aggregate([
      { $match: { partyType: 'supplier', supplier: { $in: ids } } },
      {
        $group: {
          _id: '$supplier',
          count: { $sum: 1 },
          paid: { $sum: '$amount' },
          lastPayment: { $max: '$paidAt' },
        },
      },
    ]),
  ]);

  const purchaseMap = new Map(purchaseStats.map((item) => [String(item._id), item]));
  const returnMap = new Map(returnStats.map((item) => [String(item._id), item]));
  const paymentMap = new Map(paymentStats.map((item) => [String(item._id), item]));

  return suppliers.map((supplier) => {
    const key = String(supplier._id);
    const purchases = purchaseMap.get(key) || {};
    const returns = returnMap.get(key) || {};
    const payments = paymentMap.get(key) || {};
    return {
      ...supplier,
      purchaseCount: purchases.count || 0,
      totalPurchases: round2(purchases.total || 0),
      outstanding: round2(purchases.due || 0),
      returnCount: returns.count || 0,
      totalReturns: round2(returns.refund || 0),
      paymentCount: payments.count || 0,
      totalPaid: round2(payments.paid || 0),
      lastPurchase: purchases.lastPurchase || null,
      lastPayment: payments.lastPayment || null,
    };
  });
};

export const listSuppliers = async (req, res, next) => {
  try {
    const { search = '', status = 'all' } = req.query;
    const filter = {};
    if (status === 'active') filter.isActive = true;
    else if (status === 'inactive') filter.isActive = false;
    if (search) {
      const regex = { $regex: escapeRegex(search), $options: 'i' };
      filter.$or = [{ name: regex }, { phone: regex }, { email: regex }, { contactPerson: regex }];
    }

    const pageNumber = Math.max(1, Number(req.query.page) || 1);
    const pageSize = Math.min(100, Math.max(1, Number(req.query.limit) || 20));

    const [suppliers, total] = await Promise.all([
      Supplier.find(filter)
        .sort({ name: 1 })
        .skip((pageNumber - 1) * pageSize)
        .limit(pageSize)
        .lean(),
      Supplier.countDocuments(filter),
    ]);

    res.json({
      success: true,
      data: await enrich(suppliers),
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

export const createSupplier = async (req, res, next) => {
  try {
    const { name = '', contactPerson = '', phone = '', email = '', address = '', openingBalance = 0, notes = '' } = req.body || {};
    if (!String(name).trim()) {
      return res.status(400).json({ success: false, message: 'Supplier name is required' });
    }
    const supplier = await Supplier.create({
      name: String(name).trim(),
      contactPerson: String(contactPerson).trim(),
      phone: String(phone).trim(),
      email: String(email).trim().toLowerCase(),
      address: String(address).trim(),
      openingBalance: Number(openingBalance) || 0,
      notes: String(notes).trim(),
    });
    await recordActivity(req, {
      action: 'supplier.create',
      entity: 'Supplier',
      entityId: supplier._id,
      description: `Supplier ${supplier.name} created`,
    });
    res.status(201).json({ success: true, data: supplier });
  } catch (error) {
    next(error);
  }
};

export const updateSupplier = async (req, res, next) => {
  try {
    const supplier = await Supplier.findById(req.params.id);
    if (!supplier) {
      return res.status(404).json({ success: false, message: 'Supplier not found' });
    }
    const fields = ['name', 'contactPerson', 'phone', 'email', 'address', 'notes'];
    for (const field of fields) {
      if (req.body[field] !== undefined) supplier[field] = String(req.body[field]).trim();
    }
    if (req.body.openingBalance !== undefined) {
      supplier.openingBalance = Number(req.body.openingBalance) || 0;
    }
    if (req.body.isActive !== undefined) supplier.isActive = Boolean(req.body.isActive);
    if (!supplier.name) {
      return res.status(400).json({ success: false, message: 'Supplier name is required' });
    }
    await supplier.save();
    await recordActivity(req, {
      action: 'supplier.update',
      entity: 'Supplier',
      entityId: supplier._id,
      description: `Supplier ${supplier.name} updated`,
    });
    res.json({ success: true, data: supplier });
  } catch (error) {
    next(error);
  }
};

export const deleteSupplier = async (req, res, next) => {
  try {
    const supplier = await Supplier.findById(req.params.id);
    if (!supplier) {
      return res.status(404).json({ success: false, message: 'Supplier not found' });
    }
    supplier.isActive = false;
    await supplier.save();
    await recordActivity(req, {
      action: 'supplier.delete',
      entity: 'Supplier',
      entityId: supplier._id,
      description: `Supplier ${supplier.name} archived`,
    });
    res.json({ success: true, data: supplier });
  } catch (error) {
    next(error);
  }
};

export const getSupplier = async (req, res, next) => {
  try {
    const supplier = await Supplier.findById(req.params.id);
    if (!supplier) {
      return res.status(404).json({ success: false, message: 'Supplier not found' });
    }

    const [purchases, returns, payments] = await Promise.all([
      Purchase.find({ supplier: supplier._id }).sort({ purchasedAt: -1 }),
      PurchaseReturn.find({ supplier: supplier._id }).sort({ returnedAt: -1 }),
      Payment.find({ partyType: 'supplier', supplier: supplier._id }).sort({ paidAt: -1 }),
    ]);

    const entries = [];
    if (supplier.openingBalance) {
      entries.push({
        date: supplier.createdAt,
        type: 'opening',
        reference: 'Opening',
        description: 'Opening balance',
        debit: 0,
        credit: round2(Math.max(0, supplier.openingBalance)),
        debitAmount: 0,
        creditAmount: round2(Math.max(0, supplier.openingBalance)),
      });
    }
    for (const purchase of purchases) {
      if (purchase.status === 'cancelled') continue;
      entries.push({
        date: purchase.purchasedAt,
        type: 'purchase',
        reference: purchase.invoiceNumber,
        description: `Purchase (${purchase.status})`,
        debit: 0,
        credit: round2(purchase.total),
        debitAmount: 0,
        creditAmount: round2(purchase.total),
      });
    }
    for (const record of returns) {
      entries.push({
        date: record.returnedAt,
        type: 'return',
        reference: record.returnNumber,
        description: record.reason || 'Purchase return',
        debit: round2(record.refundAmount),
        credit: 0,
        debitAmount: round2(record.refundAmount),
        creditAmount: 0,
      });
    }
    for (const payment of payments) {
      entries.push({
        date: payment.paidAt,
        type: 'payment',
        reference: payment.method,
        description: payment.note || 'Payment to supplier',
        debit: round2(payment.amount),
        credit: 0,
        debitAmount: round2(payment.amount),
        creditAmount: 0,
      });
    }

    entries.sort((a, b) => new Date(a.date) - new Date(b.date));
    let balance = 0;
    const ledger = entries.map((entry) => {
      balance = round2(balance + entry.credit - entry.debit);
      return { ...entry, balance };
    });

    const outstanding = round2(purchases.reduce((sum, purchase) => {
      if (purchase.status === 'cancelled') return sum;
      return sum + purchase.dueAmount;
    }, 0));

    res.json({
      success: true,
      data: {
        supplier,
        purchases,
        returns,
        payments,
        ledger,
        summary: {
          openingBalance: round2(supplier.openingBalance || 0),
          totalPurchases: round2(purchases.reduce((sum, p) => (p.status === 'cancelled' ? sum : sum + p.total), 0)),
          totalPaid: round2(payments.reduce((sum, p) => sum + p.amount, 0)),
          totalReturns: round2(returns.reduce((sum, r) => sum + r.refundAmount, 0)),
          outstanding,
          balance,
          pendingPurchases: purchases.filter((p) => p.status !== 'cancelled' && p.dueAmount > 0).length,
        },
      },
    });
  } catch (error) {
    next(error);
  }
};

export const paySupplier = async (req, res, next) => {
  try {
    const supplier = await Supplier.findById(req.params.id);
    if (!supplier) {
      return res.status(404).json({ success: false, message: 'Supplier not found' });
    }

    let amount = round2(Number(req.body.amount) || 0);
    if (amount <= 0) {
      return res.status(400).json({ success: false, message: 'Enter a valid payment amount' });
    }

    const method = ['cash', 'bank_transfer', 'card', 'online', 'mobile_wallet'].includes(req.body.method)
      ? req.body.method
      : 'cash';

    const purchases = await Purchase.find({
      supplier: supplier._id,
      status: { $ne: 'cancelled' },
      dueAmount: { $gt: 0 },
    }).sort({ purchasedAt: 1 });

    const totalDue = round2(purchases.reduce((sum, purchase) => sum + purchase.dueAmount, 0));
    if (totalDue <= 0) {
      return res.status(400).json({ success: false, message: 'No pending payments for this supplier' });
    }
    amount = Math.min(amount, totalDue);

    const allocations = [];
    let remaining = amount;
    for (const purchase of purchases) {
      if (remaining <= 0) break;
      const applied = Math.min(remaining, purchase.dueAmount);
      purchase.paidAmount = round2(purchase.paidAmount + applied);
      purchase.dueAmount = round2(Math.max(0, purchase.total - purchase.paidAmount));
      purchase.paymentStatus = paymentStatusFor(purchase.total, purchase.paidAmount);
      await purchase.save();
      allocations.push({
        document: purchase._id,
        documentNumber: purchase.invoiceNumber,
        amount: round2(applied),
      });
      remaining = round2(remaining - applied);
    }

    const payment = await Payment.create({
      partyType: 'supplier',
      supplier: supplier._id,
      partyName: supplier.name,
      amount,
      method,
      note: String(req.body.note || '').trim() || 'Supplier payment',
      allocations,
      createdBy: req.user._id,
    });

    await recordActivity(req, {
      action: 'supplier.payment',
      entity: 'Supplier',
      entityId: supplier._id,
      description: `Payment of ${amount} to ${supplier.name}`,
      meta: { amount, method },
    });

    res.status(201).json({ success: true, data: payment });
  } catch (error) {
    next(error);
  }
};
