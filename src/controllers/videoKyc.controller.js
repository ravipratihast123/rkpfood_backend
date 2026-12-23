const catchAsync = require('../utils/catchAsync');
const ApiResponse = require('../utils/apiResponse');
const videoKycService = require('../services/videoKyc.service');

const listSessions = catchAsync(async (req, res) => {
  const sessions = await videoKycService.listSessions(req.seller._id);
  ApiResponse.success(res, 'Sessions fetched', sessions);
});

const scheduleSession = catchAsync(async (req, res) => {
  const session = await videoKycService.scheduleSession(req.seller._id, req.body.scheduledAt, req.body.consentReference);
  ApiResponse.success(res, 'Session scheduled', session);
});

const startSession = catchAsync(async (req, res) => {
  const session = await videoKycService.startSession(req.params.id);
  ApiResponse.success(res, 'Session started', session);
});

const rescheduleSession = catchAsync(async (req, res) => {
  const session = await videoKycService.rescheduleSession(req.params.id, req.body.scheduledAt);
  ApiResponse.success(res, 'Session rescheduled', session);
});

const cancelSession = catchAsync(async (req, res) => {
  const session = await videoKycService.cancelSession(req.params.id);
  ApiResponse.success(res, 'Session cancelled', session);
});

const updateOutcome = catchAsync(async (req, res) => {
  const session = await videoKycService.updateOutcome(req.params.id, req.user._id, req.body.outcome, req.body.notes);
  ApiResponse.success(res, 'Outcome recorded', session);
});

module.exports = { listSessions, scheduleSession, startSession, rescheduleSession, cancelSession, updateOutcome };
