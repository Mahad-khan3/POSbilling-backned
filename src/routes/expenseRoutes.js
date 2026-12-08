import { Router } from 'express';
import {
  createExpense,
  deleteExpense,
  getExpenseSummary,
  listExpenses,
  restoreExpense,
  updateExpense,
} from '../controllers/expenseController.js';

const router = Router();

router.get('/summary', getExpenseSummary);
router.get('/', listExpenses);
router.post('/', createExpense);
router.patch('/:id', updateExpense);
router.delete('/:id', deleteExpense);
router.patch('/:id/restore', restoreExpense);

export default router;
