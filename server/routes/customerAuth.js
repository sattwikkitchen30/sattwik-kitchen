const router = require('express').Router();
const bcrypt = require('bcryptjs');
const Customer = require('../models/Customer');
const { signCustomerToken, customerAuthRequired } = require('../middleware/customerAuth');

function splitName(name = '') {
  const parts = String(name).trim().split(/\s+/).filter(Boolean);
  return { firstName: parts.shift() || '', lastName: parts.join(' ') || 'Customer' };
}

function publicCustomer(customer) {
  return {
    id: customer._id,
    firstName: customer.firstName,
    lastName: customer.lastName,
    name: [customer.firstName, customer.lastName].filter(Boolean).join(' ') || 'Customer',
    email: customer.email,
    phone: customer.phone,
    address: customer.address || '',
    area: customer.area || '',
    deliveryAddress: customer.address || '',
    deliveryArea: customer.area || '',
    mustChangePassword: Boolean(customer.mustChangePassword)
  };
}

router.post('/signup', async (req, res) => {
  const { name, email, phone, password, address, area = '' } = req.body || {};
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (!name || !cleanEmail.includes('@') || !phone || String(password || '').length < 8) {
    return res.status(400).json({ message: 'Name, valid email, phone, and an 8-character password are required.' });
  }

  const existing = await Customer.findOne({ email: cleanEmail }).select('+passwordHash');
  if (existing?.passwordHash) return res.status(409).json({ message: 'An account already exists for this email.' });

  const { firstName, lastName } = splitName(name);
  const customer = existing || new Customer({ email: cleanEmail });
  customer.firstName = firstName;
  customer.lastName = lastName;
  customer.phone = String(phone).trim();
  customer.address = String(address || '').trim();
  customer.area = String(area).trim();
  customer.passwordHash = bcrypt.hashSync(String(password), 12);
  await customer.save();

  res.status(201).json({ token: signCustomerToken(customer), customer: publicCustomer(customer) });
});

router.post('/login', async (req, res) => {
  const { email, password } = req.body || {};
  const cleanEmail = String(email || '').trim().toLowerCase();
  const rawPassword = String(password || '');
  const candidates = await Customer.find({ email: cleanEmail })
    .select('+passwordHash')
    .sort({ updatedAt: -1, createdAt: -1 });
  const customer = candidates.find(
    (candidate) => candidate && candidate.passwordHash && bcrypt.compareSync(rawPassword, candidate.passwordHash)
  );
  if (!customer) {
    return res.status(401).json({ message: 'Invalid email or password.' });
  }
  res.json({ token: signCustomerToken(customer), customer: publicCustomer(customer) });
});

router.get('/me', customerAuthRequired, (req, res) => res.json({ customer: publicCustomer(req.customer) }));
router.post('/logout', customerAuthRequired, (req, res) => res.json({ message: 'Logged out' }));

