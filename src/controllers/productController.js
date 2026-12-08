import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import XLSX from 'xlsx';
import Product from '../models/Product.js';
import Category from '../models/Category.js';
import Brand from '../models/Brand.js';
import Unit from '../models/Unit.js';
import Sale from '../models/Sale.js';
import Purchase from '../models/Purchase.js';
import StockHistory from '../models/StockHistory.js';

const uploadsDir = fileURLToPath(new URL('../../uploads/', import.meta.url));

const escapeRegex = (value) => String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const toNumber = (value, fallback = 0) => {
  if (value === null || value === undefined || value === '') return fallback;
  const cleaned = String(value).replace(/[^0-9.-]/g, '');
  const parsed = Number(cleaned);
  return Number.isFinite(parsed) ? parsed : fallback;
};

const imageUrl = (file) => (file ? `/uploads/${file.filename}` : '');

const removeImageFile = (url) => {
  if (!url || !url.startsWith('/uploads/')) return;
  const filePath = path.join(uploadsDir, path.basename(url));
  if (fs.existsSync(filePath)) {
    fs.unlinkSync(filePath);
  }
};

const normalizeHeader = (header) => String(header).toLowerCase().replace(/[^a-z0-9]/g, '');

const pick = (row, keys) => {
  for (const key of keys) {
    if (row[key] !== undefined && row[key] !== '') return row[key];
  }
  return '';
};

const resolveCatalog = async (Model, name) => {
  const clean = String(name || '').trim();
  if (!clean) return null;

  let doc = await Model.findOne({
    name: { $regex: `^${escapeRegex(clean)}$`, $options: 'i' },
  });
  if (!doc) {
    doc = await Model.create({ name: clean });
  }
  return doc;
};

const buildCatalogRefs = async ({ category, brand, unit }) => {
  const [categoryDoc, brandDoc, unitDoc] = await Promise.all([
    resolveCatalog(Category, category),
    resolveCatalog(Brand, brand),
    unit
      ? Unit.findOne({
          $or: [
            { name: { $regex: `^${escapeRegex(String(unit).trim())}$`, $options: 'i' } },
            { shortName: { $regex: `^${escapeRegex(String(unit).trim())}$`, $options: 'i' } },
          ],
        }).then((found) => found || Unit.create({ name: String(unit).trim() }))
      : null,
  ]);

  return {
    categoryId: categoryDoc?._id || null,
    brandId: brandDoc?._id || null,
    unitId: unitDoc?._id || null,
    unitName: unitDoc?.name || String(unit || 'Pieces').trim(),
  };
};

const recordOpening = (product, userId, quantity) =>
  StockHistory.create({
    product: product._id,
    productName: product.name,
    type: 'opening',
    quantityChange: quantity,
    quantityBefore: 0,
    quantityAfter: quantity,
    note: 'Opening stock',
    performedBy: userId,
  });

