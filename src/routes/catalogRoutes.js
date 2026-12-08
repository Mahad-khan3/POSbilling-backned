import { Router } from 'express';
import {
  categoryController,
  brandController,
  unitController,
} from '../controllers/catalogController.js';

const buildRouter = (controller) => {
  const router = Router();
  router.get('/', controller.list);
  router.post('/', controller.create);
  router.patch('/:id', controller.update);
  router.delete('/:id', controller.remove);
  return router;
};

export const categoryRoutes = buildRouter(categoryController);
export const brandRoutes = buildRouter(brandController);
export const unitRoutes = buildRouter(unitController);
