import Expense, { EXPENSE_CATEGORIES } from '../models/Expense.js';
import { recordActivity } from '../services/activityService.js';
import { escapeRegex, rangeFilter, round2, startOfDay, startOfMonth } from '../utils/helpers.js';

const PAYMENT_METHODS = ['cash', 'bank_transfer', 'card', 'online', 'mobile_wallet'];

export const listExpenses = async (req, res, next) => {
  try {
    const { category = '', search = '', range = '', from = '', to = '', includeDeleted = 'false' } = req.query;
    const filter = {};
    if (includeDeleted !== 'true') filter.isDeleted = false;
    if (category && category !== 'all') filter.category = category;
    if (search) {
      const regex = { $regex: escapeRegex(search), $options: 'i' };
      filter.$or = [{ title: regex }, { note: regex }];
    }
    const dates = rangeFilter(range, from, to);
    if (dates) filter.expenseDate = dates;

    const pageNumber = Math.max(1, Number(req.query.page) || 1);
    const pageSize = Math.min(100, Math.max(1, Number(req.query.limit) || 10));

    const [items, total] = await Promise.all([
      Expense.find(filter)
        .sort({ expenseDate: -1 })
        .skip((pageNumber - 1) * pageSize)
        .limit(pageSize)
        .populate('createdBy', 'name'),
      Expense.countDocuments(filter),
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

export const getExpenseSummary = async (req, res, next) => {
  try {
    const today = startOfDay();
    const month = startOfMonth();
    const base = { isDeleted: false };
    const [all, todayStats, monthStats, byCategory] = await Promise.all([
      Expense.aggregate([{ $match: base }, { $group: { _id: null, total: { $sum: '$amount' }, count: { $sum: 1 } } }]),
      Expense.aggregate([
        { $match: { ...base, expenseDate: { $gte: today } } },
        { $group: { _id: null, total: { $sum: '$amount' }, count: { $sum: 1 } } },
      ]),
      Expense.aggregate([
        { $match: { ...base, expenseDate: { $gte: month } } },
        { $group: { _id: null, total: { $sum: '$amount' }, count: { $sum: 1 } } },
      ]),
      Expense.aggregate([
        { $match: base },
        { $group: { _id: '$category', total: { $sum: '$amount' }, count: { $sum: 1 } } },
        { $sort: { total: -1 } },
      ]),
    ]);

    res.json({
      success: true,
      data: {
        all: all[0] || { total: 0, count: 0 },
        today: todayStats[0] || { total: 0, count: 0 },
        month: monthStats[0] || { total: 0, count: 0 },
        byCategory,
        categories: EXPENSE_CATEGORIES,
      },
    });
  } catch (error) {
    next(error);
  }
};

export const createExpense = async (req, res, next) => {
  try {
    const { title = '', category = 'other', amount, paymentMethod = 'cash', note = '', expenseDate } = req.body || {};
    if (!Number(amount) || Number(amount) <= 0) {
      return res.status(400).json({ success: false, message: 'Enter a valid amount' });
    }
    const expense = await Expense.create({
      title: String(title).trim() || String(category).toUpperCase(),
      category: EXPENSE_CATEGORIES.includes(category) ? category : 'other',
      amount: round2(Number(amount)),
      paymentMethod: PAYMENT_METHODS.includes(paymentMethod) ? paymentMethod : 'cash',
      note: String(note).trim(),
      expenseDate: expenseDate ? new Date(expenseDate) : new Date(),
      createdBy: req.user._id,
    });

    await recordActivity(req, {
      action: 'expense.create',
      entity: 'Expense',
      entityId: expense._id,
      description: `${expense.category} expense of ${expense.amount} recorded`,
      meta: { amount: expense.amount },
    });

    res.status(201).json({ success: true, data: expense });
  } catch (error) {
    next(error);
  }
};

export const updateExpense = async (req, res, next) => {
  try {
    const expense = await Expense.findById(req.params.id);
    if (!expense || expense.isDeleted) {
      return res.status(404).json({ success: false, message: 'Expense not found' });
    }
    if (req.body.title !== undefined) expense.title = String(req.body.title).trim();
    if (req.body.category !== undefined) {
      expense.category = EXPENSE_CATEGORIES.includes(req.body.category) ? req.body.category : 'other';
    }
    if (req.body.amount !== undefined) {
      if (!Number(req.body.amount) || Number(req.body.amount) <= 0) {
        return res.status(400).json({ success: false, message: 'Enter a valid amount' });
      }
      expense.amount = round2(Number(req.body.amount));
    }
    if (req.body.paymentMethod !== undefined) {
      expense.paymentMethod = PAYMENT_METHODS.includes(req.body.paymentMethod)
        ? req.body.paymentMethod
        : 'cash';
    }
    if (req.body.note !== undefined) expense.note = String(req.body.note).trim();
    if (req.body.expenseDate) expense.expenseDate = new Date(req.body.expenseDate);
    await expense.save();

    await recordActivity(req, {
      action: 'expense.update',
      entity: 'Expense',
      entityId: expense._id,
      description: `Expense updated (${expense.amount})`,
      meta: { amount: expense.amount },
    });

    res.json({ success: true, data: expense });
  } catch (error) {
    next(error);
  }
};

export const deleteExpense = async (req, res, next) => {
  try {
    const expense = await Expense.findById(req.params.id);
    if (!expense || expense.isDeleted) {
      return res.status(404).json({ success: false, message: 'Expense not found' });
    }
    const reason = String(req.body?.reason || '').trim();
    if (!reason) {
      return res.status(400).json({ success: false, message: 'Reversal reason is required' });
    }

    expense.isDeleted = true;
    expense.deletedAt = new Date();
    expense.deletedBy = req.user._id;
    expense.reversalReason = reason;
    await expense.save();

    await recordActivity(req, {
      action: 'expense.delete',
      entity: 'Expense',
      entityId: expense._id,
      description: `Expense reversed (${expense.amount}): ${reason}`,
      meta: { amount: expense.amount, reason },
    });

    res.json({ success: true, data: expense });
  } catch (error) {
    next(error);
  }
};

export const restoreExpense = async (req, res, next) => {
  try {
    const expense = await Expense.findById(req.params.id);
    if (!expense || !expense.isDeleted) {
      return res.status(404).json({ success: false, message: 'Reversed expense not found' });
    }
    expense.isDeleted = false;
    expense.deletedAt = null;
    expense.deletedBy = null;
    expense.reversalReason = '';
    await expense.save();

    await recordActivity(req, {
      action: 'expense.restore',
      entity: 'Expense',
      entityId: expense._id,
      description: `Expense restored (${expense.amount})`,
      meta: { amount: expense.amount },
    });

    res.json({ success: true, data: expense });
  } catch (error) {
    next(error);
  }
};
