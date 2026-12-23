/**
 * @file Live Delivery Tracking Service
 * @description Validates, stores and broadcasts real GPS fixes from delivery
 * partners, and serves authorized tracking snapshots and Directions routes.
 *
 * Reuses: DeliveryMan, SubOrder, Order, Seller, User and the existing direct
 * Socket.IO delivery events. Adds only the per-shipment location documents.
 */

const mongoose = require('mongoose');
const config = require('../config');
const { SubOrder, DeliveryMan, Order, Seller, User, DeliveryLocation } = require('../models');
const ApiError = require('../utils/apiError');
const logger = require('../utils/logger');

let sockets = null;
try {
  sockets = require('../sockets');
} catch (e) {
  sockets = null;
}

const ACTIVE_TRACKING_STATUSES = ['assigned', 'accepted', 'picked_up', 'out_for_delivery', 'arrived'];
const CLOSED_DELIVERY_STATUSES = ['delivered', 'failed'];
const ADMIN_ROLES = ['admin', 'super_admin', 'operations', 'support'];

// Delivery status events already used by the order flow, mapped to the
// stable status labels the customer tracking UI shows.
const STATUS_EVENT_MAP = {
  delivery_assigned: 'assigned',
  delivery_accepted: 'accepted',
  delivery_picked_up: 'picked_up',
  delivery_out_for_delivery: 'out_for_delivery',
  delivery_arrived: 'arrived',
  delivery_completed: 'delivered',
  delivery_failed: 'failed',
  delivery_cancelled: 'cancelled'
};

const trackingRoom = (orderId) => `tracking:order:${orderId}`;

const isObjectId = (value) => mongoose.Types.ObjectId.isValid(String(value || ''));

const toFiniteNumber = (value) => {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : NaN;
};

/**
 * Validates a raw location payload from a partner device.
 * Returns normalized fields or throws a 422 ApiError.
 */
const validateLocationPayload = (payload = {}) => {
  const lat = toFiniteNumber(payload.lat);
  const lng = toFiniteNumber(payload.lng);
  if (lat === null || lng === null || Number.isNaN(lat) || Number.isNaN(lng)) {
    throw ApiError.unprocessableEntity('lat and lng are required numbers', [], 'INVALID_COORDINATES');
  }
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) {
    throw ApiError.unprocessableEntity('Coordinates are out of range', [], 'INVALID_COORDINATES');
  }

  const accuracy = toFiniteNumber(payload.accuracy);
  if (accuracy !== null && (Number.isNaN(accuracy) || accuracy < 0)) {
    throw ApiError.unprocessableEntity('accuracy must be a positive number of metres', [], 'INVALID_ACCURACY');
  }
  if (accuracy !== null && accuracy > config.tracking.maxAccuracyM) {
    throw ApiError.unprocessableEntity(
      `Location accuracy is too low (${Math.round(accuracy)} m > ${config.tracking.maxAccuracyM} m)`,
      [],
      'LOCATION_INACCURATE'
    );
  }

  const speed = toFiniteNumber(payload.speed);
  if (speed !== null && (Number.isNaN(speed) || speed < 0 || speed > 150)) {
    throw ApiError.unprocessableEntity('speed must be between 0 and 150 m/s', [], 'INVALID_SPEED');
  }

  let heading = toFiniteNumber(payload.heading);
  if (heading !== null && (Number.isNaN(heading) || heading < 0 || heading > 360)) {
    throw ApiError.unprocessableEntity('heading must be between 0 and 360 degrees', [], 'INVALID_HEADING');
  }
  if (heading !== null && heading === 360) heading = 0;

  if (payload.recordedAt === undefined || payload.recordedAt === null || payload.recordedAt === '') {
    throw ApiError.unprocessableEntity('recordedAt timestamp is required', [], 'INVALID_TIMESTAMP');
  }
  const recordedAt = new Date(payload.recordedAt);
  if (Number.isNaN(recordedAt.getTime())) {
    throw ApiError.unprocessableEntity('recordedAt is not a valid timestamp', [], 'INVALID_TIMESTAMP');
  }
  const now = Date.now();
  if (recordedAt.getTime() - now > config.tracking.maxFutureSkewMs) {
    throw ApiError.unprocessableEntity('recordedAt is in the future', [], 'INVALID_TIMESTAMP');
  }
  if (now - recordedAt.getTime() > config.tracking.maxFixAgeMs) {
    throw ApiError.unprocessableEntity('Location update is stale', [], 'STALE_LOCATION');
  }

  return { lat, lng, accuracy, speed, heading, recordedAt };
};

