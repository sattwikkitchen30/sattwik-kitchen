#!/usr/bin/env node
'use strict';

const path = require('path');
const mongoose = require('mongoose');
const Customer = require('../models/Customer');
const Admin = require('../models/Admin');
const DeliveryMember = require('../models/DeliveryMember');
const MigrationState = require('../models/MigrationState');
const {
  sanitizeMongoUri,
  isLocalMongoUri,
  runDryRun,
  executeOneTimePasswordReset,
  restoreCustomerBackup,
  verifyMigrationCompletion
} = require('../utils/resetCustomerPasswordsMigration');

function parseArgs(argv) {
  const args = new Set(argv);
  const getValue = (prefix) => {
    const match = argv.find((arg) => arg.startsWith(`${prefix}=`));
    if (match) return match.slice(prefix.length + 1);
    const idx = argv.indexOf(prefix);
    return idx >= 0 && idx + 1 < argv.length ? argv[idx + 1] : '';
  };

  return {
    production: args.has('--production'),
    apply: args.has('--apply'),
    verifyOnly: args.has('--verify'),
    dryRun: args.has('--dry-run') || (!args.has('--apply') && !args.has('--verify') && !args.has('--restore') && !argv.some((a) => a.startsWith('--restore='))),
    restoreFile: getValue('--restore'),
    backupDir: getValue('--backup-dir') || path.resolve(__dirname, '../../backups')
  };
}

function resolveMigrationConnection(options) {
  if (!options.production) {
    require('dotenv').config({ path: path.resolve(__dirname, '../../.env') });
    return process.env.MONGO_URI || 'mongodb://127.0.0.1:27017/sattwik-kitchen';
  }

  // Never load local .env in --production mode so local DBs cannot be targeted accidentally.
  const prodUri = String(process.env.PRODUCTION_MONGO_URI || process.env.MONGO_URI || '').trim();
  if (!prodUri) {
    throw new Error('--production requires MONGO_URI or PRODUCTION_MONGO_URI in the process environment (local .env is ignored).');
  }
  if (isLocalMongoUri(prodUri)) {
    throw new Error('Refusing --production execution against a local or test MongoDB database.');
  }
  return prodUri;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const uri = resolveMigrationConnection(options);
  const sanitizedUri = sanitizeMongoUri(uri);

  await mongoose.connect(uri);
  const dbName = mongoose.connection.name || 'unknown';
  const targetDatabase = `${sanitizedUri} (db: ${dbName})`;

  try {
    if (options.restoreFile) {
      const result = await restoreCustomerBackup({
        CustomerModel: Customer,
        MigrationStateModel: MigrationState,
        backupFile: path.resolve(options.restoreFile)
      });
      console.log(JSON.stringify({ mode: 'restore', production: options.production, databaseName: dbName, targetDatabase, ...result }, null, 2));
      return;
    }

    if (options.dryRun) {
      const summary = await runDryRun({
        CustomerModel: Customer,
        MigrationStateModel: MigrationState,
        AdminModel: Admin,
        DeliveryMemberModel: DeliveryMember,
        dbName,
        targetDatabase
      });
      console.log(JSON.stringify({ production: options.production, ...summary }, null, 2));
      return;
    }

    if (options.verifyOnly) {
      const verification = await verifyMigrationCompletion({
        CustomerModel: Customer,
        MigrationStateModel: MigrationState,
        AdminModel: Admin,
        DeliveryMemberModel: DeliveryMember,
        dbName,
        targetDatabase
      });
      console.log(JSON.stringify({ mode: 'verify', production: options.production, ...verification }, null, 2));
      if (!verification.verified) process.exitCode = 1;
      return;
    }

    const result = await executeOneTimePasswordReset({
      CustomerModel: Customer,
      MigrationStateModel: MigrationState,
      backupDir: path.resolve(options.backupDir),
      dbName,
      targetDatabase
    });
    const verification = await verifyMigrationCompletion({
      CustomerModel: Customer,
      MigrationStateModel: MigrationState,
      AdminModel: Admin,
      DeliveryMemberModel: DeliveryMember,
      dbName,
      targetDatabase
    });
    console.log(JSON.stringify({ mode: 'apply', production: options.production, databaseName: dbName, ...result, verification }, null, 2));
    if (!verification.verified) process.exitCode = 1;
  } finally {
    await mongoose.disconnect();
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error('[migration] Failed:', err.message);
    process.exit(1);
  });
}

module.exports = { parseArgs, resolveMigrationConnection };
