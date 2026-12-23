const { VideoKycSession, Seller, User, KycEmailEvent, AuditLog } = require('../models');
const ApiError = require('../utils/apiError');
const logger = require('../utils/logger');

const ALLOWED_OUTCOMES = ['verified', 'failed', 'reschedule_required'];

const roomNameFor = (sessionId) => `kyc-${String(sessionId)}`;
const roomUrlFor = (sessionId) => `https://meet.jit.si/${roomNameFor(sessionId)}`;

const serialize = (session) => {
  const obj = typeof session.toObject === 'function' ? session.toObject() : { ...session };
  const id = obj._id || obj.id;
  obj.roomName = roomNameFor(id);
  obj.roomUrl = roomUrlFor(id);
  return obj;
};

const _emitUpdate = async (action, session, seller = null) => {
  try {
    const { emitToAdmins, emitToUser } = require('../sockets');
    const payload = {
      action,
      session: serialize(session),
      sellerId: session.sellerId,
      roomUrl: roomUrlFor(session._id)
    };
    emitToAdmins('video_kyc:updated', payload);
    let target = seller;
    if (!target) {
      target = await Seller.findById(session.sellerId).select('userId businessName businessEmail').lean();
    }
    if (target && target.userId) {
      emitToUser(target.userId, 'video_kyc:updated', payload);
    }
  } catch (e) {
    // Realtime notification is best-effort; never fail the API call.
  }
};

const listSessions = async (sellerId) => {
  const sessions = await VideoKycSession.find({ sellerId }).sort({ scheduledAt: -1 }).lean();
  return sessions.map((s) => serialize(s));
};

const listAllSessions = async ({ status = null } = {}) => {
  const filter = {};
  if (status) filter.sessionStatus = status;
  const sessions = await VideoKycSession.find(filter)
    .sort({ scheduledAt: -1 })
    .limit(200)
    .populate({ path: 'sellerId', select: 'businessName businessEmail userId' })
    .lean();
  return sessions.map((s) => serialize(s));
};

const scheduleSession = async (sellerId, scheduledAt, consentReference) => {
  if (!scheduledAt) throw ApiError.badRequest('scheduledAt is required');
  const when = new Date(scheduledAt);
  if (Number.isNaN(when.getTime())) throw ApiError.badRequest('scheduledAt is not a valid date');
  const session = await VideoKycSession.create({
    sellerId,
    scheduledAt: when,
    sessionStatus: 'scheduled',
    consentRecordReference: consentReference || null,
    auditEvents: [{ action: 'session_scheduled', timestamp: new Date() }]
  });
  await Seller.findByIdAndUpdate(sellerId, { videoKycStatus: 'scheduled', videoKycSessionId: session._id });
  await _emitUpdate('scheduled', session);
  return serialize(session);
};

const startSession = async (sessionId) => {
  const session = await VideoKycSession.findById(sessionId);
  if (!session) throw ApiError.notFound('Session not found');
  if (session.sessionStatus === 'in_progress') {
    // Session is already live. The seller (or admin) joined again: notify the
    // other side in real time so the admin panel raises a new alert.
    const seller = await Seller.findById(session.sellerId).select('userId businessName businessEmail').lean();
    try {
      const { emitToAdmins } = require('../sockets');
      emitToAdmins('video_kyc:started', {
        sessionId: session._id,
        sellerId: session.sellerId,
        seller,
        scheduledAt: session.scheduledAt,
        roomUrl: roomUrlFor(session._id),
        resumed: true
      });
    } catch (e) {}
    await _emitUpdate('started', session, seller);
    return serialize(session);
  }
  const RESTARTABLE = ['scheduled', 'reschedule_required', 'failed'];
  if (!RESTARTABLE.includes(session.sessionStatus)) throw ApiError.badRequest('Session is not scheduled');
  const isRestart = session.sessionStatus !== 'scheduled';
  session.sessionStatus = 'in_progress';
  session.startedAt = new Date();
  if (isRestart) {
    // Admin restarts a session that needs rescheduling or failed earlier.
    session.verificationOutcome = null;
    session.completedAt = null;
    session.emailStatus = null;
    session.emailError = null;
  }
  session.auditEvents.push({ action: isRestart ? 'session_restarted' : 'session_started', timestamp: new Date() });
  await session.save();
  await Seller.findByIdAndUpdate(session.sellerId, { videoKycStatus: 'in_progress', videoKycSessionId: session._id });
  const seller = await Seller.findById(session.sellerId).select('userId businessName businessEmail').lean();
  try {
    const { emitToAdmins } = require('../sockets');
    emitToAdmins('video_kyc:started', {
      sessionId: session._id,
      sellerId: session.sellerId,
      seller,
      scheduledAt: session.scheduledAt,
      roomUrl: roomUrlFor(session._id)
    });
  } catch (e) {}
  await _emitUpdate('started', session, seller);
  return serialize(session);
};

const rescheduleSession = async (sessionId, newScheduledAt) => {
  const session = await VideoKycSession.findById(sessionId);
  if (!session) throw ApiError.notFound('Session not found');
  const when = new Date(newScheduledAt);
  if (Number.isNaN(when.getTime())) throw ApiError.badRequest('scheduledAt is not a valid date');
  session.scheduledAt = when;
  session.sessionStatus = 'scheduled';
  session.verificationOutcome = null;
  session.completedAt = null;
  session.auditEvents.push({ action: 'session_rescheduled', timestamp: new Date() });
  await session.save();
  await Seller.findByIdAndUpdate(session.sellerId, { videoKycStatus: 'scheduled', videoKycSessionId: session._id });
  await _emitUpdate('rescheduled', session);
  return serialize(session);
};

