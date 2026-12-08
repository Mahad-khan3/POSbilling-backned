import { Router } from 'express';
import {
  createWorker,
  deleteWorker,
  listWorkers,
  updateWorker,
} from '../controllers/workerController.js';

const router = Router();

router.get('/', listWorkers);
router.post('/', createWorker);
router.patch('/:id', updateWorker);
router.delete('/:id', deleteWorker);

export default router;
