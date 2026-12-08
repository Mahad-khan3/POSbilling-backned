import { Router } from 'express';
import authRoutes from './authRoutes.js';
import dashboardRoutes from './dashboardRoutes.js';
import productRoutes from './productRoutes.js';
import stockRoutes from './stockRoutes.js';
import salesRoutes from './salesRoutes.js';
import customerRoutes from './customerRoutes.js';
import purchaseRoutes from './purchaseRoutes.js';
import supplierRoutes from './supplierRoutes.js';
import expenseRoutes from './expenseRoutes.js';
import reportRoutes from './reportRoutes.js';
import settingsRoutes from './settingsRoutes.js';
import workerRoutes from './workerRoutes.js';
import { categoryRoutes, brandRoutes, unitRoutes } from './catalogRoutes.js';
import { protect, authorize } from '../middleware/auth.js';

const router = Router();
const adminOnly = [protect, authorize('admin')];

router.get('/', (req, res) => {
  res.json({ success: true, message: 'API root' });
});

router.use('/auth', authRoutes);
router.use('/dashboard', ...adminOnly, dashboardRoutes);
router.use('/products', ...adminOnly, productRoutes);
router.use('/stock', ...adminOnly, stockRoutes);
router.use('/sales', ...adminOnly, salesRoutes);
router.use('/customers', ...adminOnly, customerRoutes);
router.use('/purchases', ...adminOnly, purchaseRoutes);
router.use('/suppliers', ...adminOnly, supplierRoutes);
router.use('/expenses', ...adminOnly, expenseRoutes);
router.use('/reports', ...adminOnly, reportRoutes);
router.use('/settings', ...adminOnly, settingsRoutes);
router.use('/categories', ...adminOnly, categoryRoutes);
router.use('/brands', ...adminOnly, brandRoutes);
router.use('/units', ...adminOnly, unitRoutes);
router.use('/workers', ...adminOnly, workerRoutes);

export default router;