const getActiveDeliveryManByUser = async (userId) => {
  const dm = await DeliveryMan.findOne({ user: userId });
  if (!dm) throw ApiError.forbidden('Delivery partner profile not found', 'PARTNER_NOT_FOUND');
  if (!dm.isActive) throw ApiError.forbidden('Delivery partner account is inactive', 'PARTNER_INACTIVE');
  return dm;
};

const getParentOrderId = (sub) => {
  const parent = sub.parentOrder;
  if (!parent) return null;
  return parent._id ? parent._id : parent;
};

const getParentOrderLabel = (sub) => {
  const parent = sub.parentOrder;
  if (parent && typeof parent === 'object' && parent.orderId) return parent.orderId;
  return sub.subOrderId || String(sub._id);
};

const emitToTracking = (orderId, event, payload) => {
  if (!sockets || !orderId) return;
  try {
    if (typeof sockets.emitToTracking === 'function') {
      sockets.emitToTracking(String(orderId), event, payload);
    } else if (typeof sockets.getIO === 'function') {
      sockets.getIO().to(trackingRoom(orderId)).emit(event, payload);
    }
  } catch (err) {
    logger.warn(`Tracking socket emit failed for ${event}: ${err.message}`);
  }
};

const pushDeliveryStatusUpdated = (sub, deliveryStatus, extra = {}) => {
  const parentOrderId = getParentOrderId(sub);
  if (!parentOrderId) return;
  emitToTracking(parentOrderId, 'delivery:status:updated', {
    orderId: getParentOrderLabel(sub),
    subOrderId: String(sub._id),
    deliveryStatus,
    updatedAt: new Date().toISOString(),
    ...extra
  });
};

// In-memory throttle per delivery partner (per process).
const partnerLastFixAt = new Map();

/**
 * Accepts one GPS fix from an authenticated delivery partner.
 * Verifies identity, assignment, active delivery and coordinates before saving.
 */
