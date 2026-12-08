import { Router } from 'express';
import * as productController from '../controllers/productController.js';
import { uploadProductImage, uploadExcelFile } from '../middleware/upload.js';

const router = Router();

router.get('/', productController.listProducts);
router.get('/template', productController.downloadTemplate);
router.post('/import', uploadExcelFile, productController.importProducts);
router.post('/', uploadProductImage, productController.createProduct);
router.get('/:id', productController.getProduct);
router.patch('/:id', uploadProductImage, productController.updateProduct);
router.post('/:id/duplicate', productController.duplicateProduct);
router.post('/:id/restore', productController.restoreProduct);
router.delete('/:id/permanent', productController.deleteProduct);
router.delete('/:id', productController.archiveProduct);

export default router;