const cancelSession = async (sessionId) => {
  const session = await VideoKycSession.findById(sessionId);
  if (!session) throw ApiError.notFound('Session not found');
  session.sessionStatus = 'cancelled';
  session.auditEvents.push({ action: 'session_cancelled', timestamp: new Date() });
  await session.save();
  await Seller.findByIdAndUpdate(session.sellerId, { videoKycStatus: 'not_started' });
  await _emitUpdate('cancelled', session);
  return serialize(session);
};

const _sendOutcomeEmail = async (session, seller = null) => {
  const outcome = session.verificationOutcome;
  if (!ALLOWED_OUTCOMES.includes(outcome)) return null;

  const sellerDoc = seller || await Seller.findById(session.sellerId).lean();
  if (!sellerDoc) return null;
  const user = sellerDoc.userId
    ? await User.findById(sellerDoc.userId).select('name email').lean()
    : null;
  const recipientEmail = (user && user.email) || sellerDoc.businessEmail || '';

  const eventType = `VIDEO_KYC_${outcome.toUpperCase()}`;
  const idempotencyKey = `${eventType}:${session._id}`;
  let event = await KycEmailEvent.findOne({ idempotencyKey });

  if (event && event.deliveryStatus === 'SENT') {
    return event;
  }

  if (!recipientEmail) {
    if (session.emailStatus !== 'FAILED' || session.emailError !== 'No recipient email configured') {
      session.emailStatus = 'FAILED';
      session.emailError = 'No recipient email configured';
      await session.save();
      await _emitUpdate('email_updated', session, sellerDoc);
    }
    return null;
  }

  if (!event) {
    event = await KycEmailEvent.create({
      sellerId: session.sellerId,
      applicationId: session.sellerId,
      approvalVersion: 1,
      eventType,
      recipientEmail,
      idempotencyKey,
      deliveryStatus: 'PENDING'
    });
  }

  session.emailStatus = 'PENDING';
  session.emailError = null;
  await session.save();

  try {
    const emailService = require('./email.service');
    const result = await emailService.sendVideoKycOutcomeEmail(user, sellerDoc, session, outcome);
    if (result && result.success) {
      event.deliveryStatus = 'SENT';
      event.sentAt = new Date();
      event.lastError = null;
      session.emailStatus = 'SENT';
      session.emailSentAt = new Date();
      session.emailError = null;
    } else {
      event.deliveryStatus = 'FAILED';
      event.lastError = (result && result.error) || 'Unknown error';
      event.retryCount = (event.retryCount || 0) + 1;
      session.emailStatus = 'FAILED';
      session.emailError = event.lastError;
    }
  } catch (err) {
    event.deliveryStatus = 'FAILED';
    event.lastError = err.message;
    event.retryCount = (event.retryCount || 0) + 1;
    session.emailStatus = 'FAILED';
    session.emailError = err.message;
  }
  await event.save();
  await session.save();
  await _emitUpdate('email_updated', session, sellerDoc);
  return event;
};

const updateOutcome = async (sessionId, verifierId, outcome, notes) => {
  if (!ALLOWED_OUTCOMES.includes(outcome)) {
    throw ApiError.badRequest('Outcome must be verified, failed or reschedule_required');
  }
  const session = await VideoKycSession.findById(sessionId);
  if (!session) throw ApiError.notFound('Session not found');
  if (session.sessionStatus === 'cancelled') throw ApiError.badRequest('Session is cancelled');

  session.sessionStatus = outcome === 'verified' ? 'completed' : (outcome === 'failed' ? 'failed' : 'reschedule_required');
  session.verificationOutcome = outcome;
  session.verifierId = verifierId;
  session.completedAt = new Date();
  session.notes = notes || null;
  session.auditEvents.push({ action: 'outcome_recorded', actorId: verifierId, metadata: { outcome } });
  await session.save();

  const sellerStatus = outcome === 'verified' ? 'completed' : (outcome === 'failed' ? 'failed' : 'reschedule_required');
  await Seller.findByIdAndUpdate(session.sellerId, { videoKycStatus: sellerStatus });

  try {
    await AuditLog.logAction({
      actorId: verifierId,
      actorRole: 'admin',
      action: 'VIDEO_KYC_OUTCOME_RECORDED',
      entity: 'VideoKycSession',
      entityId: session._id,
      newState: { outcome, sessionStatus: session.sessionStatus }
    });
  } catch (e) {}

  const seller = await Seller.findById(session.sellerId).select('userId businessName businessEmail businessLegalName sellerLegalName kycStatus').lean();
  await _emitUpdate('outcome_recorded', session, seller);

  // Automatically email the seller about the completed Video KYC outcome.
  _sendOutcomeEmail(session, seller).catch((err) => {
    logger.error(`Video KYC outcome email failed for session ${session._id}: ${err.message}`);
  });

  return serialize(session);
};

module.exports = {
  listSessions,
  listAllSessions,
  scheduleSession,
  startSession,
  rescheduleSession,
  cancelSession,
  updateOutcome,
  serialize
};