const updatePartnerLocation = async (userId, payload = {}) => {
  const subOrderId = payload.subOrderId || payload.subOrder;
  if (!isObjectId(subOrderId)) {
    throw ApiError.unprocessableEntity('A valid subOrderId is required', [], 'INVALID_SUBORDER');
  }

  const dm = await getActiveDeliveryManByUser(userId);
  const sub = await SubOrder.findById(subOrderId).populate('parentOrder', 'orderId status user');
  if (!sub) throw ApiError.notFound('Order not found', 'ORDER_NOT_FOUND');
  if (!sub.deliveryMan || String(sub.deliveryMan) !== String(dm._id)) {
    throw ApiError.forbidden('You are not assigned to this order', 'NOT_ASSIGNED');
  }
  const parentStatus = sub.parentOrder && sub.parentOrder.status;
  if (
    CLOSED_DELIVERY_STATUSES.includes(sub.deliveryStatus) ||
    ['cancelled', 'returned', 'refunded', 'delivered'].includes(sub.status) ||
    ['cancelled', 'returned', 'refunded', 'delivered'].includes(parentStatus)
  ) {
    throw ApiError.conflict('Tracking is closed for this delivery', 'TRACKING_STOPPED');
  }
  if (!ACTIVE_TRACKING_STATUSES.includes(sub.deliveryStatus)) {
    throw ApiError.conflict('This delivery is not active', 'TRACKING_NOT_ACTIVE');
  }

  const fix = validateLocationPayload(payload);

  const now = Date.now();
  const lastAt = partnerLastFixAt.get(String(dm._id)) || 0;
  if (now - lastAt < config.tracking.minUpdateIntervalMs) {
    throw ApiError.tooManyRequests('Location updates are too frequent', 'LOCATION_RATE_LIMITED');
  }
  partnerLastFixAt.set(String(dm._id), now);

  const existing = await DeliveryLocation.findOne({ subOrder: sub._id }).select('recordedAt').lean();
  if (existing && existing.recordedAt && new Date(existing.recordedAt) > fix.recordedAt) {
    throw ApiError.conflict('Location update is older than the last saved fix', 'STALE_LOCATION');
  }

  const receivedAt = new Date(now);
  const expiresAt = new Date(now + config.tracking.retentionHours * 60 * 60 * 1000);
  const parentOrderId = getParentOrderId(sub);
  const point = {
    lat: fix.lat,
    lng: fix.lng,
    accuracy: fix.accuracy,
    speed: fix.speed,
    heading: fix.heading,
    recordedAt: fix.recordedAt,
    receivedAt
  };

  await DeliveryLocation.findOneAndUpdate(
    { subOrder: sub._id },
    {
      $set: {
        parentOrder: parentOrderId,
        deliveryMan: dm._id,
        customer: sub.user,
        ...point,
        deliveryStatus: sub.deliveryStatus,
        isActive: true,
        expiresAt
      },
      $setOnInsert: { subOrder: sub._id },
      $push: {
        history: { $each: [point], $slice: -config.tracking.historySize }
      }
    },
    { upsert: true, new: true, setDefaultsOnInsert: true }
  );

  await DeliveryMan.updateOne(
    { _id: dm._id },
    { $set: { currentLocation: { lat: fix.lat, lng: fix.lng, updatedAt: receivedAt } } }
  );

  const orderLabel = getParentOrderLabel(sub);
  const broadcast = {
    orderId: orderLabel,
    parentOrderId: String(parentOrderId),
    subOrderId: String(sub._id),
    deliveryStatus: sub.deliveryStatus,
    lat: fix.lat,
    lng: fix.lng,
    accuracy: fix.accuracy,
    speed: fix.speed,
    heading: fix.heading,
    recordedAt: fix.recordedAt.toISOString(),
    receivedAt: receivedAt.toISOString()
  };

  emitToTracking(parentOrderId, 'delivery:location:updated', broadcast);

  return { accepted: true, location: broadcast };
};

/**
 * Resolves which part of an order's tracking the requester may see.
 * Returns { order, subOrders, scope } or null when not authorized.
 */
const resolveTrackingAccess = async (user, orderId) => {
  if (!user || !isObjectId(orderId)) return null;
  const role = user.role;

  let order = await Order.findById(orderId).select(
    'orderId user status shippingAddress subOrders sellers'
  );
  if (!order) return null;

  if (ADMIN_ROLES.includes(role)) {
    const subOrders = await SubOrder.find({ parentOrder: order._id }).select('-deliveryOtpHash -deliveryOtpCipher');
    return { order, subOrders, scope: 'admin' };
  }

  if (role === 'customer') {
    if (String(order.user) !== String(user._id)) return null;
    const subOrders = await SubOrder.find({ parentOrder: order._id }).select('-deliveryOtpHash -deliveryOtpCipher');
    return { order, subOrders, scope: 'customer' };
  }

  if (role === 'seller') {
    const seller = await Seller.findOne({ userId: user._id }).select('_id').lean();
    if (!seller) return null;
    const subOrders = await SubOrder.find({ parentOrder: order._id, seller: seller._id })
      .select('-deliveryOtpHash -deliveryOtpCipher');
    if (subOrders.length === 0) return null;
    return { order, subOrders, scope: 'seller' };
  }

  if (role === 'delivery_man') {
    const dm = await DeliveryMan.findOne({ user: user._id }).select('_id').lean();
    if (!dm) return null;
    const subOrders = await SubOrder.find({ parentOrder: order._id, deliveryMan: dm._id })
      .select('-deliveryOtpHash -deliveryOtpCipher');
    if (subOrders.length === 0) return null;
    return { order, subOrders, scope: 'partner' };
  }

  return null;
};

const canAccessOrderTracking = async (user, orderId) =>
  Boolean(await resolveTrackingAccess(user, orderId));

