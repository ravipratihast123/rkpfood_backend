const { requireKycApproved } = require('../src/middleware/auth.middleware');

function makeRes() {
  const res = { statusCode: 200, body: null };
  res.status = (code) => { res.statusCode = code; return res; };
  res.json = (payload) => { res.body = payload; return res; };
  return res;
}

describe('requireKycApproved', () => {
  test('calls next when seller KYC is verified', () => {
    const req = { user: { _id: 'u1' }, seller: { kycStatus: 'approved' } };
    const res = makeRes();
    let nextCalled = false;
    requireKycApproved(req, res, () => { nextCalled = true; });
    expect(nextCalled).toBe(true);
    expect(res.statusCode).toBe(200);
  });

  test('returns 403 when seller KYC is not verified', () => {
    const req = { user: { _id: 'u1' }, seller: { kycStatus: 'in_progress' } };
    const res = makeRes();
    let nextCalled = false;
    requireKycApproved(req, res, () => { nextCalled = true; });
    expect(nextCalled).toBe(false);
    expect(res.statusCode).toBe(403);
    expect(res.body && res.body.code).toBe('KYC_REQUIRED');
  });
});
