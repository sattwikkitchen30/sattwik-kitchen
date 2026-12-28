'use strict';

const fs = require('fs');
const path = require('path');
const bcrypt = require('bcryptjs');
const { BCRYPT_ROUNDS } = require('./customerAccount');

const MIGRATION_KEY = 'reset-existing-customers-default-password-Hello123-v2';
const MIGRATION_DEFAULT_PASSWORD = 'Hello@123';

/**
 * Redact username and password from MongoDB connection URIs before displaying or recording.
 */
function sanitizeMongoUri(uri) {
  const raw = String(uri || '').trim();
  if (!raw) return 'unknown';
  try {
    const parsed = new URL(raw);
    if (parsed.username || parsed.password) {
      parsed.username = '***';
      parsed.password = '***';
    }
    parsed.search = '';
    return parsed.toString();
  } catch (_err) {
    return raw
      .replace(/(\/\/)([^/@:]+):([^/@]+)@/, '$1***:***@')
      .replace(/(\/\/)([^/@]+)@/, '$1***@')
      .split('?')[0];
  }
}

function isLocalMongoUri(uri) {
  const raw = String(uri || '').trim();
  if (!raw) return false;
  const lower = raw.toLowerCase();
  if (lower.includes('127.0.0.1') || lower.includes('localhost') || lower.includes('[::1]')) {
    return true;
  }
  try {
    const parsed = new URL(raw);
    const dbName = parsed.pathname.replace(/^\/+/, '').toLowerCase();
    if (dbName === 'sattwik-kitchen-test' || dbName === 'sattwik-kitchen-migration-spec-test') {
      return true;
    }
  } catch (_err) {
    if (lower.includes('sattwik-kitchen-test') || lower.includes('sattwik-kitchen-migration-spec-test')) {
      return true;
    }
  }
  return false;
}

function buildSafeTimestamp() {
  return new Date().toISOString().replace(/[:.]/g, '-');
}

/**
 * Classify a Customer document strictly by its actual stored auth fields into
 * mutually exclusive categories rather than trusting MigrationState alone.
 *
 * Returns one of 5 mutually exclusive classifications:
 * - 'already_changed_post_migration': completed post-migration password change (or post-migration signup)
 * - 'already_default_and_forced': already has bcrypt hash of `Hello@123` and `mustChangePassword: true`
 * - 'needs_flag_only': already has `Hello@123` hash but `mustChangePassword` is false
 * - 'missing_password_hash': passwordHash is empty or missing
 * - 'legacy_password_reset': has a non-empty pre-migration passwordHash that does not match `Hello@123`
 */
function classifyCustomerAccount(customer, migrationState = null) {
  if (!customer) return 'skip';

  const migrationStartedAt = migrationState?.startedAt || null;
  const migrationCompletedAt = migrationState?.status === 'completed' ? migrationState?.completedAt : null;

  const hasChangedPostMigration = Boolean(
    migrationStartedAt
    && customer.passwordChangedAt
    && new Date(customer.passwordChangedAt) >= new Date(migrationStartedAt)
    && customer.mustChangePassword === false
  );
  if (hasChangedPostMigration) {
    return 'already_changed_post_migration';
  }

  const hash = typeof customer.passwordHash === 'string' ? customer.passwordHash : '';
  const createdAfterCompletionWithPassword = Boolean(
    migrationCompletedAt
    && customer.createdAt
    && new Date(customer.createdAt) > new Date(migrationCompletedAt)
    && hash
  );
  if (createdAfterCompletionWithPassword) {
    return 'already_changed_post_migration';
  }

  if (!hash) {
    return 'missing_password_hash';
  }

  let matchesDefault = false;
  try {
    matchesDefault = bcrypt.compareSync(MIGRATION_DEFAULT_PASSWORD, hash);
  } catch (_err) {
    matchesDefault = false;
  }

  if (matchesDefault) {
    return customer.mustChangePassword ? 'already_default_and_forced' : 'needs_flag_only';
  }

  return 'legacy_password_reset';
}

