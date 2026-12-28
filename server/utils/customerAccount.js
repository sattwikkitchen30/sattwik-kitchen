const bcrypt = require('bcryptjs');

const DEFAULT_CUSTOMER_PASSWORD = 'hello@123';
const BCRYPT_ROUNDS = 12;

/**
 * Build password fields for every newly created admin-provisioned customer account.
 * Never store plain-text passwords; require password change on first login.
 */
function buildDefaultCustomerPasswordFields() {
  return {
    passwordHash: bcrypt.hashSync(DEFAULT_CUSTOMER_PASSWORD, BCRYPT_ROUNDS),
    mustChangePassword: true,
    tokenVersion: 0
  };
}

/**
 * Build a new Customer document payload with the default password and mandatory
 * first-login password change flag.
 */
function buildNewCustomerPayload({
  firstName,
  lastName,
  phone,
  email,
  area = '',
  address = ''
}) {
  return {
    firstName: String(firstName || '').trim(),
    lastName: String(lastName || '').trim() || 'Customer',
    phone: String(phone || '').trim(),
    email: String(email || '').trim().toLowerCase(),
    area: String(area || '').trim(),
    address: String(address || '').trim(),
    ...buildDefaultCustomerPasswordFields()
  };
}

/**
 * Find an existing customer by email (protecting their existing password & flags)
 * or create a new customer account with the default password `hello@123` and
 * `mustChangePassword: true`.
 */
async function findOrCreateCustomerWithDefaultPassword(CustomerModel, details) {
  const payload = buildNewCustomerPayload(details);

  if (typeof CustomerModel.findOne === 'function') {
    const existingByEmail = await CustomerModel.findOne({ email: payload.email });
    if (existingByEmail) {
      return { customer: existingByEmail, created: false };
    }
  }

  if (typeof CustomerModel.findOne === 'function' && typeof CustomerModel.create === 'function') {
    try {
      const created = await CustomerModel.create(payload);
      return { customer: created, created: true };
    } catch (error) {
      if (error && error.code === 11000) {
        const raced = await CustomerModel.findOne({ email: payload.email })
          || await CustomerModel.findOne({ email: payload.email, phone: payload.phone });
        if (raced) return { customer: raced, created: false };
      }
      throw error;
    }
  }

  // Fallback for lightweight unit-test mocks that only stub findOneAndUpdate
  try {
    const customer = await CustomerModel.findOneAndUpdate(
      { email: payload.email, phone: payload.phone },
      { $setOnInsert: payload },
      { new: true, upsert: true, setDefaultsOnInsert: true, runValidators: true }
    );
    return { customer, created: false };
  } catch (error) {
    if (error && error.code === 11000 && typeof CustomerModel.findOne === 'function') {
      const existing = await CustomerModel.findOne({ email: payload.email, phone: payload.phone });
      if (existing) return { customer: existing, created: false };
    }
    throw error;
  }
}

module.exports = {
  DEFAULT_CUSTOMER_PASSWORD,
  BCRYPT_ROUNDS,
  buildDefaultCustomerPasswordFields,
  buildNewCustomerPayload,
  findOrCreateCustomerWithDefaultPassword
};
