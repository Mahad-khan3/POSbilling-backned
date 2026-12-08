import Customer from '../models/Customer.js';
import Sale from '../models/Sale.js';
import SaleReturn from '../models/SaleReturn.js';
import Payment from '../models/Payment.js';
import { recordActivity } from '../services/activityService.js';
import { escapeRegex, paymentStatusFor, round2 } from '../utils/helpers.js';

const enrich = async (customers) => {
  if (customers.length === 0) return [];
  const ids = customers.map((customer) => customer._id);

  const [saleStats, returnStats, paymentStats] = await Promise.all([
    Sale.aggregate([
      { $match: { customer: { $in: ids }, status: { $ne: 'cancelled' } } },
      {
        $group: {
          _id: '$customer',
          count: { $sum: 1 },
          total: { $sum: '$total' },
          paid: { $sum: '$paidAmount' },
          due: { $sum: '$dueAmount' },
          lastSale: { $max: '$soldAt' },
        },
      },
    ]),
    SaleReturn.aggregate([
      { $match: { customer: { $in: ids } } },
      { $group: { _id: '$customer', count: { $sum: 1 }, refund: { $sum: '$refundAmount' } } },
    ]),
    Payment.aggregate([
      { $match: { partyType: 'customer', customer: { $in: ids } } },
      {
        $group: {
          _id: '$customer',
          count: { $sum: 1 },
          paid: { $sum: '$amount' },
          lastPayment: { $max: '$paidAt' },
        },
      },
    ]),
  ]);

  const saleMap = new Map(saleStats.map((item) => [String(item._id), item]));
  const returnMap = new Map(returnStats.map((item) => [String(item._id), item]));
  const paymentMap = new Map(paymentStats.map((item) => [String(item._id), item]));

  return customers.map((customer) => {
    const key = String(customer._id);
    const sales = saleMap.get(key) || {};
    const returns = returnMap.get(key) || {};
    const payments = paymentMap.get(key) || {};
    const outstanding = round2(
      (customer.openingBalance || 0) + (sales.due || 0) - (returns.refund || 0)
    );
    return {
      ...customer,
      saleCount: sales.count || 0,
      totalSales: round2(sales.total || 0),
      totalPaid: round2(payments.paid || 0),
      creditSales: round2(sales.due || 0),
      returnCount: returns.count || 0,
      totalReturns: round2(returns.refund || 0),
      outstanding,
      lastSale: sales.lastSale || null,
      lastPayment: payments.lastPayment || null,
      paymentCount: payments.count || 0,
    };
  });
};

