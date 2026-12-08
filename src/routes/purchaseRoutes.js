import { Router } from 'express';
import {
  createPurchase,
  createPurchaseReturn,
  getPurchase,
  getPurchaseSummary,
  listPurchaseReturns,
  listPurchases,
  receivePurchase,
  recordPurchasePayment,
} from '../controllers/purchaseController.js';

const router = Router();

router.get('/summary', getPurchaseSummary);
router.get('/returns', listPurchaseReturns);
router.get('/', listPurchases);
router.post('/', createPurchase);
router.get('/:id', getPurchase);
router.post('/:id/receive', receivePurchase);
router.patch('/:id/payment', recordPurchasePayment);
router.post('/:id/returns', createPurchaseReturn);

export default router;
