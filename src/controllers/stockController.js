import mongoose from 'mongoose';
import Product from '../models/Product.js';
import StockHistory from '../models/StockHistory.js';
import Sale from '../models/Sale.js';
import SaleReturn from '../models/SaleReturn.js';
import Purchase from '../models/Purchase.js';
import PurchaseReturn from '../models/PurchaseReturn.js';
import { applyStockMovement } from '../services/stockService.js';
import { escapeRegex, rangeFilter, round2 } from '../utils/helpers.js';

const MOVEMENTS = {
  in: { ledgerType: 'stock_in', sign: 1, prefix: 'IN', label: 'Stock in' },
  increase: { ledgerType: 'stock_in', sign: 1, prefix: 'IN', label: 'Stock in' },
  out: { ledgerType: 'stock_out', sign: -1, prefix: 'OUT', label: 'Stock out' },
  decrease: { ledgerType: 'stock_out', sign: -1, prefix: 'OUT', label: 'Stock out' },
  adjustment: { ledgerType: 'adjustment', sign: 0, prefix: 'ADJ', label: 'Stock adjustment' },
  damaged: { ledgerType: 'damaged', sign: -1, prefix: 'DMG', label: 'Damaged stock' },
  lost: { ledgerType: 'lost', sign: -1, prefix: 'LST', label: 'Lost stock' },
};

const serializeAlertProduct = (product) => ({
  id: product._id,
  name: product.name,
  sku: product.sku,
  category: product.category || '',
  stock: product.stock,
  threshold: product.lowStockThreshold,
  unit: product.unit || 'Pieces',
});

