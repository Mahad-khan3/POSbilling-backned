import Sale from '../models/Sale.js';
import SaleReturn from '../models/SaleReturn.js';
import Purchase from '../models/Purchase.js';
import PurchaseReturn from '../models/PurchaseReturn.js';
import Payment from '../models/Payment.js';
import Expense from '../models/Expense.js';
import Product from '../models/Product.js';
import Customer from '../models/Customer.js';
import Supplier from '../models/Supplier.js';
import { rangeFilter, round2, startOfDay } from '../utils/helpers.js';

const withDate = (match, field, range, from, to) => {
  const dates = rangeFilter(range, from, to);
  if (dates) match[field] = dates;
  return match;
};

const dailySeries = async () => {
  const start = startOfDay();
  start.setDate(start.getDate() - 13);
  const rows = await Sale.aggregate([
    { $match: { status: { $ne: 'cancelled' }, soldAt: { $gte: start } } },
    {
      $group: {
        _id: { $dateToString: { format: '%Y-%m-%d', date: '$soldAt' } },
        total: { $sum: '$total' },
        count: { $sum: 1 },
      },
    },
    { $sort: { _id: 1 } },
  ]);
  const map = new Map(rows.map((row) => [row._id, row]));
  const series = [];
  for (let index = 0; index < 14; index += 1) {
    const day = new Date(start);
    day.setDate(start.getDate() + index);
    const key = day.toISOString().slice(0, 10);
    series.push({
      date: key,
      total: round2(map.get(key)?.total || 0),
      count: map.get(key)?.count || 0,
    });
  }
  return series;
};

const summaryReport = async (range, from, to) => {
  const salesMatch = withDate({ status: { $ne: 'cancelled' } }, 'soldAt', range, from, to);
  const [salesAgg] = await Sale.aggregate([
    { $match: salesMatch },
    {
      $project: {
        total: 1,
        cogs: {
          $sum: {
            $map: {
              input: '$items',
              as: 'item',
              in: { $multiply: ['$$item.unitCost', '$$item.quantity'] },
            },
          },
        },
      },
    },
    { $group: { _id: null, total: { $sum: '$total' }, cogs: { $sum: '$cogs' }, count: { $sum: 1 } } },
  ]);

  const [salesReturns] = await SaleReturn.aggregate([
    { $match: withDate({}, 'returnedAt', range, from, to) },
    { $group: { _id: null, total: { $sum: '$refundAmount' }, count: { $sum: 1 } } },
  ]);

  const [purchases] = await Purchase.aggregate([
    { $match: withDate({ status: { $ne: 'cancelled' } }, 'purchasedAt', range, from, to) },
    { $group: { _id: null, total: { $sum: '$total' }, count: { $sum: 1 } } },
  ]);

  const [purchaseReturns] = await PurchaseReturn.aggregate([
    { $match: withDate({}, 'returnedAt', range, from, to) },
    { $group: { _id: null, total: { $sum: '$refundAmount' }, count: { $sum: 1 } } },
  ]);

  const [expenses] = await Expense.aggregate([
    { $match: withDate({ isDeleted: false }, 'expenseDate', range, from, to) },
    { $group: { _id: null, total: { $sum: '$amount' }, count: { $sum: 1 } } },
  ]);

  const [stock] = await Product.aggregate([
    {
      $group: {
        _id: null,
        products: { $sum: 1 },
        units: { $sum: '$stock' },
        costValue: { $sum: { $multiply: ['$stock', '$costPrice'] } },
        retailValue: { $sum: { $multiply: ['$stock', '$price'] } },
        lowStock: {
          $sum: {
            $cond: [
              { $and: [{ $gt: ['$stock', 0] }, { $lte: ['$stock', '$lowStockThreshold'] }] },
              1,
              0,
            ],
          },
        },
        outOfStock: { $sum: { $cond: [{ $lte: ['$stock', 0] }, 1, 0] } },
      },
    },
  ]);

  const salesTotal = round2(salesAgg?.total || 0);
  const cogs = round2(salesAgg?.cogs || 0);
  const salesReturnTotal = round2(salesReturns?.total || 0);
  const expenseTotal = round2(expenses?.total || 0);
  const grossProfit = round2(salesTotal - cogs - salesReturnTotal);

  return {
    sales: {
      total: salesTotal,
      count: salesAgg?.count || 0,
      cogs,
      returns: salesReturnTotal,
      returnCount: salesReturns?.count || 0,
    },
    purchases: {
      total: round2(purchases?.total || 0),
      count: purchases?.count || 0,
      returns: round2(purchaseReturns?.total || 0),
      returnCount: purchaseReturns?.count || 0,
    },
    expenses: { total: expenseTotal, count: expenses?.count || 0 },
    profit: { revenue: round2(salesTotal - salesReturnTotal), grossProfit, expenses: expenseTotal, netProfit: round2(grossProfit - expenseTotal) },
    stock: {
      products: stock?.products || 0,
      units: stock?.units || 0,
      costValue: round2(stock?.costValue || 0),
      retailValue: round2(stock?.retailValue || 0),
      lowStock: stock?.lowStock || 0,
      outOfStock: stock?.outOfStock || 0,
    },
    daily: await dailySeries(),
  };
};

