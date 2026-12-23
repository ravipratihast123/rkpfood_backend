const mongoose = require('mongoose');

const { Schema } = mongoose;

/**
 * One GPS fix from a delivery partner device.
 * History entries are capped by the tracking service (configurable).
 */
const locationFixSchema = new Schema(
  {
    lat: { type: Number, required: true },
    lng: { type: Number, required: true },
    accuracy: { type: Number, default: null },
    speed: { type: Number, default: null },
    heading: { type: Number, default: null },
    recordedAt: { type: Date, required: true },
    receivedAt: { type: Date, required: true }
  },
  { _id: false }
);

/**
 * Latest live location for one shipment (sub-order), plus a capped history.
 * Only one document exists per sub-order. `expiresAt` implements the
 * retention policy through a MongoDB TTL index.
 */
const deliveryLocationSchema = new Schema(
  {
    subOrder: {
      type: Schema.Types.ObjectId,
      ref: 'SubOrder',
      required: true,
      unique: true,
      index: true
    },
    parentOrder: {
      type: Schema.Types.ObjectId,
      ref: 'Order',
      required: true,
      index: true
    },
    deliveryMan: {
      type: Schema.Types.ObjectId,
      ref: 'DeliveryMan',
      required: true,
      index: true
    },
    customer: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true
    },
    lat: { type: Number, required: true },
    lng: { type: Number, required: true },
    accuracy: { type: Number, default: null },
    speed: { type: Number, default: null },
    heading: { type: Number, default: null },
    recordedAt: { type: Date, required: true },
    receivedAt: { type: Date, required: true },
    deliveryStatus: { type: String, default: 'assigned' },
    isActive: { type: Boolean, default: true, index: true },
    expiresAt: { type: Date, required: true },
    history: { type: [locationFixSchema], default: [] }
  },
  { timestamps: true }
);

deliveryLocationSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
deliveryLocationSchema.index({ parentOrder: 1, isActive: 1 });

module.exports = mongoose.model('DeliveryLocation', deliveryLocationSchema);
