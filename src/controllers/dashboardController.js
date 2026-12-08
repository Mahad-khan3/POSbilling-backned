import Sale from '../models/Sale.js';
import Purchase from '../models/Purchase.js';
import Expense from '../models/Expense.js';
import Product from '../models/Product.js';
import Customer from '../models/Customer.js';
import StockHistory from '../models/StockHistory.js';

const utcDayStart = (date) => {
  const d = new Date(date);
  d.setUTCHours(0, 0, 0, 0);
  return d;
};

const utcMonthStart = (date, offset = 0) =>
  new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + offset, 1));

const value = (rows, field) => Number(rows?.[0]?.[field]) || 0;

export const getDashboard = async (req, res, next) => {
  try {
    const now = new Date();
    const today = utcDayStart(now);
    const monthStart = utcMonthStart(now);
    const fourteenDaysAgo = new Date(today.getTime() - 13 * 86400000);
    const sixMonthsAgo = utcMonthStart(now, -5);

    const [saleData, productData, purchaseData, expenseTotal, customerCount, activities, workerSales] =
      await Promise.all([
        Sale.aggregate([
          { $match: { status: 'completed' } },
          {
            $facet: {
              totals: [
                { $group: { _id: null, total: { $sum: '$total' }, count: { $sum: 1 } } },
              ],
              today: [
                { $match: { soldAt: { $gte: today } } },
                { $group: { _id: null, total: { $sum: '$total' } } },
              ],
              month: [
                { $match: { soldAt: { $gte: monthStart } } },
                { $group: { _id: null, total: { $sum: '$total' } } },
              ],
              cogs: [
                { $unwind: '$items' },
                {
                  $group: {
                    _id: null,
                    total: {
                      $sum: { $multiply: ['$items.quantity', '$items.unitCost'] },
                    },
                  },
                },
              ],
              daily: [
                { $match: { soldAt: { $gte: fourteenDaysAgo } } },
                {
                  $group: {
                    _id: { $dateToString: { format: '%Y-%m-%d', date: '$soldAt' } },
                    total: { $sum: '$total' },
                  },
                },
              ],
              monthly: [
                { $match: { soldAt: { $gte: sixMonthsAgo } } },
                {
                  $group: {
                    _id: { $dateToString: { format: '%Y-%m', date: '$soldAt' } },
                    total: { $sum: '$total' },
                  },
                },
              ],
              recent: [
                { $sort: { soldAt: -1 } },
                { $limit: 5 },
                {
                  $lookup: {
                    from: 'customers',
                    localField: 'customer',
                    foreignField: '_id',
                    as: 'customer',
                  },
                },
                {
                  $project: {
                    invoiceNumber: 1,
                    total: 1,
                    soldAt: 1,
                    customerName: {
                      $ifNull: [{ $arrayElemAt: ['$customer.name', 0] }, 'Walk-in'],
                    },
                  },
                },
              ],
              top: [
                { $unwind: '$items' },
                {
                  $group: {
                    _id: '$items.product',
                    name: { $first: '$items.name' },
                    quantity: { $sum: '$items.quantity' },
                    revenue: { $sum: '$items.subtotal' },
                  },
                },
                { $sort: { quantity: -1 } },
                { $limit: 5 },
              ],
            },
          },
        ]),
        Product.aggregate([
          { $match: { isActive: true } },
          {
            $facet: {
              overview: [
                {
                  $group: {
                    _id: null,
                    count: { $sum: 1 },
                    stock: { $sum: '$stock' },
                    low: {
                      $sum: {
                        $cond: [
                          {
                            $and: [
                              { $gt: ['$stock', 0] },
                              { $lte: ['$stock', '$lowStockThreshold'] },
                            ],
                          },
                          1,
                          0,
                        ],
                      },
                    },
                    out: {
                      $sum: { $cond: [{ $lte: ['$stock', 0] }, 1, 0] },
                    },
                  },
                },
              ],
              lowList: [
                {
                  $match: {
                    $expr: {
                      $and: [
                        { $gt: ['$stock', 0] },
                        { $lte: ['$stock', '$lowStockThreshold'] },
                      ],
                    },
                  },
                },
                { $sort: { stock: 1 } },
                { $limit: 5 },
                { $project: { name: 1, sku: 1, stock: 1, lowStockThreshold: 1 } },
              ],
            },
          },
        ]),
        Purchase.aggregate([
          {
            $facet: {
              totals: [{ $group: { _id: null, total: { $sum: '$total' } } }],
              recent: [
                { $sort: { purchasedAt: -1 } },
                { $limit: 5 },
                {
                  $project: {
                    referenceNumber: 1,
                    supplier: 1,
                    total: 1,
                    purchasedAt: 1,
                  },
                },
              ],
            },
          },
        ]),
        Expense.aggregate([{ $group: { _id: null, total: { $sum: '$amount' } } }]),
        Customer.countDocuments(),
        StockHistory.find()
          .sort({ createdAt: -1 })
          .limit(5)
          .select('productName type quantityChange createdAt'),
        Sale.aggregate([
          { $match: { status: 'completed', worker: { $ne: null } } },
          {
            $project: {
              worker: 1,
              workerName: 1,
              total: 1,
              cost: {
                $sum: {
                  $map: {
                    input: '$items',
                    as: 'item',
                    in: { $multiply: ['$$item.quantity', '$$item.unitCost'] },
                  },
                },
              },
            },
          },
          {
            $group: {
              _id: '$worker',
              name: { $last: '$workerName' },
              count: { $sum: 1 },
              sales: { $sum: '$total' },
              cost: { $sum: '$cost' },
            },
          },
          { $project: { name: 1, count: 1, sales: 1, profit: { $subtract: ['$sales', '$cost'] } } },
          { $sort: { sales: -1 } },
          { $limit: 10 },
        ]),
      ]);

    const totalSales = value(saleData[0].totals, 'total');
    const cogs = value(saleData[0].cogs, 'total');
    const totalExpenses = value(expenseTotal, 'total');
    const grossProfit = totalSales - cogs;

    const dailyMap = new Map(saleData[0].daily.map((row) => [row._id, row.total]));
    const dailySales = Array.from({ length: 14 }, (_, index) => {
      const key = new Date(fourteenDaysAgo.getTime() + index * 86400000)
        .toISOString()
        .slice(0, 10);
      return { date: key, sales: Number(dailyMap.get(key)) || 0 };
    });

    const monthlyMap = new Map(saleData[0].monthly.map((row) => [row._id, row.total]));
    const monthlyRevenue = Array.from({ length: 6 }, (_, index) => {
      const key = utcMonthStart(now, index - 5).toISOString().slice(0, 7);
      return { month: key, revenue: Number(monthlyMap.get(key)) || 0 };
    });

    res.json({
      success: true,
      data: {
        stats: {
          totalSales,
          todaySales: value(saleData[0].today, 'total'),
          monthlySales: value(saleData[0].month, 'total'),
          totalProducts: value(productData[0].overview, 'count'),
          availableStock: value(productData[0].overview, 'stock'),
          lowStock: value(productData[0].overview, 'low'),
          outOfStock: value(productData[0].overview, 'out'),
          totalCustomers: customerCount,
          totalPurchases: value(purchaseData[0].totals, 'total'),
          totalExpenses,
          grossProfit,
          netProfit: grossProfit - totalExpenses,
        },
        charts: { dailySales, monthlyRevenue },
        recentSales: saleData[0].recent.map((sale) => ({
          id: sale._id,
          invoiceNumber: sale.invoiceNumber,
          customerName: sale.customerName,
          total: sale.total,
          soldAt: sale.soldAt,
        })),
        recentPurchases: purchaseData[0].recent.map((purchase) => ({
          id: purchase._id,
          referenceNumber: purchase.referenceNumber,
          supplier: purchase.supplier,
          total: purchase.total,
          purchasedAt: purchase.purchasedAt,
        })),
        topProducts: saleData[0].top.map((item) => ({
          id: item._id,
          name: item.name,
          quantity: item.quantity,
          revenue: item.revenue,
        })),
        lowStockProducts: productData[0].lowList.map((product) => ({
          id: product._id,
          name: product.name,
          sku: product.sku,
          stock: product.stock,
          threshold: product.lowStockThreshold,
        })),
        salesmen: workerSales.map((row) => ({
          id: row._id,
          name: row.name || 'Salesman',
          count: row.count,
          sales: row.sales,
          profit: row.profit,
        })),
        recentActivities: activities.map((activity) => ({
          id: activity._id,
          productName: activity.productName,
          type: activity.type,
          quantityChange: activity.quantityChange,
          createdAt: activity.createdAt,
        })),
      },
    });
  } catch (error) {
    next(error);
  }
};