function accountNeedsModification(classification) {
  return (
    classification === 'missing_password_hash'
    || classification === 'legacy_password_reset'
    || classification === 'needs_flag_only'
  );
}

/**
 * Create a full pre-migration JSON backup of the Customer collection.
 * Never logs customer PII, plaintext passwords, or password hashes.
 */
async function createCustomerBackup({ CustomerModel, backupDir, dbName = '', targetDatabase = '' }) {
  if (!CustomerModel) throw new Error('Customer model is required for backup.');
  if (!backupDir) throw new Error('Backup directory is required.');

  fs.mkdirSync(backupDir, { recursive: true });
  const customers = await CustomerModel.find({})
    .select('+passwordHash')
    .sort({ _id: 1 })
    .lean();

  const safeDb = String(dbName || 'sattwik-kitchen').replace(/[^a-zA-Z0-9_-]/g, '_');
  const fileName = `customers-backup-${safeDb}-${buildSafeTimestamp()}.json`;
  const backupFile = path.join(backupDir, fileName);
  const tmpFile = `${backupFile}.tmp`;

  const payload = {
    migrationKey: MIGRATION_KEY,
    createdAt: new Date().toISOString(),
    dbName: String(dbName || ''),
    targetDatabase: sanitizeMongoUri(targetDatabase),
    totalCustomers: customers.length,
    customers
  };

  fs.writeFileSync(tmpFile, JSON.stringify(payload, null, 2), { mode: 0o600 });
  fs.renameSync(tmpFile, backupFile);

  const verified = JSON.parse(fs.readFileSync(backupFile, 'utf8'));
  if (!verified || !Array.isArray(verified.customers) || verified.customers.length !== customers.length) {
    throw new Error('Backup verification failed after writing file.');
  }

  return {
    backupFile,
    recordCount: customers.length
  };
}

/**
 * Inspect every Customer record and migration state without mutating any documents.
 * Does NOT blindly trust a completion marker if any existing customer still lacks `hello@123`.
 */