export const listStockHistory = async (req, res, next) => {
  try {
    const { product = '', type = '', search = '' } = req.query;
    const filter = {};

    if (product) filter.product = product;
    if (type) filter.type = type;
    if (search) filter.productName = { $regex: escapeRegex(search), $options: 'i' };

    const pageNumber = Math.max(1, Number(req.query.page) || 1);
    const pageSize = Math.min(100, Math.max(1, Number(req.query.limit) || 20));

    const [items, total] = await Promise.all([
      StockHistory.find(filter)
        .sort({ createdAt: -1 })
        .skip((pageNumber - 1) * pageSize)
        .limit(pageSize)
        .populate('product', 'name sku image'),
      StockHistory.countDocuments(filter),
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

export const adjustStock = async (req, res, next) => {
  try {
    const { productId, quantity } = req.body;
    const requestedType = String(req.body.type || 'in').toLowerCase();
    const movement = MOVEMENTS[requestedType];

    if (!movement) {
      return res.status(400).json({ success: false, message: 'Invalid movement type' });
    }
    if (!mongoose.isValidObjectId(productId)) {
      return res.status(400).json({ success: false, message: 'Valid product is required' });
    }

    const amount = Math.abs(Number(quantity));
    if (!Number.isFinite(amount) || amount <= 0) {
      return res.status(400).json({ success: false, message: 'Quantity must be greater than zero' });
    }

    const sign =
      requestedType === 'adjustment'
        ? String(req.body.direction || 'increase').toLowerCase() === 'decrease'
          ? -1
          : 1
        : movement.sign;

    const reason = String(req.body.reason || '').trim();
    const reference =
      String(req.body.reference || '').trim() || `${movement.prefix}-${Date.now()}`;

    const result = await applyStockMovement({
      productId,
      type: movement.ledgerType,
      quantity: amount,
      sign,
      reference,
      note: reason || movement.label,
      userId: req.user._id,
    });

    if (result.error === 'not_found') {
      return res.status(404).json({ success: false, message: 'Product not found' });
    }
    if (result.error === 'insufficient') {
      return res.status(400).json({
        success: false,
        message: `Insufficient stock. Available: ${result.available}`,
      });
    }
    if (result.error) {
      return res.status(400).json({ success: false, message: 'Invalid stock movement' });
    }

    res.json({
      success: true,
      message: 'Stock movement recorded',
      data: { product: result.product, entry: result.entry },
    });
  } catch (error) {
    next(error);
  }
};

export const getStockValuation = async (req, res, next) => {
  try {
    const { search = '', category = '' } = req.query;
    const filter = { isActive: true };

    if (search) {
      const regex = { $regex: escapeRegex(search), $options: 'i' };
      filter.$or = [{ name: regex }, { sku: regex }];
    }
    if (category) filter.category = category;

    const products = await Product.find(filter).sort({ name: 1 });

    const items = products.map((product) => {
      const costValue = product.stock * product.costPrice;
      const retailValue = product.stock * product.price;
      return {
        id: product._id,
        name: product.name,
        sku: product.sku,
        category: product.category || '',
        unit: product.unit || 'Pieces',
        stock: product.stock,
        costPrice: product.costPrice,
        price: product.price,
        costValue,
        retailValue,
        potentialProfit: retailValue - costValue,
      };
    });

    const summary = items.reduce(
      (accumulator, item) => {
        accumulator.products += 1;
        accumulator.units += item.stock;
        accumulator.costValue += item.costValue;
        accumulator.retailValue += item.retailValue;
        accumulator.potentialProfit += item.potentialProfit;
        return accumulator;
      },
      { products: 0, units: 0, costValue: 0, retailValue: 0, potentialProfit: 0 }
    );

    res.json({ success: true, data: { summary, items } });
  } catch (error) {
    next(error);
  }
};

export const getStockAlerts = async (req, res, next) => {
  try {
    const products = await Product.find({ isActive: true }).sort({ stock: 1 });

    const lowStock = products
      .filter((product) => product.stock > 0 && product.stock <= product.lowStockThreshold)
      .map(serializeAlertProduct);

    const outOfStock = products
      .filter((product) => product.stock <= 0)
      .map(serializeAlertProduct);

    res.json({
      success: true,
      data: {
        lowStock,
        outOfStock,
        counts: { low: lowStock.length, out: outOfStock.length },
      },
    });
  } catch (error) {
    next(error);
  }
};

const pageParams = (req, defaultLimit = 20) => {
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(req.query.limit) || defaultLimit));
  return { page, limit, skip: (page - 1) * limit };
};

const paginationFor = (page, limit, total) => ({
  page,
  limit,
  total,
  pages: Math.max(1, Math.ceil(total / limit)),
});

const STOCK_SORTS = {
  newest: { createdAt: -1 },
  name: { name: 1 },
  'stock-high': { stock: -1, name: 1 },
  'stock-low': { stock: 1, name: 1 },
};

const lowStockExpr = {
  $and: [{ $gt: ['$stock', 0] }, { $lte: ['$stock', '$lowStockThreshold'] }],
};

export const listStockProducts = async (req, res, next) => {
  try {
    const { search = '', category = '', brand = '', status = '', sort = 'newest', isActive = 'true' } =
      req.query;
    const filter = {};

    if (search) {
      const regex = { $regex: escapeRegex(search), $options: 'i' };
      filter.$or = [{ name: regex }, { sku: regex }, { barcode: regex }];
    }
    if (category) filter.category = category;
    if (brand) filter.brand = brand;

    if (status === 'low') {
      filter.$expr = lowStockExpr;
    } else if (status === 'out') {
      filter.stock = { $lte: 0 };
    } else if (status === 'in') {
      filter.$expr = { $gt: ['$stock', '$lowStockThreshold'] };
    }

    if (isActive === 'true') filter.isActive = true;
    else if (isActive === 'false') filter.isActive = false;

    const { page, limit, skip } = pageParams(req, 12);
    const sortSpec = STOCK_SORTS[sort] || STOCK_SORTS.newest;

    const [products, total, countRows] = await Promise.all([
      Product.find(filter).sort(sortSpec).skip(skip).limit(limit).lean(),
      Product.countDocuments(filter),
      Product.aggregate([
        { $match: { isActive: true } },
        {
          $group: {
            _id: null,
            total: { $sum: 1 },
            in: { $sum: { $cond: [{ $gt: ['$stock', '$lowStockThreshold'] }, 1, 0] } },
            low: { $sum: { $cond: [lowStockExpr, 1, 0] } },
            out: { $sum: { $cond: [{ $lte: ['$stock', 0] }, 1, 0] } },
          },
        },
      ]),
    ]);

    res.json({
      success: true,
      data: products,
      pagination: paginationFor(page, limit, total),
      counts: countRows[0] || { total: 0, in: 0, low: 0, out: 0 },
    });
  } catch (error) {
    next(error);
  }
};

export const getStockProductSummary = async (req, res, next) => {
  try {
    const product = await Product.findById(req.params.id).lean();
    if (!product) {
      return res.status(404).json({ success: false, message: 'Product not found' });
    }

    const productId = product._id;
    const { range = '', from = '', to = '' } = req.query;
    const dateRange = rangeFilter(range, from, to);
    const inRange = (field) => (dateRange ? { [field]: dateRange } : {});

    const [historyRows, soldRows, purchasedRows, returnRows, supplierReturnRows, ledgerRows] =
      await Promise.all([
      StockHistory.aggregate([
        { $match: { product: productId } },
        {
          $group: {
            _id: null,
            opening: {
              $sum: { $cond: [{ $eq: ['$type', 'opening'] }, '$quantityChange', 0] },
            },
            damaged: {
              $sum: { $cond: [{ $eq: ['$type', 'damaged'] }, { $abs: '$quantityChange' }, 0] },
            },
            lost: {
              $sum: { $cond: [{ $eq: ['$type', 'lost'] }, { $abs: '$quantityChange' }, 0] },
            },
            manual: {
              $sum: {
                $cond: [
                  { $in: ['$type', ['stock_in', 'stock_out', 'adjustment']] },
                  '$quantityChange',
                  0,
                ],
              },
            },
          },
        },
      ]),
      Sale.aggregate([
        { $match: { status: 'completed', 'items.product': productId } },
        { $unwind: '$items' },
        { $match: { 'items.product': productId } },
        { $group: { _id: null, qty: { $sum: '$items.quantity' } } },
      ]),
      Purchase.aggregate([
        { $match: { status: { $ne: 'cancelled' }, 'items.product': productId } },
        { $unwind: '$items' },
        { $match: { 'items.product': productId } },
        { $group: { _id: null, qty: { $sum: '$items.receivedQuantity' } } },
      ]),
      SaleReturn.aggregate([
        { $match: { 'items.product': productId } },
        { $unwind: '$items' },
        { $match: { 'items.product': productId } },
        {
          $group: {
            _id: null,
            qty: { $sum: '$items.quantity' },
            restock: { $sum: { $cond: ['$restock', '$items.quantity', 0] } },
          },
        },
      ]),
      PurchaseReturn.aggregate([
        { $match: { 'items.product': productId } },
        { $unwind: '$items' },
        { $match: { 'items.product': productId } },
        { $group: { _id: null, qty: { $sum: '$items.quantity' } } },
      ]),
      StockHistory.aggregate([
        { $match: { product: productId } },
        { $group: { _id: null, net: { $sum: '$quantityChange' } } },
      ]),
    ]);

    const [statsSales, statsReturns, statsSupplierReturns, statsPurchases] = await Promise.all([
      Sale.aggregate([
        {
          $match: {
            status: 'completed',
            'items.product': productId,
            ...inRange('soldAt'),
          },
        },
        { $unwind: '$items' },
        { $match: { 'items.product': productId } },
        {
          $project: {
            qty: '$items.quantity',
            cost: { $multiply: ['$items.unitCost', '$items.quantity'] },
            revenue: {
              $multiply: [
                '$items.subtotal',
                {
                  $cond: [
                    { $gt: ['$subtotal', 0] },
                    { $divide: [{ $subtract: ['$subtotal', '$discount'] }, '$subtotal'] },
                    1,
                  ],
                },
              ],
            },
          },
        },
        {
          $group: {
            _id: null,
            qty: { $sum: '$qty' },
            cost: { $sum: '$cost' },
            revenue: { $sum: '$revenue' },
          },
        },
      ]),
      SaleReturn.aggregate([
        { $match: { 'items.product': productId, ...inRange('returnedAt') } },
        { $unwind: '$items' },
        { $match: { 'items.product': productId } },
        {
          $group: {
            _id: null,
            qty: { $sum: '$items.quantity' },
            refund: { $sum: '$items.subtotal' },
          },
        },
      ]),
      PurchaseReturn.aggregate([
        { $match: { 'items.product': productId, ...inRange('returnedAt') } },
        { $unwind: '$items' },
        { $match: { 'items.product': productId } },
        { $group: { _id: null, qty: { $sum: '$items.quantity' } } },
      ]),
      Purchase.aggregate([
        {
          $match: {
            status: { $ne: 'cancelled' },
            'items.product': productId,
            ...inRange('purchasedAt'),
          },
        },
        { $unwind: '$items' },
        { $match: { 'items.product': productId } },
        {
          $project: {
            received: '$items.receivedQuantity',
            value: { $multiply: ['$items.unitCost', '$items.receivedQuantity'] },
          },
        },
        {
          $group: {
            _id: null,
            received: { $sum: '$received' },
            value: { $sum: '$value' },
          },
        },
      ]),
    ]);

    const h = historyRows[0] || {};
    const opening = Number(h.opening) || 0;
    const damaged = Number(h.damaged) || 0;
    const lost = Number(h.lost) || 0;
    const manual = Number(h.manual) || 0;
    const sold = Number(soldRows[0]?.qty) || 0;
    const purchased = Number(purchasedRows[0]?.qty) || 0;
    const customerReturns = Number(returnRows[0]?.qty) || 0;
    const restockableReturns = Number(returnRows[0]?.restock) || 0;
    const supplierReturns = Number(supplierReturnRows[0]?.qty) || 0;

    const summary = {
      opening: round2(opening),
      purchased: round2(purchased),
      sold: round2(sold),
      customerReturns: round2(customerReturns),
      restockableReturns: round2(restockableReturns),
      supplierReturns: round2(supplierReturns),
      damaged: round2(damaged),
      lost: round2(lost),
      damagedLost: round2(damaged + lost),
      manualAdjustments: round2(manual),
      available: round2(product.stock),
    };

    const revenue = Number(statsSales[0]?.revenue) || 0;
    const cost = Number(statsSales[0]?.cost) || 0;
    const refund = Number(statsReturns[0]?.refund) || 0;

    const stats = {
      range: range || 'all',
      from: from || '',
      to: to || '',
      qtyPurchased: round2(Number(statsPurchases[0]?.received) || 0),
      qtySold: round2(Number(statsSales[0]?.qty) || 0),
      customerReturns: round2(Number(statsReturns[0]?.qty) || 0),
      supplierReturns: round2(Number(statsSupplierReturns[0]?.qty) || 0),
      availableStock: round2(product.stock),
      salesRevenue: round2(revenue),
      purchaseValue: round2(Number(statsPurchases[0]?.value) || 0),
      grossProfit: round2(revenue - cost - refund),
    };

    const computed = round2(Number(ledgerRows[0]?.net) || 0);

    res.json({
      success: true,
      data: {
        product,
        summary,
        stats,
        reconciliation: {
          computed,
          actual: round2(product.stock),
          difference: round2(product.stock - computed),
        },
      },
    });
  } catch (error) {
    next(error);
  }
};

export const getStockProductHistory = async (req, res, next) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(400).json({ success: false, message: 'Valid product is required' });
    }
    const product = await Product.findById(req.params.id).select('name');
    if (!product) {
      return res.status(404).json({ success: false, message: 'Product not found' });
    }

    const { type = '', range = '', from = '', to = '' } = req.query;
    const filter = { product: product._id };
    if (type) filter.type = type;
    const dateRange = rangeFilter(range, from, to);
    if (dateRange) filter.createdAt = dateRange;

    const { page, limit, skip } = pageParams(req, 20);
    const [items, total] = await Promise.all([
      StockHistory.find(filter)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .populate('performedBy', 'name')
        .lean(),
      StockHistory.countDocuments(filter),
    ]);

    res.json({ success: true, data: items, pagination: paginationFor(page, limit, total) });
  } catch (error) {
    next(error);
  }
};

