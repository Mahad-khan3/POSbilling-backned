import { Router } from 'express';
import {
  createSupplier,
  deleteSupplier,
  getSupplier,
  listSuppliers,
  paySupplier,
  updateSupplier,
} from '../controllers/supplierController.js';

const router = Router();

router.get('/', listSuppliers);
router.post('/', createSupplier);
router.get('/:id', getSupplier);
router.patch('/:id', updateSupplier);
router.delete('/:id', deleteSupplier);
router.post('/:id/pay', paySupplier);

export default router;
