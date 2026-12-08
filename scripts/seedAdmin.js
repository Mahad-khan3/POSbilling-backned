import dotenv from 'dotenv';
import { fileURLToPath } from 'url';
import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';
import User from '../src/models/User.js';

dotenv.config({ path: fileURLToPath(new URL('../.env', import.meta.url)) });

const { MONGO_URI, ADMIN_NAME, ADMIN_EMAIL, ADMIN_PASSWORD } = process.env;

if (!MONGO_URI || !ADMIN_EMAIL || !ADMIN_PASSWORD) {
  console.error('MONGO_URI, ADMIN_EMAIL and ADMIN_PASSWORD must be set in server/.env');
  process.exit(1);
}

try {
  await mongoose.connect(MONGO_URI);

  const existing = await User.countDocuments({ role: 'admin' });

  if (existing) {
    console.log('Admin account already exists - seed skipped');
    process.exit(0);
  }

  const passwordHash = await bcrypt.hash(ADMIN_PASSWORD, 12);

  await User.create({
    name: ADMIN_NAME || 'Admin',
    email: ADMIN_EMAIL.toLowerCase().trim(),
    password: passwordHash,
    role: 'admin',
    isActive: true,
  });

  console.log(`Admin created: ${ADMIN_EMAIL.toLowerCase().trim()}`);
  process.exit(0);
} catch (error) {
  console.error('Seed failed:', error.message);
  process.exit(1);
}
