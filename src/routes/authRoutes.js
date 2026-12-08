import { Router } from 'express';
import { login, getMe, logout, changePassword } from '../controllers/authController.js';
import { protect } from '../middleware/auth.js';

const router = Router();

router.post('/login', login);
router.get('/me', protect, getMe);
router.post('/logout', logout);
router.patch('/change-password', protect, changePassword);

export default router;
