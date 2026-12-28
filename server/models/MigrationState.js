'use strict';

const mongoose = require('mongoose');

const migrationStateSchema = new mongoose.Schema({
  key: { type: String, required: true, unique: true, index: true },
  status: {
    type: String,
    enum: ['in_progress', 'completed', 'failed'],
    required: true,
    default: 'in_progress'
  },
  startedAt: { type: Date, default: Date.now },
  completedAt: { type: Date, default: null },
  backupFile: { type: String, default: '' },
  targetDatabase: { type: String, default: '' },
  totalCustomers: { type: Number, default: 0 },
  resetCount: { type: Number, default: 0 },
  skippedCount: { type: Number, default: 0 },
  cutoffCustomerId: { type: mongoose.Schema.Types.ObjectId, default: null },
  lastProcessedCustomerId: { type: mongoose.Schema.Types.ObjectId, default: null },
  lastError: { type: String, default: '' }
}, { timestamps: true });

module.exports = mongoose.model('MigrationState', migrationStateSchema);
