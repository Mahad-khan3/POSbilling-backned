import { Router } from 'express';
import {
  listStockHistory,
  adjustStock,
  getStockValuation,
  getStockAlerts,
  listStockProducts,
  getStockProductSummary,
  getStockProductHistory,
  getStockProductSales,
  getStockProductReturns,
  getStockProductPurchases,
} from '../controllers/stockController.js';

const router = Router();

router.get('/products', listStockProducts);
router.get('/products/:id/summary', getStockProductSummary);
router.get('/products/:id/history', getStockProductHistory);
router.get('/products/:id/sales', getStockProductSales);
router.get('/products/:id/returns', getStockProductReturns);
router.get('/products/:id/purchases', getStockProductPurchases);
router.get('/history', listStockHistory);
router.get('/valuation', getStockValuation);
router.get('/alerts', getStockAlerts);
router.post('/adjust', adjustStock);

export default router;