async function runDryRun({
  CustomerModel,
  MigrationStateModel,
  AdminModel = null,
  DeliveryMemberModel = null,
  dbName = '',
  targetDatabase = ''
}) {
  const existingState = await MigrationStateModel.findOne({ key: MIGRATION_KEY }).lean();

  const customers = await CustomerModel.find({})
    .select('_id email passwordHash mustChangePassword passwordChangedAt createdAt')
    .sort({ _id: 1 })
    .lean();

  let missingPasswordHashCount = 0;
  let legacyPasswordResetCount = 0;
  let needsFlagOnlyCount = 0;
  let alreadyDefaultAndForcedCount = 0;
  let alreadyChangedPostMigrationCount = 0;

  const seenCustomerIds = new Set();
  const resetCustomerIds = new Set();
  const customerClassifications = [];

  for (const customer of customers) {
    const customerId = String(customer._id);
    if (seenCustomerIds.has(customerId)) continue;
    seenCustomerIds.add(customerId);

    const classification = classifyCustomerAccount(customer, existingState);
    const willBeModified = accountNeedsModification(classification);

    if (classification === 'missing_password_hash') missingPasswordHashCount += 1;
    else if (classification === 'legacy_password_reset') legacyPasswordResetCount += 1;
    else if (classification === 'needs_flag_only') needsFlagOnlyCount += 1;
    else if (classification === 'already_default_and_forced') alreadyDefaultAndForcedCount += 1;
    else if (classification === 'already_changed_post_migration') alreadyChangedPostMigrationCount += 1;

    if (willBeModified) {
      resetCustomerIds.add(customerId);
    }

    customerClassifications.push({
      customerId,
      email: customer.email || '',
      classification,
      willBeModified
    });
  }

  const adminCount = AdminModel && typeof AdminModel.countDocuments === 'function'
    ? await AdminModel.countDocuments({})
    : null;
  const deliveryMemberCount = DeliveryMemberModel && typeof DeliveryMemberModel.countDocuments === 'function'
    ? await DeliveryMemberModel.countDocuments({})
    : null;

  const accountsToReset = missingPasswordHashCount + legacyPasswordResetCount + needsFlagOnlyCount;
  const accountsUnchanged = alreadyDefaultAndForcedCount + alreadyChangedPostMigrationCount;
  const breakdownSum = accountsToReset + accountsUnchanged;

  return {
    dryRun: true,
    migrationKey: MIGRATION_KEY,
    databaseName: dbName || CustomerModel.db?.name || 'unknown',
    targetDatabase: sanitizeMongoUri(targetDatabase),
    collectionName: CustomerModel.collection?.name || 'customers',
    migrationStatus: existingState?.status || 'not_started',
    completedAt: existingState?.completedAt || null,
    totalCustomers: customers.length,
    accountsToReset,
    accountsUnchanged,
    breakdown: {
      missingPasswordHash: missingPasswordHashCount,
      legacyPasswordReset: legacyPasswordResetCount,
      needsFlagOnly: needsFlagOnlyCount,
      alreadyDefaultAndForced: alreadyDefaultAndForcedCount,
      alreadyChangedPostMigration: alreadyChangedPostMigrationCount
    },
    verification: {
      categoriesMutuallyExclusive: true,
      breakdownSum,
      breakdownMatchesTotal: breakdownSum === customers.length,
      uniqueCustomerIdsToReset: resetCustomerIds.size,
      accountsToResetMatchesUniqueIds: resetCustomerIds.size === accountsToReset
    },
    customers: customerClassifications,
    previouslyResetCount: existingState?.resetCount || 0,
    existingBackupFile: existingState?.backupFile || '',
    lastProcessedCustomerId: existingState?.lastProcessedCustomerId ? String(existingState.lastProcessedCustomerId) : null,
    cutoffCustomerId: existingState?.cutoffCustomerId ? String(existingState.cutoffCustomerId) : null,
    protectedAccounts: {
      admins: adminCount,
      deliveryMembers: deliveryMemberCount,
      willBeModified: 0
    }
  };
}

/**
 * Safely execute the one-time customer password reset (hello@123 + mustChangePassword: true).
 * Always inspects actual Customer records so partial/missed accounts are repaired without
 * overwriting customers who already completed their post-migration password change.
 */
