import mongoose from 'mongoose';

export const WORKER_ROLES = ['salesman', 'worker', 'cashier', 'manager', 'other'];

const workerSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    designation: { type: String, enum: WORKER_ROLES, default: 'salesman' },
    phone: { type: String, default: '', trim: true },
    email: { type: String, default: '', lowercase: true, trim: true },
    address: { type: String, default: '', trim: true },
    salary: { type: Number, default: 0, min: 0 },
    joinDate: { type: Date, default: Date.now },
    notes: { type: String, default: '', trim: true },
    isActive: { type: Boolean, default: true },
  },
  { timestamps: true }
);

workerSchema.index({ name: 1 });

export default mongoose.model('Worker', workerSchema);