export const getStockProductSales = async (req, res, next) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(400).json({ success: false, message: 'Valid product is required' });
    }
    const product = await Product.findById(req.params.id).select('name');
    if (!product) {
      return res.status(404).json({ success: false, message: 'Product not found' });
    }

    const { status = '', range = '', from = '', to = '' } = req.query;
    const filter = { 'items.product': product._id };
    if (status && status !== 'all') filter.status = status;
    const dateRange = rangeFilter(range, from, to);
    if (dateRange) filter.soldAt = dateRange;

    const { page, limit, skip } = pageParams(req, 15);
    const [sales, total] = await Promise.all([
      Sale.find(filter)
        .sort({ soldAt: -1, createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .populate('customer', 'name phone')
        .lean(),
      Sale.countDocuments(filter),
    ]);

    const data = sales.map((sale) => {
      const line = (sale.items || []).find(
        (item) => String(item.product) === String(product._id)
      );
      return {
        saleId: sale._id,
        invoiceNumber: sale.invoiceNumber,
        soldAt: sale.soldAt || sale.createdAt,
        customerName: sale.customerName || 'Walk-in Customer',
        quantity: line?.quantity || 0,
        unitPrice: line?.unitPrice || 0,
        lineSubtotal: line?.subtotal || 0,
        discount: sale.discount || 0,
        taxRate: sale.taxRate || 0,
        tax: sale.tax || 0,
        total: sale.total || 0,
        paymentStatus: sale.paymentStatus,
        status: sale.status,
        workerName: sale.workerName || '',
      };
    });

    res.json({ success: true, data, pagination: paginationFor(page, limit, total) });
  } catch (error) {
    next(error);
  }
};

