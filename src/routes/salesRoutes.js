import { Router } from 'express';
import {
  cancelSale,
  createReturn,
  createSale,
  getSale,
  getSalesSummary,
  listReturns,
  listSales,
  recordPayment,
} from '../controllers/salesController.js';

const router = Router();

router.get('/summary', getSalesSummary);
router.get('/returns', listReturns);
router.get('/', listSales);
router.post('/', createSale);
router.get('/:id', getSale);
router.post('/:id/cancel', cancelSale);
router.post('/:id/returns', createReturn);
router.patch('/:id/payment', recordPayment);

export default router;
