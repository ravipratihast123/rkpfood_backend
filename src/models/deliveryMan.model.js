const mongoose = require('mongoose');

const deliveryManSchema = new mongoose.Schema(
  {
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, unique: true },
    name: { type: String, required: true, trim: true },
    phone: { type: String, trim: true },
    email: { type: String, trim: true, lowercase: true, index: true },
    profileImage: {
      publicId: { type: String, default: null },
      secureUrl: { type: String, default: null }
    },
    vehicleType: { type: String, default: 'bike' },
    vehicleNumber: { type: String, trim: true },
    isAvailable: { type: Boolean, default: true },
    isActive: { type: Boolean, default: true },
    invitationStatus: {
      type: String,
      enum: ['pending', 'sent', 'failed', 'manual'],
      default: 'pending',
      index: true
    },
    invitationSentAt: { type: Date, default: null },
    invitationLastAttemptAt: { type: Date, default: null },
    invitationError: { type: String, default: null },
    invitationAttempts: { type: Number, default: 0 },
    currentLocation: {
      lat: { type: Number },
      lng: { type: Number },
      updatedAt: { type: Date }
    },
    assignedOrders: [{ type: mongoose.Schema.Types.ObjectId, ref: 'SubOrder' }],
    stats: {
      totalDeliveries: { type: Number, default: 0 },
      completedDeliveries: { type: Number, default: 0 },
      failedDeliveries: { type: Number, default: 0 },
      codCollected: { type: Number, default: 0 },
      codPending: { type: Number, default: 0 }
    },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' }
  },
  { timestamps: true }
);

module.exports = mongoose.model('DeliveryMan', deliveryManSchema);