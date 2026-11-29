const mongoose = require('mongoose');

const otpSchema = new mongoose.Schema({
  email: { type: String, required: true, lowercase: true, trim: true, index: true },
  otpHash: { type: String, required: true, select: false },
  purpose: { type: String, required: true, enum: ['register', 'reset'] },
  role: { type: String, required: true },
  attempts: { type: Number, required: true, default: 0, min: 0, max: 5 },
  createdAt: { type: Date, default: Date.now, expires: 300 }
}, { timestamps: false });

otpSchema.index({ email: 1, purpose: 1, role: 1 });

module.exports = mongoose.model('Otp', otpSchema);