const canAccessOrderRoom = async (user, orderId) => {
  if (!user || !isObjectId(orderId)) return false;
  const role = user.role;
  if (ADMIN_ROLES.includes(role)) return true;

  const order = await Order.findById(orderId).select('user').lean();
  if (order) {
    if (role === 'customer') return String(order.user) === String(user._id);
    const subs = await SubOrder.find({ parentOrder: order._id }).select('seller deliveryMan').lean();
    if (role === 'seller') {
      const seller = await Seller.findOne({ userId: user._id }).select('_id').lean();
      return Boolean(seller) && subs.some((s) => String(s.seller) === String(seller._id));
    }
    if (role === 'delivery_man') {
      const dm = await DeliveryMan.findOne({ user: user._id }).select('_id').lean();
      return Boolean(dm) && subs.some((s) => String(s.deliveryMan) === String(dm._id));
    }
    return false;
  }

  // A sub-order id may also be used as an order reference.
  const sub = await SubOrder.findById(orderId).select('user seller deliveryMan parentOrder').lean();
  if (!sub) return false;
  if (role === 'customer') return String(sub.user) === String(user._id);
  if (role === 'seller') {
    const seller = await Seller.findOne({ userId: user._id }).select('_id').lean();
    return Boolean(seller) && String(sub.seller) === String(seller._id);
  }
  if (role === 'delivery_man') {
    const dm = await DeliveryMan.findOne({ user: user._id }).select('_id').lean();
    return Boolean(dm) && String(sub.deliveryMan) === String(dm._id);
  }
  return false;
};

const buildPartnerInfo = (dm) => {
  if (!dm) return null;
  const photoUrl = dm.user && dm.user.profileImage
    ? (dm.user.profileImage.secureUrl || dm.user.profileImage.url || null)
    : null;
  return {
    id: String(dm._id),
    name: dm.name || (dm.user && dm.user.name) || 'Delivery partner',
    phone: dm.phone || (dm.user && dm.user.phone) || null,
    vehicleType: dm.vehicleType || null,
    vehicleNumber: dm.vehicleNumber || null,
    photoUrl
  };
};

const formatLocation = (loc) => {
  if (!loc) return null;
  const receivedMs = loc.receivedAt ? new Date(loc.receivedAt).getTime() : 0;
  const ageSeconds = receivedMs ? Math.max(0, Math.round((Date.now() - receivedMs) / 1000)) : null;
  return {
    lat: loc.lat,
    lng: loc.lng,
    accuracy: loc.accuracy ?? null,
    speed: loc.speed ?? null,
    heading: loc.heading ?? null,
    recordedAt: loc.recordedAt ? new Date(loc.recordedAt).toISOString() : null,
    receivedAt: loc.receivedAt ? new Date(loc.receivedAt).toISOString() : null,
    ageSeconds,
    isStale: ageSeconds === null || ageSeconds > config.tracking.staleAfterSec,
    isActive: Boolean(loc.isActive)
  };
};

const formatDestination = (order, scope) => {
  const addr = order && order.shippingAddress;
  if (!addr) return null;
  const parts = [addr.street, addr.landmark, addr.city, addr.state, addr.pincode, addr.country]
    .filter((p) => p !== null && p !== undefined && String(p).trim() !== '');
  return {
    name: scope === 'customer' ? addr.name || null : null,
    phone: scope === 'customer' ? addr.phone || null : null,
    street: addr.street || null,
    landmark: addr.landmark || null,
    city: addr.city || null,
    state: addr.state || null,
    pincode: addr.pincode || null,
    country: addr.country || null,
    fullAddress: parts.join(', ')
  };
};

/**
 * Authorized tracking snapshot for an order: partner details, destination and
 * the latest saved GPS fix for each shipment the requester may see.
 */