const salesReport = async (range, from, to) => {
  const match = withDate({ status: { $ne: 'cancelled' } }, 'soldAt', range, from, to);
  const rows = await Sale.find(match)
    .sort({ soldAt: -1 })
    .limit(1000)
    .select(
      'invoiceNumber customerName soldAt subtotal discount tax total paidAmount dueAmount paymentStatus status items'
    );
  const series = await Sale.aggregate([
    { $match: match },
    {
      $group: {
        _id: { $dateToString: { format: '%Y-%m-%d', date: '$soldAt' } },
        total: { $sum: '$total' },
        count: { $sum: 1 },
      },
    },
    { $sort: { _id: -1 } },
    { $limit: 60 },
  ]);
  return {
    rows,
    series: series.map((row) => ({ date: row._id, total: round2(row.total), count: row.count })),
  };
};

const simpleCollection = async (Model, match, field, range, from, to, limit = 1000) =>
  Model.find(withDate(match, field, range, from, to))
    .sort({ [field]: -1 })
    .limit(limit);

const reportHandlers = {
  summary: ({ range, from, to }) => summaryReport(range, from, to),

  sales: async ({ range, from, to }) => salesReport(range, from, to),

  purchases: async ({ range, from, to }) => {
    const rows = await Purchase.find(
      withDate({ status: { $ne: 'cancelled' } }, 'purchasedAt', range, from, to)
    )
      .sort({ purchasedAt: -1 })
      .limit(1000)
      .populate('supplier', 'name');
    return { rows };
  },

  stock: async () => {
    const products = await Product.find().sort({ stock: 1 });
    return {
      rows: products.map((product) => ({
        _id: product._id,
        name: product.name,
        sku: product.sku,
        category: product.category,
        stock: product.stock,
        unit: product.unit,
        lowStockThreshold: product.lowStockThreshold,
        costPrice: product.costPrice,
        price: product.price,
        costValue: round2(product.stock * product.costPrice),
        retailValue: round2(product.stock * product.price),
      })),
    };
  },

  'low-stock': async () => {
    const rows = await Product.find({
      $expr: { $lte: ['$stock', '$lowStockThreshold'] },
    }).sort({ stock: 1 });
    return { rows };
  },

  expenses: async ({ range, from, to }) => {
    const match = withDate({ isDeleted: false }, 'expenseDate', range, from, to);
    const [rows, byCategory] = await Promise.all([
      Expense.find(match).sort({ expenseDate: -1 }).limit(1000),
      Expense.aggregate([
        { $match: match },
        { $group: { _id: '$category', total: { $sum: '$amount' }, count: { $sum: 1 } } },
        { $sort: { total: -1 } },
      ]),
    ]);
    return { rows, byCategory };
  },

  customers: async ({ range, from, to }) => {
    const salesMatch = withDate(
      { customer: { $ne: null }, status: { $ne: 'cancelled' } },
      'soldAt',
      range,
      from,
      to
    );
    const [sales, refunds, names] = await Promise.all([
      Sale.aggregate([
        { $match: salesMatch },
        {
          $group: {
            _id: '$customer',
            total: { $sum: '$total' },
            paid: { $sum: '$paidAmount' },
            due: { $sum: '$dueAmount' },
            count: { $sum: 1 },
            last: { $max: '$soldAt' },
          },
        },
        { $sort: { total: -1 } },
      ]),
      SaleReturn.aggregate([
        { $match: withDate({ customer: { $ne: null } }, 'returnedAt', range, from, to) },
        { $group: { _id: '$customer', refund: { $sum: '$refundAmount' }, count: { $sum: 1 } } },
      ]),
      Customer.find().select('name phone'),
    ]);
    const refundMap = new Map(refunds.map((item) => [String(item._id), item]));
    const nameMap = new Map(names.map((item) => [String(item._id), item]));
    const rows = sales.map((row) => {
      const key = String(row._id);
      return {
        _id: row._id,
        name: nameMap.get(key)?.name || 'Customer',
        phone: nameMap.get(key)?.phone || '',
        total: round2(row.total),
        paid: round2(row.paid),
        due: round2(row.due),
        count: row.count,
        last: row.last,
        refunds: round2(refundMap.get(key)?.refund || 0),
      };
    });
    return { rows };
  },

  suppliers: async ({ range, from, to }) => {
    const purchaseMatch = withDate(
      { supplier: { $ne: null }, status: { $ne: 'cancelled' } },
      'purchasedAt',
      range,
      from,
      to
    );
    const [purchases, returns, payments, names] = await Promise.all([
      Purchase.aggregate([
        { $match: purchaseMatch },
        {
          $group: {
            _id: '$supplier',
            total: { $sum: '$total' },
            paid: { $sum: '$paidAmount' },
            due: { $sum: '$dueAmount' },
            count: { $sum: 1 },
            last: { $max: '$purchasedAt' },
          },
        },
        { $sort: { total: -1 } },
      ]),
      PurchaseReturn.aggregate([
        { $match: withDate({ supplier: { $ne: null } }, 'returnedAt', range, from, to) },
        { $group: { _id: '$supplier', refund: { $sum: '$refundAmount' }, count: { $sum: 1 } } },
      ]),
      Payment.aggregate([
        {
          $match: withDate(
            { partyType: 'supplier', supplier: { $ne: null } },
            'paidAt',
            range,
            from,
            to
          ),
        },
        { $group: { _id: '$supplier', paid: { $sum: '$amount' } } },
      ]),
      Supplier.find().select('name phone'),
    ]);
    const returnMap = new Map(returns.map((item) => [String(item._id), item]));
    const payMap = new Map(payments.map((item) => [String(item._id), item]));
    const nameMap = new Map(names.map((item) => [String(item._id), item]));
    const rows = purchases.map((row) => {
      const key = String(row._id);
      return {
        _id: row._id,
        name: nameMap.get(key)?.name || 'Supplier',
        phone: nameMap.get(key)?.phone || '',
        total: round2(row.total),
        paid: round2(row.paid),
        due: round2(row.due),
        count: row.count,
        last: row.last,
        refunds: round2(returnMap.get(key)?.refund || 0),
        payments: round2(payMap.get(key)?.paid || 0),
      };
    });
    return { rows };
  },

  payments: async ({ range, from, to }) => {
    const match = withDate({}, 'paidAt', range, from, to);
    const [rows, byType] = await Promise.all([
      Payment.find(match).sort({ paidAt: -1 }).limit(1000),
      Payment.aggregate([
        { $match: match },
        { $group: { _id: '$partyType', total: { $sum: '$amount' }, count: { $sum: 1 } } },
      ]),
    ]);
    return { rows, byType };
  },

  returns: async ({ range, from, to }) => {
    const [sales, purchases] = await Promise.all([
      simpleCollection(SaleReturn, {}, 'returnedAt', range, from, to),
      simpleCollection(PurchaseReturn, {}, 'returnedAt', range, from, to),
    ]);
    const rows = [
      ...sales.map((record) => ({
        _id: record._id,
        type: 'customer',
        returnNumber: record.returnNumber,
        invoiceNumber: record.invoiceNumber,
        partyName: record.customerName,
        amount: record.refundAmount,
        date: record.returnedAt,
        reason: record.reason,
        quantity: record.items.reduce((sum, item) => sum + item.quantity, 0),
        restock: record.restock !== false,
      })),
      ...purchases.map((record) => ({
        _id: record._id,
        type: 'supplier',
        returnNumber: record.returnNumber,
        invoiceNumber: record.invoiceNumber,
        partyName: record.supplierName,
        amount: record.refundAmount,
        date: record.returnedAt,
        reason: record.reason,
        quantity: record.items.reduce((sum, item) => sum + item.quantity, 0),
        restock: true,
      })),
    ].sort((a, b) => new Date(b.date) - new Date(a.date));
    return { rows };
  },
};

export const getReport = async (req, res, next) => {
  try {
    const handler = reportHandlers[req.params.type];
    if (!handler) {
      return res.status(404).json({ success: false, message: 'Unknown report type' });
    }
    const { range = '', from = '', to = '' } = req.query;
    const data = await handler({ range, from, to });
    res.json({ success: true, data });
  } catch (error) {
    next(error);
  }
};