export const listProducts = async (req, res, next) => {
  try {
    const { search = '', category = '', brand = '', stock = '', isActive = 'true' } = req.query;
    const filter = {};

    if (search) {
      const regex = { $regex: escapeRegex(search), $options: 'i' };
      filter.$or = [
        { name: regex },
        { sku: regex },
        { barcode: regex },
        { category: regex },
        { brand: regex },
      ];
    }
    if (category) filter.category = category;
    if (brand) filter.brand = brand;

    if (stock === 'low') {
      filter.$expr = { $and: [{ $gt: ['$stock', 0] }, { $lte: ['$stock', '$lowStockThreshold'] }] };
    } else if (stock === 'out') {
      filter.stock = 0;
    } else if (stock === 'in') {
      filter.stock = { $gt: 0 };
    }

    if (isActive === 'true') filter.isActive = true;
    else if (isActive === 'false') filter.isActive = false;

    const pageNumber = Math.max(1, Number(req.query.page) || 1);
    const pageSize = Math.min(100, Math.max(1, Number(req.query.limit) || 10));

    const [products, total] = await Promise.all([
      Product.find(filter)
        .sort({ createdAt: -1 })
        .skip((pageNumber - 1) * pageSize)
        .limit(pageSize),
      Product.countDocuments(filter),
    ]);

    res.json({
      success: true,
      data: products,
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

export const getProduct = async (req, res, next) => {
  try {
    const product = await Product.findById(req.params.id);
    if (!product) {
      return res.status(404).json({ success: false, message: 'Product not found' });
    }

    const history = await StockHistory.find({ product: product._id })
      .sort({ createdAt: -1 })
      .limit(20);

    res.json({ success: true, data: { product, history } });
  } catch (error) {
    next(error);
  }
};

export const createProduct = async (req, res, next) => {
  try {
    const name = String(req.body.name || '').trim();
    const sku = String(req.body.sku || '').trim().toUpperCase();

    if (!name || !sku) {
      return res.status(400).json({ success: false, message: 'Name and SKU are required' });
    }

    const existing = await Product.findOne({ sku });
    if (existing) {
      return res.status(409).json({ success: false, message: 'SKU already exists' });
    }

    const stock = Math.max(0, toNumber(req.body.stock));
    const catalog = await buildCatalogRefs({
      category: req.body.category,
      brand: req.body.brand,
      unit: req.body.unit,
    });

    const product = await Product.create({
      name,
      sku,
      image: imageUrl(req.file),
      barcode: String(req.body.barcode || '').trim(),
      category: String(req.body.category || '').trim(),
      categoryId: catalog.categoryId,
      brand: String(req.body.brand || '').trim(),
      brandId: catalog.brandId,
      unit: catalog.unitName,
      unitId: catalog.unitId,
      description: String(req.body.description || '').trim(),
      price: Math.max(0, toNumber(req.body.price)),
      costPrice: Math.max(0, toNumber(req.body.costPrice)),
      stock,
      lowStockThreshold: Math.max(0, toNumber(req.body.lowStockThreshold, 5)),
      isActive: req.body.isActive === undefined ? true : String(req.body.isActive) === 'true',
    });

    await recordOpening(product, req.user._id, stock);

    res.status(201).json({ success: true, data: product });
  } catch (error) {
    next(error);
  }
};

export const updateProduct = async (req, res, next) => {
  try {
    const product = await Product.findById(req.params.id);
    if (!product) {
      return res.status(404).json({ success: false, message: 'Product not found' });
    }

    if (req.body.sku) {
      const sku = String(req.body.sku).trim().toUpperCase();
      const duplicate = await Product.findOne({ sku, _id: { $ne: product._id } });
      if (duplicate) {
        return res.status(409).json({ success: false, message: 'SKU already exists' });
      }
      product.sku = sku;
    }

    if (req.body.name !== undefined) product.name = String(req.body.name).trim();
    if (req.body.barcode !== undefined) product.barcode = String(req.body.barcode).trim();
    if (req.body.description !== undefined) {
      product.description = String(req.body.description).trim();
    }
    if (req.body.category !== undefined) {
      product.category = String(req.body.category).trim();
    }
    if (req.body.brand !== undefined) product.brand = String(req.body.brand).trim();
    if (req.body.unit !== undefined) product.unit = String(req.body.unit).trim();
    if (req.body.price !== undefined) product.price = Math.max(0, toNumber(req.body.price));
    if (req.body.costPrice !== undefined) {
      product.costPrice = Math.max(0, toNumber(req.body.costPrice));
    }
    if (req.body.lowStockThreshold !== undefined) {
      product.lowStockThreshold = Math.max(0, toNumber(req.body.lowStockThreshold, 5));
    }
    if (req.body.isActive !== undefined) {
      product.isActive = String(req.body.isActive) === 'true';
    }

    if (req.body.category !== undefined || req.body.brand !== undefined || req.body.unit !== undefined) {
      const catalog = await buildCatalogRefs({
        category: product.category,
        brand: product.brand,
        unit: product.unit,
      });
      product.categoryId = catalog.categoryId;
      product.brandId = catalog.brandId;
      product.unitId = catalog.unitId;
    }

    if (req.file) {
      removeImageFile(product.image);
      product.image = imageUrl(req.file);
    } else if (req.body.removeImage === 'true') {
      removeImageFile(product.image);
      product.image = '';
    }

    if (req.body.stock !== undefined) {
      const newStock = Math.max(0, toNumber(req.body.stock));
      if (newStock !== product.stock) {
        const before = product.stock;
        product.stock = newStock;
        await StockHistory.create({
          product: product._id,
          productName: product.name,
          type: 'adjustment',
          quantityChange: newStock - before,
          quantityBefore: before,
          quantityAfter: newStock,
          note: 'Stock updated from product edit',
          performedBy: req.user._id,
        });
      }
    }

    await product.save();
    res.json({ success: true, data: product });
  } catch (error) {
    next(error);
  }
};

export const archiveProduct = async (req, res, next) => {
  try {
    const product = await Product.findByIdAndUpdate(
      req.params.id,
      { isActive: false },
      { new: true }
    );
    if (!product) {
      return res.status(404).json({ success: false, message: 'Product not found' });
    }

    res.json({ success: true, message: 'Product archived', data: product });
  } catch (error) {
    next(error);
  }
};

export const restoreProduct = async (req, res, next) => {
  try {
    const product = await Product.findByIdAndUpdate(
      req.params.id,
      { isActive: true },
      { new: true }
    );
    if (!product) {
      return res.status(404).json({ success: false, message: 'Product not found' });
    }

    res.json({ success: true, message: 'Product restored', data: product });
  } catch (error) {
    next(error);
  }
};

export const deleteProduct = async (req, res, next) => {
  try {
    const product = await Product.findById(req.params.id);
    if (!product) {
      return res.status(404).json({ success: false, message: 'Product not found' });
    }

    const [saleUsed, purchaseUsed] = await Promise.all([
      Sale.exists({ 'items.product': product._id }),
      Purchase.exists({ 'items.product': product._id }),
    ]);

    if (saleUsed || purchaseUsed) {
      return res.status(409).json({
        success: false,
        message: 'Product has transaction history. Archive it instead of deleting.',
      });
    }

    await StockHistory.deleteMany({ product: product._id });
    removeImageFile(product.image);
    await product.deleteOne();

    res.json({ success: true, message: 'Product deleted' });
  } catch (error) {
    next(error);
  }
};

export const duplicateProduct = async (req, res, next) => {
  try {
    const source = await Product.findById(req.params.id);
    if (!source) {
      return res.status(404).json({ success: false, message: 'Product not found' });
    }

    let sku = `${source.sku}-COPY`;
    let counter = 2;
    while (await Product.findOne({ sku })) {
      sku = `${source.sku}-COPY-${counter}`;
      counter += 1;
    }

    const copy = await Product.create({
      name: `${source.name} (Copy)`,
      image: source.image,
      sku,
      barcode: '',
      category: source.category,
      categoryId: source.categoryId,
      brand: source.brand,
      brandId: source.brandId,
      unit: source.unit,
      unitId: source.unitId,
      description: source.description,
      price: source.price,
      costPrice: source.costPrice,
      stock: 0,
      lowStockThreshold: source.lowStockThreshold,
      isActive: true,
    });

    await recordOpening(copy, req.user._id, 0);

    res.status(201).json({ success: true, data: copy });
  } catch (error) {
    next(error);
  }
};

export const importProducts = async (req, res, next) => {
  try {
    if (!req.file) {
      return res.status(400).json({ success: false, message: 'Excel file is required' });
    }

    const workbook = XLSX.read(req.file.buffer, { type: 'buffer' });
    const sheet = workbook.Sheets[workbook.SheetNames[0]];
    const rawRows = XLSX.utils.sheet_to_json(sheet, { defval: '' });

    if (rawRows.length === 0) {
      return res.status(400).json({ success: false, message: 'Excel file has no data rows' });
    }

    const rows = rawRows.map((raw) => {
      const row = {};
      for (const [key, value] of Object.entries(raw)) {
        row[normalizeHeader(key)] = value;
      }
      return row;
    });

    const result = { created: 0, failed: 0, errors: [] };
    const seenSkus = new Set();

    for (let index = 0; index < rows.length; index += 1) {
      const row = rows[index];
      const rowNumber = index + 2;

      try {
        const name = String(
          pick(row, ['name', 'productname', 'product'])
        ).trim();
        const sku = String(pick(row, ['sku', 'productsku', 'code'])).trim().toUpperCase();

        if (!name || !sku) {
          throw new Error('Name and SKU are required');
        }
        if (seenSkus.has(sku)) {
          throw new Error(`Duplicate SKU in file: ${sku}`);
        }
        if (await Product.findOne({ sku })) {
          throw new Error(`SKU already exists: ${sku}`);
        }

        const category = pick(row, ['category', 'categoryname']);
        const brand = pick(row, ['brand', 'brandname']);
        const unit = pick(row, ['unit', 'unitname']);
        const catalog = await buildCatalogRefs({ category, brand, unit });
        const stock = Math.max(
          0,
          toNumber(pick(row, ['openingquantity', 'quantity', 'stock', 'openingstock']))
        );

        const product = await Product.create({
          name,
          sku,
          barcode: String(pick(row, ['barcode', 'barcodeno'])).trim(),
          category: String(category || '').trim(),
          categoryId: catalog.categoryId,
          brand: String(brand || '').trim(),
          brandId: catalog.brandId,
          unit: catalog.unitName,
          unitId: catalog.unitId,
          description: String(pick(row, ['description', 'details'])).trim(),
          price: Math.max(0, toNumber(pick(row, ['sellingprice', 'price', 'saleprice']))),
          costPrice: Math.max(
            0,
            toNumber(pick(row, ['purchaseprice', 'costprice', 'cost', 'buyprice']))
          ),
          stock,
          lowStockThreshold: Math.max(
            0,
            toNumber(
              pick(row, ['minimumstock', 'minstock', 'lowstockthreshold', 'lowstock', 'reorderlevel']),
              5
            )
          ),
          isActive: true,
        });

        await recordOpening(product, req.user._id, stock);
        seenSkus.add(sku);
        result.created += 1;
      } catch (error) {
        result.failed += 1;
        result.errors.push({ row: rowNumber, message: error.message });
      }
    }

    res.json({ success: true, data: result });
  } catch (error) {
    next(error);
  }
};

export const downloadTemplate = (req, res) => {
  const headers = [
    'Name',
    'SKU',
    'Barcode',
    'Category',
    'Brand',
    'Unit',
    'Purchase Price',
    'Selling Price',
    'Opening Quantity',
    'Minimum Stock',
    'Description',
  ];
  const sample = [
    'Wireless Headphones',
    'WH-001',
    '1234567890',
    'Electronics',
    'SoundMax',
    'Pieces',
    250,
    400,
    1000,
    20,
    'Wireless over-ear headphones',
  ];

  const sheet = XLSX.utils.aoa_to_sheet([headers, sample]);
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, sheet, 'Products');
  const buffer = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' });

  res.setHeader(
    'Content-Type',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  );
  res.setHeader('Content-Disposition', 'attachment; filename="product-import-template.xlsx"');
  res.send(buffer);
};
