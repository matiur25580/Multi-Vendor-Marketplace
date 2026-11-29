const express = require('express');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const { publicRegistrationAllowed } = require('../utils/marketplacePolicy');
const { createOtpHash, otpHashMatches, OTP_MAX_ATTEMPTS } = require('../utils/otpSecurity');
const { authRateLimit } = require('../middleware/authRateLimit');
const User = require('../models/User');
const Otp = require('../models/Otp');
const sendEmail = require('../utils/sendEmail');
const r = express.Router();

const OTP_TTL_MS = 5 * 60 * 1000;
const genericRecoveryMessage = 'If an eligible account exists, instructions will be sent to its registered email address.';
const otpHtml = otp => `<div style="font-family:sans-serif"><h2>Marketplace Verification</h2><p>Your 6-digit OTP (valid 5 minutes):</p><h1 style="letter-spacing:8px">${otp}</h1></div>`;

function normalizeEmail(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

function validEmail(email) {
  return email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function validPassword(password) {
  return typeof password === 'string' && password.length >= 8 && password.length <= 128;
}

function makeUid(role, fullName, dob) {
  const roleInitial = ((role || 'x')[0] || 'X').toUpperCase();
  const parts = (fullName || '').trim().split(/\s+/);
  const first = ((parts[0] || 'X')[0] || 'X').toUpperCase();
  const last = ((parts[1] || 'X')[0] || 'X').toUpperCase();
  return `${roleInitial}${first}${last}${dob}`;
}

async function newOtp(email, purpose, role) {
  const otp = crypto.randomInt(100000, 1000000).toString();
  await Otp.deleteMany({ email, purpose, role });
  await Otp.create({ email, otpHash: createOtpHash(otp), purpose, role, attempts: 0, createdAt: new Date() });
  try {
    await sendEmail(email, purpose === 'register' ? 'Verify your Marketplace account' : 'Password Reset OTP', otpHtml(otp));
  } catch (error) {
    console.error('Unable to send authentication email:', error.message);
    await Otp.deleteMany({ email, purpose, role });
    throw new Error('Unable to send the verification email. Please try again later.');
  }
}

async function consumeOtp(email, purpose, submittedOtp, role) {
  const query = { email, purpose, attempts: { $lt: OTP_MAX_ATTEMPTS } };
  if (role) query.role = role;
  const record = await Otp.findOneAndUpdate(query, { $inc: { attempts: 1 } }, { new: true }).select('+otpHash');
  if (!record || !otpHashMatches(submittedOtp, record.otpHash)) return null;
  // Deleting by id and hash makes successful verification single-use, including concurrent requests.
  const consumed = await Otp.deleteOne({ _id: record._id, otpHash: record.otpHash });
  return consumed.deletedCount === 1 ? record : null;
}

const registrationThrottle = authRateLimit({ scope: 'register', maxRequests: 5 });
const verificationThrottle = authRateLimit({ scope: 'verify-register', maxRequests: 10 });
const resendThrottle = authRateLimit({ scope: 'resend-verification', maxRequests: 3 });
const loginThrottle = authRateLimit({ scope: 'login', maxRequests: 10 });
const recoveryThrottle = authRateLimit({ scope: 'password-recovery', maxRequests: 3 });
const resetThrottle = authRateLimit({ scope: 'password-reset', maxRequests: 10 });

r.post('/register', registrationThrottle, async (req, res) => {
  try {
    const fullName = typeof req.body.fullName === 'string' ? req.body.fullName.trim() : '';
    const email = normalizeEmail(req.body.email);
    const contact = typeof req.body.contact === 'string' ? req.body.contact.trim() : '';
    const dob = req.body.dob;
    const password = req.body.password;
    if (!publicRegistrationAllowed(req.body.role)) {
      return res.status(403).json({ msg: 'Public registration is limited to Buyer accounts. Seller and staff accounts must be provisioned by an administrator.' });
    }
    if (fullName.length < 2 || fullName.length > 100 || !validEmail(email)
      || contact.length < 5 || contact.length > 20 || !/^[0-9]{8}$/.test(dob || '')
      || !validPassword(password)) {
      return res.status(400).json({ msg: 'Provide a valid name, email, contact, DDMMYYYY date of birth, and password of 8 to 128 characters.' });
    }
    const role = 'buyer';
    const existing = await User.findOne({ email, role });
    if (existing && existing.isVerified) {
      return res.status(400).json({ msg: 'This email already registered for this role' });
    }
    if (existing) {
      await newOtp(email, 'register', role);
      return res.json({ msg: 'Account already exists but not verified. A new OTP was sent to email.' });
    }
    const uniqueId = makeUid(role, fullName, dob);
    await User.create({
      fullName, email, contact, dob, role,
      password: await bcrypt.hash(password, 12),
      uniqueId, isVerified: false
    });
    await newOtp(email, 'register', role);
    return res.status(201).json({ msg: 'Registered! OTP sent to email', uniqueId });
  } catch (error) {
    if (error?.code === 11000) return res.status(409).json({ msg: 'An account with these details already exists.' });
    console.error('Registration failed:', error.message);
    return res.status(500).json({ msg: 'Unable to complete registration. Please try again.' });
  }
});

r.post('/verify-register', verificationThrottle, async (req, res) => {
  try {
    const email = normalizeEmail(req.body.email);
    const otp = req.body.otp;
    if (!validEmail(email) || typeof otp !== 'string' || !/^[0-9]{6}$/.test(otp)) {
      return res.status(400).json({ msg: 'Enter a valid email and six-digit OTP.' });
    }
    const role = req.body.role || 'buyer';
    const record = await consumeOtp(email, 'register', otp, role);
    if (!record) return res.status(400).json({ msg: 'Invalid, expired, or exhausted OTP. Request a new code.' });
    const user = await User.findOne({ email, role: record.role });
    if (!user) return res.status(400).json({ msg: 'User not found' });
    user.isVerified = true;
    await user.save();
    return res.json({ msg: 'Account verified successfully!', uniqueId: user.uniqueId, email: user.email, role: user.role, fullName: user.fullName });
  } catch (error) {
    console.error('Registration verification failed:', error.message);
    return res.status(500).json({ msg: 'Unable to verify this account. Please try again.' });
  }
});

r.post('/resend-verification', resendThrottle, async (req, res) => {
  try {
    const email = normalizeEmail(req.body.email);
    if (!validEmail(email)) return res.status(400).json({ msg: 'Enter a valid email address.' });
    const user = await User.findOne({ email, role: 'buyer' });
    if (!user || user.isVerified) return res.json({ msg: genericRecoveryMessage });
    await newOtp(email, 'register', 'buyer');
    return res.json({ msg: 'A new verification code was sent if the account is eligible.' });
  } catch (error) {
    console.error('Verification resend failed:', error.message);
    return res.status(500).json({ msg: 'Unable to process this request. Please try again.' });
  }
});

r.post('/login', loginThrottle, async (req, res) => {
  try {
    const emailOrId = typeof req.body.email === 'string' ? req.body.email.trim() : '';
    const { password, role } = req.body;
    if (!emailOrId || typeof password !== 'string' || !role) {
      return res.status(400).json({ msg: 'Email or unique ID, password, and role are required.' });
    }
    const user = await User.findOne({
      role,
      $or: [{ email: normalizeEmail(emailOrId) }, { uniqueId: emailOrId.toUpperCase() }]
    });
    if (!user) return res.status(400).json({ msg: 'Invalid credentials' });
    if (!user.isVerified) return res.status(400).json({ msg: 'Please verify OTP first' });
    if (user.isBlocked) return res.status(403).json({ msg: 'Account blocked by admin. Contact support.' });
    const matches = await bcrypt.compare(password, user.password);
    if (!matches) return res.status(400).json({ msg: 'Invalid credentials' });
    const token = jwt.sign({ id: user._id, role: user.role }, process.env.JWT_SECRET, { expiresIn: '7d' });
    return res.json({ msg: 'Login successful', token, user: { fullName: user.fullName, email: user.email, role: user.role, uniqueId: user.uniqueId } });
  } catch (error) {
    console.error('Login failed:', error.message);
    return res.status(500).json({ msg: 'Unable to log in. Please try again.' });
  }
});

async function forgotHandler(req, res) {
  try {
    const email = normalizeEmail(req.body.email);
    if (!validEmail(email)) return res.status(400).json({ msg: 'Enter a valid email address.' });
    const query = { email };
    if (req.body.role) query.role = req.body.role;
    const user = await User.findOne(query);
    if (user) await newOtp(email, 'reset', user.role);
    return res.json({ msg: genericRecoveryMessage });
  } catch (error) {
    console.error('Password recovery request failed:', error.message);
    return res.status(500).json({ msg: 'Unable to process this request. Please try again.' });
  }
}
r.post('/forgot-password', recoveryThrottle, forgotHandler);
r.post('/send-otp', recoveryThrottle, forgotHandler);

r.post('/reset-password', resetThrottle, async (req, res) => {
  try {
    const email = normalizeEmail(req.body.email);
    const { otp, newPassword, role } = req.body;
    if (!validEmail(email) || typeof otp !== 'string' || !/^[0-9]{6}$/.test(otp) || !validPassword(newPassword)) {
      return res.status(400).json({ msg: 'Enter a valid email, six-digit OTP, and a new password of 8 to 128 characters.' });
    }
    const record = await consumeOtp(email, 'reset', otp, role);
    if (!record) return res.status(400).json({ msg: 'Invalid, expired, or exhausted OTP. Request a new code.' });
    const user = await User.findOne({ email, role: record.role });
    if (!user) return res.status(400).json({ msg: 'User not found' });
    if (await bcrypt.compare(newPassword, user.password)) {
      return res.status(400).json({ msg: 'This is your current password. Please enter a different password.' });
    }
    user.password = await bcrypt.hash(newPassword, 12);
    await user.save();
    return res.json({ msg: 'Password reset successful!' });
  } catch (error) {
    console.error('Password reset failed:', error.message);
    return res.status(500).json({ msg: 'Unable to reset the password. Please try again.' });
  }
});

module.exports = r;