export const getStockProductReturns = async (req, res, next) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(400).json({ success: false, message: 'Valid product is required' });
    }
    const product = await Product.findById(req.params.id).select('name');
    if (!product) {
      return res.status(404).json({ success: false, message: 'Product not found' });
    }

    const { range = '', from = '', to = '' } = req.query;
    const filter = { 'items.product': product._id };
    const dateRange = rangeFilter(range, from, to);
    if (dateRange) filter.returnedAt = dateRange;

    const { page, limit, skip } = pageParams(req, 15);
    const [records, total, totalsRows] = await Promise.all([
      SaleReturn.find(filter)
        .sort({ returnedAt: -1 })
        .skip(skip)
        .limit(limit)
        .populate('createdBy', 'name')
        .lean(),
      SaleReturn.countDocuments(filter),
      SaleReturn.aggregate([
        { $match: filter },
        { $unwind: '$items' },
        { $match: { 'items.product': product._id } },
        {
          $group: {
            _id: null,
            quantity: { $sum: '$items.quantity' },
            refund: { $sum: '$items.subtotal' },
          },
        },
      ]),
    ]);

    const data = records.map((record) => {
      const line = (record.items || []).find(
        (item) => String(item.product) === String(product._id)
      );
      return {
        returnId: record._id,
        returnNumber: record.returnNumber,
        invoiceNumber: record.invoiceNumber,
        saleId: record.sale,
        customerName: record.customerName,
        returnedAt: record.returnedAt,
        quantity: line?.quantity || 0,
        refundAmount: line?.subtotal || 0,
        reason: record.reason || '',
        restock: Boolean(record.restock),
      };
    });

    res.json({
      success: true,
      data,
      totals: {
        quantity: round2(Number(totalsRows[0]?.quantity) || 0),
        refund: round2(Number(totalsRows[0]?.refund) || 0),
      },
      pagination: paginationFor(page, limit, total),
    });
  } catch (error) {
    next(error);
  }
};