export const listCustomers = async (req, res, next) => {
  try {
    const { search = '', status = 'all' } = req.query;
    const filter = {};
    if (status === 'active') filter.isActive = true;
    else if (status === 'inactive') filter.isActive = false;
    if (search) {
      const regex = { $regex: escapeRegex(search), $options: 'i' };
      filter.$or = [{ name: regex }, { phone: regex }, { email: regex }];
    }

    const pageNumber = Math.max(1, Number(req.query.page) || 1);
    const pageSize = Math.min(100, Math.max(1, Number(req.query.limit) || 20));

    const [customers, total] = await Promise.all([
      Customer.find(filter)
        .sort({ name: 1 })
        .skip((pageNumber - 1) * pageSize)
        .limit(pageSize)
        .lean(),
      Customer.countDocuments(filter),
    ]);

    res.json({
      success: true,
      data: await enrich(customers),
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

export const createCustomer = async (req, res, next) => {
  try {
    const { name = '', email = '', phone = '', address = '', openingBalance = 0, notes = '' } = req.body || {};
    if (!String(name).trim()) {
      return res.status(400).json({ success: false, message: 'Customer name is required' });
    }

    const customer = await Customer.create({
      name: String(name).trim(),
      email: String(email).trim().toLowerCase(),
      phone: String(phone).trim(),
      address: String(address).trim(),
      openingBalance: Number(openingBalance) || 0,
      notes: String(notes).trim(),
    });

    await recordActivity(req, {
      action: 'customer.create',
      entity: 'Customer',
      entityId: customer._id,
      description: `Customer ${customer.name} created`,
    });

    res.status(201).json({ success: true, data: customer });
  } catch (error) {
    next(error);
  }
};

export const updateCustomer = async (req, res, next) => {
  try {
    const customer = await Customer.findById(req.params.id);
    if (!customer) {
      return res.status(404).json({ success: false, message: 'Customer not found' });
    }
    const fields = ['name', 'email', 'phone', 'address', 'notes'];
    for (const field of fields) {
      if (req.body[field] !== undefined) customer[field] = String(req.body[field]).trim();
    }
    if (req.body.openingBalance !== undefined) {
      customer.openingBalance = Number(req.body.openingBalance) || 0;
    }
    if (req.body.isActive !== undefined) customer.isActive = Boolean(req.body.isActive);
    if (!customer.name) {
      return res.status(400).json({ success: false, message: 'Customer name is required' });
    }
    await customer.save();

    await recordActivity(req, {
      action: 'customer.update',
      entity: 'Customer',
      entityId: customer._id,
      description: `Customer ${customer.name} updated`,
    });

    res.json({ success: true, data: customer });
  } catch (error) {
    next(error);
  }
};

export const deleteCustomer = async (req, res, next) => {
  try {
    const customer = await Customer.findById(req.params.id);
    if (!customer) {
      return res.status(404).json({ success: false, message: 'Customer not found' });
    }
    customer.isActive = false;
    await customer.save();
    await recordActivity(req, {
      action: 'customer.delete',
      entity: 'Customer',
      entityId: customer._id,
      description: `Customer ${customer.name} archived`,
    });
    res.json({ success: true, data: customer });
  } catch (error) {
    next(error);
  }
};

export const getCustomer = async (req, res, next) => {
  try {
    const customer = await Customer.findById(req.params.id);
    if (!customer) {
      return res.status(404).json({ success: false, message: 'Customer not found' });
    }

    const [sales, returns, payments] = await Promise.all([
      Sale.find({ customer: customer._id }).sort({ soldAt: -1 }),
      SaleReturn.find({ customer: customer._id }).sort({ returnedAt: -1 }),
      Payment.find({ partyType: 'customer', customer: customer._id }).sort({ paidAt: -1 }),
    ]);

    const entries = [];
    const opening = round2(customer.openingBalance || 0);
    if (opening) {
      entries.push({
        date: customer.createdAt,
        type: 'opening',
        reference: 'Opening',
        description: 'Opening balance',
        debit: Math.max(0, opening),
        credit: Math.max(0, -opening),
        debitAmount: Math.max(0, opening),
        creditAmount: Math.max(0, -opening),
      });
    }
    for (const sale of sales) {
      if (sale.status === 'cancelled') continue;
      entries.push({
        date: sale.soldAt,
        type: 'sale',
        reference: sale.invoiceNumber,
        description: `${sale.items.length} item(s) • ${sale.paymentStatus}`,
        debit: round2(sale.total),
        credit: 0,
        debitAmount: round2(sale.total),
        creditAmount: 0,
      });
    }
    for (const record of returns) {
      entries.push({
        date: record.returnedAt,
        type: 'return',
        reference: record.returnNumber,
        description: record.reason || 'Sales return',
        debit: 0,
        credit: round2(record.refundAmount),
        debitAmount: 0,
        creditAmount: round2(record.refundAmount),
      });
    }
    for (const payment of payments) {
      entries.push({
        date: payment.paidAt,
        type: 'payment',
        reference: payment.method,
        description: payment.note || 'Payment received',
        debit: 0,
        credit: round2(payment.amount),
        debitAmount: 0,
        creditAmount: round2(payment.amount),
      });
    }

    entries.sort((a, b) => new Date(a.date) - new Date(b.date));
    let balance = 0;
    const ledger = entries.map((entry) => {
      balance = round2(balance + entry.debit - entry.credit);
      return { ...entry, balance };
    });

    const activeSales = sales.filter((sale) => sale.status !== 'cancelled');
    const totalSales = round2(activeSales.reduce((sum, sale) => sum + sale.total, 0));
    const totalDue = round2(activeSales.reduce((sum, sale) => sum + sale.dueAmount, 0));
    const totalReturns = round2(returns.reduce((sum, record) => sum + record.refundAmount, 0));
    const totalPaid = round2(payments.reduce((sum, payment) => sum + payment.amount, 0));

    res.json({
      success: true,
      data: {
        customer,
        sales,
        returns,
        payments,
        ledger,
        summary: {
          openingBalance: opening,
          totalSales,
          totalPaid,
          totalReturns,
          creditSales: totalDue,
          outstanding: round2(opening + totalDue - totalReturns),
          balance,
          lastSale: activeSales[0]?.soldAt || null,
        },
      },
    });
  } catch (error) {
    next(error);
  }
};

export const collectCustomerPayment = async (req, res, next) => {
  try {
    const customer = await Customer.findById(req.params.id);
    if (!customer) {
      return res.status(404).json({ success: false, message: 'Customer not found' });
    }

    let amount = round2(Number(req.body.amount) || 0);
    if (amount <= 0) {
      return res.status(400).json({ success: false, message: 'Enter a valid payment amount' });
    }

    const method = ['cash', 'bank_transfer', 'card', 'online', 'mobile_wallet'].includes(req.body.method)
      ? req.body.method
      : 'cash';

    const sales = await Sale.find({
      customer: customer._id,
      status: { $ne: 'cancelled' },
      dueAmount: { $gt: 0 },
    }).sort({ soldAt: 1 });

    const totalDue = round2(sales.reduce((sum, sale) => sum + sale.dueAmount, 0));
    if (totalDue <= 0) {
      return res.status(400).json({ success: false, message: 'No outstanding balance for this customer' });
    }
    amount = Math.min(amount, totalDue);

    const allocations = [];
    let remaining = amount;
    for (const sale of sales) {
      if (remaining <= 0) break;
      const applied = Math.min(remaining, sale.dueAmount);
      sale.paidAmount = round2(sale.paidAmount + applied);
      sale.dueAmount = round2(Math.max(0, sale.total - sale.paidAmount));
      sale.paymentStatus = paymentStatusFor(sale.total, sale.paidAmount);
      await sale.save();
      allocations.push({
        document: sale._id,
        documentNumber: sale.invoiceNumber,
        amount: round2(applied),
      });
      remaining = round2(remaining - applied);
    }

    const payment = await Payment.create({
      partyType: 'customer',
      customer: customer._id,
      partyName: customer.name,
      amount,
      method,
      note: String(req.body.note || '').trim() || 'Customer payment',
      allocations,
      createdBy: req.user._id,
    });

    await recordActivity(req, {
      action: 'customer.payment',
      entity: 'Customer',
      entityId: customer._id,
      description: `Payment of ${amount} collected from ${customer.name}`,
      meta: { amount, method },
    });

    res.status(201).json({ success: true, data: payment });
  } catch (error) {
    next(error);
  }
};
