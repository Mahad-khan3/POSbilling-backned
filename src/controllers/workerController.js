import Worker, { WORKER_ROLES } from '../models/Worker.js';
import Sale from '../models/Sale.js';
import { recordActivity } from '../services/activityService.js';
import { escapeRegex } from '../utils/helpers.js';

const applyFields = (worker, body) => {
  for (const field of ['name', 'phone', 'email', 'address', 'notes']) {
    if (body[field] !== undefined) worker[field] = String(body[field]).trim();
  }
  if (body.designation !== undefined) {
    worker.designation = WORKER_ROLES.includes(body.designation) ? body.designation : 'other';
  }
  if (body.salary !== undefined) {
    worker.salary = Math.max(0, Number(body.salary) || 0);
  }
  if (body.joinDate) {
    worker.joinDate = new Date(body.joinDate);
  }
};

export const listWorkers = async (req, res, next) => {
  try {
    const { search = '', status = 'all' } = req.query;
    const filter = {};
    if (status === 'active') filter.isActive = true;
    else if (status === 'inactive') filter.isActive = false;
    if (search) {
      const regex = { $regex: escapeRegex(search), $options: 'i' };
      filter.$or = [{ name: regex }, { phone: regex }, { email: regex }, { designation: regex }];
    }

    const pageNumber = Math.max(1, Number(req.query.page) || 1);
    const pageSize = Math.min(100, Math.max(1, Number(req.query.limit) || 20));

    const [workers, total] = await Promise.all([
      Worker.find(filter)
        .sort({ createdAt: -1 })
        .skip((pageNumber - 1) * pageSize)
        .limit(pageSize)
        .lean(),
      Worker.countDocuments(filter),
    ]);

    const stats = new Map();
    if (workers.length > 0) {
      const rows = await Sale.aggregate([
        { $match: { status: 'completed', worker: { $in: workers.map((w) => w._id) } } },
        {
          $project: {
            worker: 1,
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
            count: { $sum: 1 },
            sales: { $sum: '$total' },
            cost: { $sum: '$cost' },
          },
        },
        { $project: { count: 1, sales: 1, profit: { $subtract: ['$sales', '$cost'] } } },
      ]);
      for (const row of rows) {
        stats.set(String(row._id), {
          salesCount: row.count,
          salesTotal: Math.round(row.sales * 100) / 100,
          profit: Math.round(row.profit * 100) / 100,
        });
      }
    }

    const data = workers.map((worker) => ({
      ...worker,
      salesCount: stats.get(String(worker._id))?.salesCount || 0,
      salesTotal: stats.get(String(worker._id))?.salesTotal || 0,
      profit: stats.get(String(worker._id))?.profit || 0,
    }));

    res.json({
      success: true,
      data,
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

export const createWorker = async (req, res, next) => {
  try {
    const body = req.body || {};
    if (!String(body.name || '').trim()) {
      return res.status(400).json({ success: false, message: 'Worker name is required' });
    }
    const worker = new Worker();
    applyFields(worker, body);
    await worker.save();

    await recordActivity(req, {
      action: 'worker.create',
      entity: 'Worker',
      entityId: worker._id,
      description: `Worker ${worker.name} added`,
    });

    res.status(201).json({ success: true, data: worker });
  } catch (error) {
    next(error);
  }
};

export const updateWorker = async (req, res, next) => {
  try {
    const worker = await Worker.findById(req.params.id);
    if (!worker) {
      return res.status(404).json({ success: false, message: 'Worker not found' });
    }
    applyFields(worker, req.body || {});
    if (req.body?.isActive !== undefined) worker.isActive = Boolean(req.body.isActive);
    if (!worker.name) {
      return res.status(400).json({ success: false, message: 'Worker name is required' });
    }
    await worker.save();

    await recordActivity(req, {
      action: 'worker.update',
      entity: 'Worker',
      entityId: worker._id,
      description: `Worker ${worker.name} updated`,
    });

    res.json({ success: true, data: worker });
  } catch (error) {
    next(error);
  }
};

export const deleteWorker = async (req, res, next) => {
  try {
    const worker = await Worker.findById(req.params.id);
    if (!worker) {
      return res.status(404).json({ success: false, message: 'Worker not found' });
    }
    worker.isActive = false;
    await worker.save();

    await recordActivity(req, {
      action: 'worker.delete',
      entity: 'Worker',
      entityId: worker._id,
      description: `Worker ${worker.name} archived`,
    });

    res.json({ success: true, data: worker });
  } catch (error) {
    next(error);
  }
};