const getOrderTracking = async (orderId, user) => {
  const access = await resolveTrackingAccess(user, orderId);
  if (!access) throw ApiError.forbidden('You are not authorized to view this order tracking', 'TRACKING_FORBIDDEN');
  const { order, subOrders, scope } = access;

  const subIds = subOrders.map((s) => s._id);
  const dmIds = subOrders.map((s) => s.deliveryMan).filter(Boolean);
  const [deliveryMen, locations] = await Promise.all([
    DeliveryMan.find({ _id: { $in: dmIds } })
      .select('name phone vehicleType vehicleNumber user')
      .populate('user', 'name phone profileImage')
      .lean(),
    DeliveryLocation.find({ subOrder: { $in: subIds } }).lean()
  ]);
  const dmMap = new Map(deliveryMen.map((d) => [String(d._id), d]));
  const locMap = new Map(locations.map((l) => [String(l.subOrder), l]));
  const destination = formatDestination(order, scope);

  const shipments = subOrders.map((sub) => {
    const loc = locMap.get(String(sub._id));
    const partnerDm = sub.deliveryMan ? dmMap.get(String(sub.deliveryMan)) : null;
    const closed = CLOSED_DELIVERY_STATUSES.includes(sub.deliveryStatus) ||
      ['cancelled', 'returned', 'refunded', 'delivered'].includes(sub.status) ||
      ['cancelled', 'returned', 'refunded', 'delivered'].includes(order.status);
    return {
      subOrderId: String(sub._id),
      subOrderLabel: sub.subOrderId || null,
      deliveryStatus: sub.deliveryStatus || 'unassigned',
      orderStatus: sub.status || null,
      trackingActive: !closed && ACTIVE_TRACKING_STATUSES.includes(sub.deliveryStatus),
      closed,
      partner: buildPartnerInfo(partnerDm),
      destination,
      location: formatLocation(loc)
    };
  });

  return {
    orderId: String(order._id),
    orderLabel: order.orderId || null,
    orderStatus: order.status,
    scope,
    staleAfterSec: config.tracking.staleAfterSec,
    serverTime: new Date().toISOString(),
    shipments
  };
};

// Small in-memory cache so route refreshes do not burn Directions API quota.
const routeCache = new Map();

const buildDirectionsAddress = (addr) => {
  if (!addr) return '';
  return [addr.street, addr.landmark, addr.city, addr.state, addr.pincode, addr.country]
    .filter((p) => p !== null && p !== undefined && String(p).trim() !== '')
    .join(', ');
};

/**
 * Calls the Google Directions API server-side (key stays on the server) and
 * returns the real route polyline, distance and ETA.
 */
const getDeliveryRoute = async (orderId, user, subOrderId = null) => {
  const access = await resolveTrackingAccess(user, orderId);
  if (!access) throw ApiError.forbidden('You are not authorized to view this order route', 'TRACKING_FORBIDDEN');
  const { order, subOrders } = access;

  let target = null;
  if (subOrderId) {
    target = subOrders.find((s) => String(s._id) === String(subOrderId));
  } else {
    target = subOrders.find((s) => ACTIVE_TRACKING_STATUSES.includes(s.deliveryStatus)) || subOrders[0];
  }
  if (!target) throw ApiError.notFound('Shipment not found for this order', 'SHIPMENT_NOT_FOUND');

  const loc = await DeliveryLocation.findOne({ subOrder: target._id }).lean();
  if (!loc) {
    throw ApiError.notFound('Live location is not available yet', 'TRACKING_UNAVAILABLE');
  }
  const ageSeconds = loc.receivedAt ? Math.round((Date.now() - new Date(loc.receivedAt).getTime()) / 1000) : null;
  if (ageSeconds === null || ageSeconds > Math.max(config.tracking.staleAfterSec * 4, 600)) {
    throw ApiError.conflict('Live location is stale', 'TRACKING_STALE');
  }

  const destinationAddress = buildDirectionsAddress(order.shippingAddress);
  if (!destinationAddress) {
    throw ApiError.unprocessableEntity('Delivery address is missing', [], 'DESTINATION_MISSING');
  }
  if (!config.maps.apiKey) {
    throw new ApiError(503, 'Google Maps directions are not configured on the server', 'MAPS_NOT_CONFIGURED');
  }

  const cacheKey = `${target._id}:${loc.lat.toFixed(4)},${loc.lng.toFixed(4)}:${destinationAddress}`;
  const cached = routeCache.get(cacheKey);
  const cacheMs = config.tracking.routeCacheSec * 1000;
  if (cached && Date.now() - cached.at < cacheMs) {
    return { ...cached.value, cached: true };
  }

  const url = new URL('https://maps.googleapis.com/maps/api/directions/json');
  url.searchParams.set('origin', `${loc.lat},${loc.lng}`);
  url.searchParams.set('destination', destinationAddress);
  url.searchParams.set('mode', 'driving');
  url.searchParams.set('departure_time', 'now');
  url.searchParams.set('key', config.maps.apiKey);

  let data;
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(8000) });
    data = await response.json();
  } catch (err) {
    logger.warn(`Directions API request failed: ${err.message}`);
    throw new ApiError(502, 'Routing service is unavailable', 'ROUTE_UNAVAILABLE');
  }

  if (!data || data.status !== 'OK' || !Array.isArray(data.routes) || data.routes.length === 0) {
    logger.warn(`Directions API returned ${data && data.status}: ${(data && data.error_message) || ''}`);
    throw new ApiError(502, `Could not calculate a route (${(data && data.status) || 'UNKNOWN'})`, 'ROUTE_UNAVAILABLE');
  }

  const route = data.routes[0];
  const leg = route.legs && route.legs[0];
  if (!leg) throw new ApiError(502, 'Routing service returned no route legs', 'ROUTE_UNAVAILABLE');
  const durationSeconds = (leg.duration_in_traffic && leg.duration_in_traffic.value) || leg.duration.value;

  const value = {
    orderId: String(order._id),
    subOrderId: String(target._id),
    origin: { lat: loc.lat, lng: loc.lng },
    destination: {
      lat: leg.end_location.lat,
      lng: leg.end_location.lng,
      address: leg.end_address || destinationAddress
    },
    polyline: route.overview_polyline ? route.overview_polyline.points : null,
    distanceMeters: leg.distance.value,
    durationSeconds,
    etaAt: new Date(Date.now() + durationSeconds * 1000).toISOString(),
    provider: 'google_directions',
    fetchedAt: new Date().toISOString()
  };

  routeCache.set(cacheKey, { at: Date.now(), value });
  if (routeCache.size > 500) {
    const oldestKey = routeCache.keys().next().value;
    routeCache.delete(oldestKey);
  }
  return value;
};

