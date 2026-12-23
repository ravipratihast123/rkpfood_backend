const mongoose = require('mongoose');

const { Schema } = mongoose;

/**
 * Audit Log Schema definition
 * Tracks administrative actions, state changes, and sensitive operations
 * with automatic TTL-based cleanup for compliance.
 */
const auditLogSchema = new Schema(
  {
    actorId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'Actor ID is required'],
      index: true
    },
    actorRole: {
      type: String,
      enum: {
        values: ['customer', 'seller', 'admin', 'super_admin', 'support', 'finance', 'operations', 'system'],
        message: '{VALUE} is not a valid role'
      },
      required: [true, 'Actor role is required'],
      index: true
    },
    action: {
      type: String,
      required: [true, 'Action description is required'],
      trim: true,
      maxlength: [200, 'Action cannot exceed 200 characters'],
      index: true
    },
    entity: {
      type: String,
      required: [true, 'Entity type is required'],
      trim: true,
      index: true
    },
    entityId: {
      type: Schema.Types.ObjectId,
      required: [true, 'Entity ID is required'],
      index: true
    },
    metadata: {
      type: Schema.Types.Mixed,
      default: {}
    },
    previousState: {
      type: Schema.Types.Mixed,
      default: null
    },
    newState: {
      type: Schema.Types.Mixed,
      default: null
    },
    ipAddress: {
      type: String,
      trim: true,
      default: null
    },
    userAgent: {
      type: String,
      trim: true,
      maxlength: [500, 'User agent cannot exceed 500 characters'],
      default: null
    }
  },
  {
    timestamps: true,
    toJSON: { virtuals: true },
    toObject: { virtuals: true }
  }
);

// Indexes
auditLogSchema.index({ actorId: 1, createdAt: -1 });
auditLogSchema.index({ entity: 1, entityId: 1 });
auditLogSchema.index({ actorRole: 1, createdAt: -1 });
auditLogSchema.index({ createdAt: -1 });
auditLogSchema.index({ createdAt: 1 }, { expireAfterSeconds: 365 * 24 * 60 * 60 });

/**
 * Static helper to create an audit log entry
 * @param {Object} params
 * @param {mongoose.Types.ObjectId} params.actorId
 * @param {string} params.actorRole
 * @param {string} params.action
 * @param {string} params.entity
 * @param {mongoose.Types.ObjectId} params.entityId
 * @param {Object} [params.metadata]
 * @param {Object} [params.previousState]
 * @param {Object} [params.newState]
 * @param {string} [params.ipAddress]
 * @param {string} [params.userAgent]
 * @returns {Promise<AuditLog>}
 */
auditLogSchema.statics.logAction = function ({
  actorId,
  actorRole,
  action,
  entity,
  entityId,
  metadata,
  previousState,
  newState,
  ipAddress,
  userAgent
}) {
  return this.create({
    actorId,
    actorRole,
    action,
    entity,
    entityId,
    metadata: metadata || {},
    previousState: previousState || null,
    newState: newState || null,
    ipAddress: ipAddress || null,
    userAgent: userAgent || null
  });
};

/**
 * Static method to get recent actions for an entity
 * @param {string} entity
 * @param {mongoose.Types.ObjectId} entityId
 * @param {number} limit
 * @returns {mongoose.Query}
 */
auditLogSchema.statics.getEntityHistory = function (entity, entityId, limit = 50) {
  return this.find({ entity, entityId })
    .sort({ createdAt: -1 })
    .limit(limit)
    .populate('actorId', 'name email role');
};

const AuditLog = mongoose.model('AuditLog', auditLogSchema);

module.exports = AuditLog;
