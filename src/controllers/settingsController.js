import Settings, { DEFAULT_PAYMENT_METHODS } from '../models/Settings.js';
import ActivityLog from '../models/ActivityLog.js';
import Product from '../models/Product.js';
import Category from '../models/Category.js';
import Brand from '../models/Brand.js';
import Unit from '../models/Unit.js';
import Customer from '../models/Customer.js';
import Supplier from '../models/Supplier.js';
import Sale from '../models/Sale.js';
import SaleReturn from '../models/SaleReturn.js';
import Purchase from '../models/Purchase.js';
import PurchaseReturn from '../models/PurchaseReturn.js';
import Payment from '../models/Payment.js';
import Expense from '../models/Expense.js';
import StockHistory from '../models/StockHistory.js';
import { getSettings } from '../services/settingsService.js';
import { recordActivity } from '../services/activityService.js';
import { escapeRegex } from '../utils/helpers.js';

const BACKUP_COLLECTIONS = [
  ['categories', Category],
  ['brands', Brand],
  ['units', Unit],
  ['products', Product],
  ['customers', Customer],
  ['suppliers', Supplier],
  ['sales', Sale],
  ['saleReturns', SaleReturn],
  ['purchases', Purchase],
  ['purchaseReturns', PurchaseReturn],
  ['payments', Payment],
  ['expenses', Expense],
  ['stockHistory', StockHistory],
  ['settings', Settings],
  ['activityLogs', ActivityLog],
];

export const getSettingsHandler = async (req, res, next) => {
  try {
    const settings = await getSettings();
    res.json({ success: true, data: settings });
  } catch (error) {
    next(error);
  }
};

export const updateSettings = async (req, res, next) => {
  try {
    const settings = await getSettings();
    const body = req.body || {};

    if (body.businessName !== undefined) settings.businessName = String(body.businessName).trim();
    if (body.logo !== undefined) settings.logo = String(body.logo);
    if (body.phone !== undefined) settings.phone = String(body.phone).trim();
    if (body.email !== undefined) settings.email = String(body.email).trim();
    if (body.address !== undefined) settings.address = String(body.address).trim();
    if (body.currency !== undefined) settings.currency = String(body.currency).trim() || 'PKR';
    if (body.taxEnabled !== undefined) settings.taxEnabled = Boolean(body.taxEnabled);
    if (body.taxRate !== undefined) {
      settings.taxRate = Math.max(0, Math.min(100, Number(body.taxRate) || 0));
    }
    if (body.invoicePrefix !== undefined) {
      settings.invoicePrefix = String(body.invoicePrefix).trim().toUpperCase() || 'INV';
    }
    if (body.invoiceNextNumber !== undefined) {
      settings.invoiceNextNumber = Math.max(1, Number(body.invoiceNextNumber) || 1);
    }
    if (body.purchasePrefix !== undefined) {
      settings.purchasePrefix = String(body.purchasePrefix).trim().toUpperCase() || 'PUR';
    }
    if (body.purchaseNextNumber !== undefined) {
      settings.purchaseNextNumber = Math.max(1, Number(body.purchaseNextNumber) || 1);
    }
    if (Array.isArray(body.paymentMethods)) {
      const methods = body.paymentMethods.filter((method) => DEFAULT_PAYMENT_METHODS.includes(method));
      settings.paymentMethods = methods.length > 0 ? methods : DEFAULT_PAYMENT_METHODS;
    }
    settings.updatedBy = req.user._id;
    await settings.save();

    await recordActivity(req, {
      action: 'settings.update',
      entity: 'Settings',
      entityId: settings._id,
      description: 'Business settings updated',
    });

    res.json({ success: true, data: settings });
  } catch (error) {
    next(error);
  }
};

export const uploadLogo = async (req, res, next) => {
  try {
    if (!req.file) {
      return res.status(400).json({ success: false, message: 'Logo image is required' });
    }
    const settings = await getSettings();
    settings.logo = `/uploads/${req.file.filename}`;
    settings.updatedBy = req.user._id;
    await settings.save();

    await recordActivity(req, {
      action: 'settings.logo',
      entity: 'Settings',
      entityId: settings._id,
      description: 'Business logo updated',
    });

    res.json({ success: true, data: settings });
  } catch (error) {
    next(error);
  }
};

export const createBackup = async (req, res, next) => {
  try {
    const data = {};
    for (const [key, Model] of BACKUP_COLLECTIONS) {
      data[key] = await Model.find().lean();
    }

    await recordActivity(req, {
      action: 'settings.backup',
      entity: 'Settings',
      description: 'Database backup generated',
    });

    res.json({
      success: true,
      data: {
        generatedAt: new Date().toISOString(),
        version: 1,
        collections: data,
      },
    });
  } catch (error) {
    next(error);
  }
};

export const restoreBackup = async (req, res, next) => {
  try {
    const payload = req.body?.data || req.body;
    const collections = payload?.collections;
    if (!collections || typeof collections !== 'object') {
      return res.status(400).json({ success: false, message: 'Invalid backup file' });
    }
    if (req.body?.confirm !== 'RESTORE') {
      return res.status(400).json({ success: false, message: 'Type RESTORE to confirm' });
    }

    const restored = {};
    for (const [key, Model] of BACKUP_COLLECTIONS) {
      const rows = Array.isArray(collections[key]) ? collections[key] : [];
      await Model.deleteMany({});
      if (rows.length > 0) await Model.insertMany(rows, { ordered: false });
      restored[key] = rows.length;
    }

    await getSettings();

    await recordActivity(req, {
      action: 'settings.restore',
      entity: 'Settings',
      description: 'Database restored from backup',
      meta: restored,
    });

    res.json({ success: true, data: restored });
  } catch (error) {
    next(error);
  }
};

export const listActivity = async (req, res, next) => {
  try {
    const { search = '' } = req.query;
    const filter = {};
    if (search) {
      const regex = { $regex: escapeRegex(search), $options: 'i' };
      filter.$or = [{ action: regex }, { entity: regex }, { description: regex }];
    }

    const pageNumber = Math.max(1, Number(req.query.page) || 1);
    const pageSize = Math.min(100, Math.max(1, Number(req.query.limit) || 20));

    const [items, total] = await Promise.all([
      ActivityLog.find(filter)
        .sort({ createdAt: -1 })
        .skip((pageNumber - 1) * pageSize)
        .limit(pageSize)
        .populate('user', 'name email'),
      ActivityLog.countDocuments(filter),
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
