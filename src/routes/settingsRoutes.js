import { Router } from 'express';
import {
  createBackup,
  getSettingsHandler,
  listActivity,
  restoreBackup,
  updateSettings,
  uploadLogo,
} from '../controllers/settingsController.js';
import { uploadSettingsLogo } from '../middleware/upload.js';

const router = Router();

router.get('/activity', listActivity);
router.get('/backup', createBackup);
router.post('/restore', restoreBackup);
router.put('/logo', uploadSettingsLogo, uploadLogo);
router.get('/', getSettingsHandler);
router.put('/', updateSettings);

export default router;