async function executeOneTimePasswordReset({
  CustomerModel,
  MigrationStateModel,
  backupDir,
  dbName = '',
  targetDatabase = '',
  hashFn = null,
  simulateFailureAfterCount = null
}) {
  const sanitizedTarget = sanitizeMongoUri(targetDatabase);
  let state = await MigrationStateModel.findOne({ key: MIGRATION_KEY });

  const allCustomers = await CustomerModel.find({})
    .select('_id passwordHash mustChangePassword passwordChangedAt tokenVersion createdAt')
    .sort({ _id: 1 })
    .lean();

  const pendingCustomers = [];
  for (const customer of allCustomers) {
    const classification = classifyCustomerAccount(customer, state);
    if (accountNeedsModification(classification)) {
      pendingCustomers.push({ customer, classification });
    }
  }

  if (state && state.status === 'completed' && pendingCustomers.length === 0) {
    return {
      alreadyCompleted: true,
      skipped: true,
      migrationKey: MIGRATION_KEY,
      targetDatabase: sanitizedTarget,
      completedAt: state.completedAt,
      totalCustomers: allCustomers.length,
      resetCount: 0,
      previouslyResetCount: state.resetCount,
      backupFile: state.backupFile
    };
  }

  const latestCustomer = allCustomers.length ? allCustomers[allCustomers.length - 1] : null;
  const cutoffCustomerId = latestCustomer?._id || null;

  if (!state) {
    const backup = await createCustomerBackup({
      CustomerModel,
      backupDir,
      dbName,
      targetDatabase: sanitizedTarget
    });

    if (pendingCustomers.length === 0) {
      state = await MigrationStateModel.create({
        key: MIGRATION_KEY,
        status: 'completed',
        startedAt: new Date(),
        completedAt: new Date(),
        backupFile: backup.backupFile,
        targetDatabase: sanitizedTarget,
        totalCustomers: allCustomers.length,
        resetCount: 0,
        skippedCount: allCustomers.length,
        cutoffCustomerId,
        lastProcessedCustomerId: cutoffCustomerId
      });
      return {
        alreadyCompleted: false,
        resumed: false,
        migrationKey: MIGRATION_KEY,
        targetDatabase: sanitizedTarget,
        totalCustomers: allCustomers.length,
        resetCount: 0,
        backupFile: backup.backupFile,
        completedAt: state.completedAt
      };
    }

    state = await MigrationStateModel.create({
      key: MIGRATION_KEY,
      status: 'in_progress',
      startedAt: new Date(),
      backupFile: backup.backupFile,
      targetDatabase: sanitizedTarget,
      totalCustomers: allCustomers.length,
      resetCount: 0,
      skippedCount: allCustomers.length - pendingCustomers.length,
      cutoffCustomerId,
      lastProcessedCustomerId: null
    });
  } else {
    // Resuming an interrupted run or repairing accounts still missing default password
    if (!state.backupFile || !fs.existsSync(state.backupFile)) {
      if (!state.lastProcessedCustomerId || state.status === 'completed') {
        const recoveryBackup = await createCustomerBackup({
          CustomerModel,
          backupDir,
          dbName,
          targetDatabase: sanitizedTarget
        });
        state.backupFile = recoveryBackup.backupFile;
      } else {
        throw new Error('Cannot safely resume interrupted migration: pre-migration backup file is missing.');
      }
    }
    state.status = 'in_progress';
    state.lastError = '';
    state.totalCustomers = allCustomers.length;
    if (cutoffCustomerId) state.cutoffCustomerId = cutoffCustomerId;
    await state.save();
  }

  const computeHash = typeof hashFn === 'function'
    ? hashFn
    : () => bcrypt.hash(MIGRATION_DEFAULT_PASSWORD, BCRYPT_ROUNDS);

  let resetInThisRun = 0;
  try {
    for (const { customer, classification } of pendingCustomers) {
      if (
        Number.isInteger(simulateFailureAfterCount)
        && simulateFailureAfterCount >= 0
        && resetInThisRun >= simulateFailureAfterCount
      ) {
        throw new Error('Simulated migration interruption for checkpoint recovery verification.');
      }

      const updateSet = {
        mustChangePassword: true,
        tokenVersion: (customer.tokenVersion || 0) + 1
      };
      if (classification === 'missing_password_hash' || classification === 'legacy_password_reset') {
        updateSet.passwordHash = await computeHash(customer);
      }

      await CustomerModel.updateOne(
        { _id: customer._id },
        { $set: updateSet }
      );

      resetInThisRun += 1;
      state.resetCount += 1;
      state.lastProcessedCustomerId = customer._id;
      await state.save();
    }

    state.status = 'completed';
    state.completedAt = new Date();
    state.lastError = '';
    await state.save();

    return {
      alreadyCompleted: false,
      resumed: state.resetCount > resetInThisRun,
      migrationKey: MIGRATION_KEY,
      targetDatabase: sanitizedTarget,
      totalCustomers: allCustomers.length,
      resetInThisRun,
      totalResetCount: state.resetCount,
      backupFile: state.backupFile,
      completedAt: state.completedAt
    };
  } catch (err) {
    state.lastError = String(err?.message || 'Migration interrupted');
    await state.save();
    throw err;
  }
}

/**
 * Restore Customer authentication fields from a pre-migration JSON backup file.
 */