/**
 * Stops tracking for one shipment (delivered, failed, reassigned, cancelled).
 */
const stopTrackingForSubOrder = async (subOrderId, reason = 'delivery_closed', extra = {}) => {
  if (!isObjectId(subOrderId)) return;
  const loc = await DeliveryLocation.findOne({ subOrder: subOrderId });
  if (!loc) return;
  const retentionMs = config.tracking.retentionHours * 60 * 60 * 1000;
  loc.isActive = false;
  loc.expiresAt = new Date(Date.now() + retentionMs);
  if (extra.deliveryStatus) loc.deliveryStatus = extra.deliveryStatus;
  await loc.save();
  emitToTracking(loc.parentOrder, 'delivery:location:stopped', {
    orderId: String(loc.parentOrder),
    subOrderId: String(subOrderId),
    reason,
    ...extra
  });
};

const stopTrackingForOrder = async (orderId, reason = 'order_cancelled') => {
  if (!isObjectId(orderId)) return;
  const locs = await DeliveryLocation.find({ parentOrder: orderId, isActive: true });
  for (const loc of locs) {
    await stopTrackingForSubOrder(loc.subOrder, reason, { deliveryStatus: 'cancelled' });
  }
  emitToTracking(orderId, 'delivery:status:updated', {
    orderId: String(orderId),
    deliveryStatus: 'cancelled',
    updatedAt: new Date().toISOString()
  });
};

/**
 * Latest stored locations for a list of sub-orders (used by admin/seller lists).
 */
const getLatestLocationsForSubOrders = async (subOrderIds = []) => {
  if (!subOrderIds.length) return new Map();
  const locs = await DeliveryLocation.find({ subOrder: { $in: subOrderIds } }).lean();
  return new Map(locs.map((l) => [String(l.subOrder), formatLocation(l)]));
};

module.exports = {
  ACTIVE_TRACKING_STATUSES,
  CLOSED_DELIVERY_STATUSES,
  STATUS_EVENT_MAP,
  validateLocationPayload,
  updatePartnerLocation,
  getOrderTracking,
  getDeliveryRoute,
  stopTrackingForSubOrder,
  stopTrackingForOrder,
  getLatestLocationsForSubOrders,
  canAccessOrderTracking,
  canAccessOrderRoom,
  emitToTracking,
  pushDeliveryStatusUpdated,
  trackingRoom
};
