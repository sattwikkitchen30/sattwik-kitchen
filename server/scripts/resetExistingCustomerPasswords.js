#!/usr/bin/env node
'use strict';

require('dotenv').config({ path: require('path').resolve(__dirname, '../../.env') });
const path = require('path');
const mongoose = require('mongoose');
const Customer = require('../models/Customer');
const Admin = require('../models/Admin');
const DeliveryMember = require('../models/DeliveryMember');
const MigrationState = require('../models/MigrationState');
const {
  sanitizeMongoUri,
  runDryRun,
  executeOneTimePasswordReset,
  restoreCustomerBackup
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
    apply: args.has('--apply'),
    dryRun: args.has('--dry-run') || (!args.has('--apply') && !args.has('--restore') && !argv.some((a) => a.startsWith('--restore='))),
    restoreFile: getValue('--restore'),
    backupDir: getValue('--backup-dir') || path.resolve(__dirname, '../../backups')
  };
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const uri = process.env.MONGO_URI || 'mongodb://127.0.0.1:27017/sattwik-kitchen';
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
      console.log(JSON.stringify({ mode: 'restore', targetDatabase, ...result }, null, 2));
      return;
    }

    if (options.dryRun) {
      const summary = await runDryRun({
        CustomerModel: Customer,
        MigrationStateModel: MigrationState,
        AdminModel: Admin,
        DeliveryMemberModel: DeliveryMember,
        targetDatabase
      });
      console.log(JSON.stringify(summary, null, 2));
      return;
    }

    const result = await executeOneTimePasswordReset({
      CustomerModel: Customer,
      MigrationStateModel: MigrationState,
      backupDir: path.resolve(options.backupDir),
      dbName,
      targetDatabase
    });
    console.log(JSON.stringify({ mode: 'apply', ...result }, null, 2));
  } finally {
    await mongoose.disconnect();
  }
}

main().catch((err) => {
  console.error('[migration] Failed:', err.message);
  process.exit(1);
});