async function restoreCustomerBackup({ CustomerModel, MigrationStateModel = null, backupFile }) {
  if (!backupFile || !fs.existsSync(backupFile)) {
    throw new Error('Valid backup file path is required to restore.');
  }

  const parsed = JSON.parse(fs.readFileSync(backupFile, 'utf8'));
  if (!parsed || !Array.isArray(parsed.customers)) {
    throw new Error('Backup file format is invalid.');
  }

  let restoredCount = 0;
  for (const doc of parsed.customers) {
    if (!doc || !doc._id) continue;
    const setFields = {
      passwordHash: typeof doc.passwordHash === 'string' ? doc.passwordHash : '',
      mustChangePassword: Boolean(doc.mustChangePassword),
      tokenVersion: Number.isFinite(Number(doc.tokenVersion)) ? Number(doc.tokenVersion) : 0
    };
    const updateDoc = doc.passwordChangedAt
      ? { $set: { ...setFields, passwordChangedAt: new Date(doc.passwordChangedAt) } }
      : { $set: setFields, $unset: { passwordChangedAt: '' } };

    const result = await CustomerModel.updateOne({ _id: doc._id }, updateDoc);
    if (result.matchedCount > 0) restoredCount += 1;
  }

  if (MigrationStateModel) {
    await MigrationStateModel.deleteOne({ key: MIGRATION_KEY });
  }

  return {
    restoredCount,
    totalInBackup: parsed.customers.length,
    backupFile
  };
}

/**
 * Verify every customer account in the target collection after migration:
 * confirms bcrypt hash matches exact `Hello@123` (or post-migration personal change),
 * `mustChangePassword` is enabled, and no accounts were skipped.
 * Never logs PII or password hashes.
 */
async function verifyMigrationCompletion({
  CustomerModel,
  MigrationStateModel = null,
  AdminModel = null,
  DeliveryMemberModel = null,
  dbName = '',
  targetDatabase = ''
}) {
  const existingState = MigrationStateModel
    ? await MigrationStateModel.findOne({ key: MIGRATION_KEY }).lean()
    : null;

  const customers = await CustomerModel.find({})
    .select('_id passwordHash mustChangePassword passwordChangedAt createdAt')
    .sort({ _id: 1 })
    .lean();

  let verifiedDefaultAndForcedCount = 0;
  let changedPostMigrationCount = 0;
  const failedCustomerIds = [];

  for (const customer of customers) {
    const classification = classifyCustomerAccount(customer, existingState);
    if (classification === 'already_default_and_forced') {
      if (customer.passwordHash !== MIGRATION_DEFAULT_PASSWORD) {
        verifiedDefaultAndForcedCount += 1;
      } else {
        failedCustomerIds.push(String(customer._id));
      }
    } else if (classification === 'already_changed_post_migration') {
      changedPostMigrationCount += 1;
    } else {
      failedCustomerIds.push(String(customer._id));
    }
  }

  const adminCount = AdminModel && typeof AdminModel.countDocuments === 'function'
    ? await AdminModel.countDocuments({})
    : null;
  const deliveryMemberCount = DeliveryMemberModel && typeof DeliveryMemberModel.countDocuments === 'function'
    ? await DeliveryMemberModel.countDocuments({})
    : null;

  return {
    verified: failedCustomerIds.length === 0,
    databaseName: dbName || CustomerModel.db?.name || 'unknown',
    targetDatabase: sanitizeMongoUri(targetDatabase),
    collectionName: CustomerModel.collection?.name || 'customers',
    totalCustomers: customers.length,
    verifiedCount: verifiedDefaultAndForcedCount,
    changedPostMigrationCount,
    failedCount: failedCustomerIds.length,
    failedCustomerIds,
    protectedAccounts: {
      admins: adminCount,
      deliveryMembers: deliveryMemberCount,
      willBeModified: 0
    }
  };
}

module.exports = {
  MIGRATION_KEY,
  MIGRATION_DEFAULT_PASSWORD,
  sanitizeMongoUri,
  isLocalMongoUri,
  classifyCustomerAccount,
  accountNeedsModification,
  createCustomerBackup,
  runDryRun,
  executeOneTimePasswordReset,
  restoreCustomerBackup,
  verifyMigrationCompletion
};