async function updateCustomerProfile(req, res) {
  try {
    if (!req.customer || !req.customer._id) {
      return res.status(401).json({ message: 'Customer authentication required' });
    }
    const customerId = req.customer._id;
    const customer = await Customer.findById(customerId);
    if (!customer) {
      return res.status(404).json({ message: 'Customer account no longer exists' });
    }

    const { name, firstName: rawFirstName, lastName: rawLastName, phone: rawPhone, email: rawEmail, area: rawArea, address: rawAddress } = req.body || {};

    let firstName = rawFirstName !== undefined ? String(rawFirstName).trim() : undefined;
    let lastName = rawLastName !== undefined ? String(rawLastName).trim() : undefined;

    if (name !== undefined) {
      const trimmedName = String(name).trim();
      if (!trimmedName) {
        return res.status(400).json({ message: 'Name is required.' });
      }
      const parts = trimmedName.split(/\s+/).filter(Boolean);
      firstName = parts[0];
      lastName = parts.slice(1).join(' ') || customer.lastName || parts[0];
    }

    if (firstName !== undefined) {
      if (!firstName) return res.status(400).json({ message: 'First name is required.' });
      customer.firstName = firstName;
    }
    if (lastName !== undefined) {
      if (!lastName) return res.status(400).json({ message: 'Last name is required.' });
      customer.lastName = lastName;
    }

    if (rawPhone !== undefined) {
      const phone = String(rawPhone).trim();
      if (!phone) {
        return res.status(400).json({ message: 'Phone number is required.' });
      }
      if (!/^[\d+\-()\s]{7,40}$/.test(phone) || !/\d/.test(phone)) {
        return res.status(400).json({ message: 'Please enter a valid phone number.' });
      }
      customer.phone = phone;
    }

    if (rawEmail !== undefined) {
      const email = String(rawEmail).trim().toLowerCase();
      if (!email) {
        return res.status(400).json({ message: 'Email address is required.' });
      }
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return res.status(400).json({ message: 'Please enter a valid email address.' });
      }
      customer.email = email;
    }

    const rawAreaValue = rawArea !== undefined ? rawArea : req.body?.deliveryArea;
    if (rawAreaValue !== undefined) {
      customer.area = String(rawAreaValue).trim();
    }

    const rawAddressValue = rawAddress !== undefined ? rawAddress : req.body?.deliveryAddress;
    if (rawAddressValue !== undefined) {
      customer.address = String(rawAddressValue).trim();
    }

    // Check for duplicate conflicts with other customers
    const existingConflict = await Customer.findOne({
      _id: { $ne: customer._id },
      email: customer.email,
      phone: customer.phone
    }).lean();

    if (existingConflict) {
      return res.status(409).json({ message: 'A customer with this email and phone number already exists.' });
    }

    await customer.save();

    try {
      const mongoose = require('mongoose');
      const Order = require('../models/Order');
      if (mongoose.connection && mongoose.connection.readyState === 1 && Order && typeof Order.updateMany === 'function') {
        const orderUpdateFields = {
          'customerSnapshot.firstName': customer.firstName,
          'customerSnapshot.lastName': customer.lastName,
          'customerSnapshot.phone': customer.phone,
          'customerSnapshot.email': customer.email,
          'customerSnapshot.area': customer.area,
          'customerSnapshot.address': customer.address
        };
        if (customer.address) {
          orderUpdateFields.deliveryAddress = customer.address;
        }
        await Order.updateMany(
          { $or: [{ customer: customer._id }, { customerId: customer._id }] },
          { $set: orderUpdateFields }
        );
      }
    } catch (_orderSyncErr) {
      // Don't fail customer profile update if order synchronization throws
    }

    const token = signCustomerToken(customer);
    return res.json({
      message: 'Profile updated successfully',
      customer: publicCustomer(customer),
      token
    });
  } catch (err) {
    if (err.code === 11000) {
      return res.status(409).json({ message: 'A customer with this email and phone number already exists.' });
    }
    if (err.name === 'ValidationError') {
      return res.status(400).json({ message: Object.values(err.errors).map((e) => e.message).join(', ') });
    }
    console.error('[customerAuth] update profile failed:', err.message);
    return res.status(500).json({ message: 'Could not update profile' });
  }
}

router.put('/profile', customerAuthRequired, updateCustomerProfile);
router.put('/me', customerAuthRequired, updateCustomerProfile);

router.post('/change-password', customerAuthRequired, async (req, res) => {
  try {
    const { currentPassword, newPassword, confirmPassword } = req.body || {};
    const next = String(newPassword || '');
    const confirm = confirmPassword === undefined ? next : String(confirmPassword);

    if (!String(currentPassword || '')) return res.status(400).json({ message: 'Current password is required.' });
    if (next.length < 8) {
      return res.status(400).json({ message: 'New password must be at least 8 characters long.' });
    }
    if (next !== confirm) return res.status(400).json({ message: 'New passwords do not match.' });

    const customer = await Customer.findById(req.customer._id).select('+passwordHash');
    if (!customer) return res.status(401).json({ message: 'Customer account no longer exists.' });

    if (!customer.passwordHash || !bcrypt.compareSync(String(currentPassword), customer.passwordHash)) {
      return res.status(401).json({ message: 'Current password is incorrect.' });
    }
    if (bcrypt.compareSync(next, customer.passwordHash)) {
      return res.status(400).json({ message: 'New password must be different from current password.' });
    }

    customer.passwordHash = bcrypt.hashSync(next, 12);
    customer.passwordChangedAt = new Date();
    customer.mustChangePassword = false;
    customer.tokenVersion = (customer.tokenVersion || 0) + 1;
    await customer.save();

    const freshToken = signCustomerToken(customer);
    res.json({
      message: 'Password updated successfully.',
      customer: publicCustomer(customer),
      token: freshToken
    });
  } catch (err) {
    console.error('[customerAuth] change password failed:', err.message);
    res.status(500).json({ message: 'Could not update password.' });
  }
});

router.updateCustomerProfile = updateCustomerProfile;
module.exports = router;