export const getStockProductPurchases = async (req, res, next) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(400).json({ success: false, message: 'Valid product is required' });
    }
    const product = await Product.findById(req.params.id).select('name');
    if (!product) {
      return res.status(404).json({ success: false, message: 'Product not found' });
    }

    const { status = '', range = '', from = '', to = '' } = req.query;
    const filter = { 'items.product': product._id };
    if (status && status !== 'all') filter.status = status;
    const dateRange = rangeFilter(range, from, to);
    if (dateRange) filter.purchasedAt = dateRange;

    const { page, limit, skip } = pageParams(req, 15);
    const [purchases, total, totalsRows] = await Promise.all([
      Purchase.find(filter)
        .sort({ purchasedAt: -1, createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .populate('supplier', 'name')
        .lean(),
      Purchase.countDocuments(filter),
      Purchase.aggregate([
        { $match: filter },
        { $unwind: '$items' },
        { $match: { 'items.product': product._id } },
        {
          $group: {
            _id: null,
            ordered: { $sum: '$items.quantity' },
            received: { $sum: '$items.receivedQuantity' },
            value: { $sum: { $multiply: ['$items.unitCost', '$items.receivedQuantity'] } },
          },
        },
      ]),
    ]);

    const returnRows = await PurchaseReturn.aggregate([
      {
        $match: {
          purchase: { $in: purchases.map((purchase) => purchase._id) },
          'items.product': product._id,
        },
      },
      { $unwind: '$items' },
      { $match: { 'items.product': product._id } },
      { $group: { _id: '$purchase', qty: { $sum: '$items.quantity' } } },
    ]);
    const returnedMap = new Map(returnRows.map((row) => [String(row._id), row.qty]));

    const data = purchases.map((purchase) => {
      const line = (purchase.items || []).find(
        (item) => String(item.product) === String(product._id)
      );
      return {
        purchaseId: purchase._id,
        invoiceNumber: purchase.invoiceNumber,
        supplierName: purchase.supplier?.name || purchase.supplierName,
        purchasedAt: purchase.purchasedAt || purchase.createdAt,
        status: purchase.status,
        quantity: line?.quantity || 0,
        receivedQuantity: line?.receivedQuantity || 0,
        unitCost: line?.unitCost || 0,
        lineSubtotal: line?.subtotal || 0,
        returnedQuantity: returnedMap.get(String(purchase._id)) || 0,
      };
    });

    res.json({
      success: true,
      data,
      totals: {
        ordered: round2(Number(totalsRows[0]?.ordered) || 0),
        received: round2(Number(totalsRows[0]?.received) || 0),
        value: round2(Number(totalsRows[0]?.value) || 0),
      },
      pagination: paginationFor(page, limit, total),
    });
  } catch (error) {
    next(error);
  }
};
