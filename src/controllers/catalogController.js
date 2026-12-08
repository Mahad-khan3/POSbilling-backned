import Product from '../models/Product.js';
import Category from '../models/Category.js';
import Brand from '../models/Brand.js';
import Unit from '../models/Unit.js';

const escapeRegex = (value) => String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const controllerFor = (Model, productKey, extraField) => {
  const list = async (req, res, next) => {
    try {
      const { search = '', isActive = '' } = req.query;
      const filter = {};

      if (search) {
        filter.name = { $regex: escapeRegex(search), $options: 'i' };
      }
      if (isActive === 'true' || isActive === 'false') {
        filter.isActive = isActive === 'true';
      }

      const items = await Model.find(filter).sort({ name: 1 });
      const counts = await Promise.all(
        items.map((item) => Product.countDocuments({ [productKey]: item.name }))
      );

      res.json({
        success: true,
        data: items.map((item, index) => ({ ...item.toObject(), productCount: counts[index] })),
      });
    } catch (error) {
      next(error);
    }
  };

  const create = async (req, res, next) => {
    try {
      const name = String(req.body.name || '').trim();
      if (!name) {
        return res.status(400).json({ success: false, message: 'Name is required' });
      }

      const exists = await Model.findOne({
        name: { $regex: `^${escapeRegex(name)}$`, $options: 'i' },
      });
      if (exists) {
        return res.status(409).json({ success: false, message: 'Name already exists' });
      }

      const payload = { name };
      if (extraField) payload[extraField] = String(req.body[extraField] || '').trim();
      if (req.body.description) payload.description = String(req.body.description).trim();

      const item = await Model.create(payload);
      res.status(201).json({ success: true, data: item });
    } catch (error) {
      next(error);
    }
  };

  const update = async (req, res, next) => {
    try {
      const item = await Model.findById(req.params.id);
      if (!item) {
        return res.status(404).json({ success: false, message: 'Record not found' });
      }

      const oldName = item.name;
      const { name, isActive, description, shortName } = req.body;

      if (name && name !== oldName) {
        const duplicate = await Model.findOne({
          _id: { $ne: item._id },
          name: { $regex: `^${escapeRegex(String(name).trim())}$`, $options: 'i' },
        });
        if (duplicate) {
          return res.status(409).json({ success: false, message: 'Name already exists' });
        }
        item.name = String(name).trim();
        await Product.updateMany({ [productKey]: oldName }, { [productKey]: item.name });
      }

      if (isActive !== undefined) item.isActive = isActive === true || isActive === 'true';
      if (description !== undefined) item.description = String(description).trim();
      if (shortName !== undefined) item.shortName = String(shortName).trim();

      await item.save();
      res.json({ success: true, data: item });
    } catch (error) {
      next(error);
    }
  };

  const remove = async (req, res, next) => {
    try {
      const item = await Model.findById(req.params.id);
      if (!item) {
        return res.status(404).json({ success: false, message: 'Record not found' });
      }

      item.isActive = false;
      await item.save();

      res.json({ success: true, message: 'Archived successfully' });
    } catch (error) {
      next(error);
    }
  };

  return { list, create, update, remove };
};

export const categoryController = controllerFor(Category, 'category', null);
export const brandController = controllerFor(Brand, 'brand', null);
export const unitController = controllerFor(Unit, 'unit', 'shortName');
