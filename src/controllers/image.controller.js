/**
 * @file Image Proxy Controller
 * Streams remote product images through the backend so clients on restricted
 * networks (for example an Android emulator with no internet) can still show
 * images. Only known image hosts are allowed.
 */
const catchAsync = require('../utils/catchAsync');
const ApiError = require('../utils/apiError');

const ALLOWED_HOSTS = [
  'res.cloudinary.com',
  'cloudinary.com',
  'encrypted-tbn0.gstatic.com',
  'encrypted-tbn1.gstatic.com',
  'encrypted-tbn2.gstatic.com',
  'encrypted-tbn3.gstatic.com',
  'lh3.googleusercontent.com',
  'images.unsplash.com',
  'firebasestorage.googleapis.com',
  'storage.googleapis.com'
];

const isAllowedHost = (hostname) =>
  ALLOWED_HOSTS.some((host) => hostname === host || hostname.endsWith(`.${host}`));

const proxyImage = catchAsync(async (req, res) => {
  const raw = typeof req.query.url === 'string' ? req.query.url : '';
  if (!raw) throw ApiError.badRequest('Image URL is required');

  let target;
  try {
    target = new URL(raw);
  } catch (_) {
    throw ApiError.badRequest('Invalid image URL');
  }
  if (target.protocol !== 'https:' && target.protocol !== 'http:') {
    throw ApiError.badRequest('Invalid image URL');
  }
  if (!isAllowedHost(target.hostname)) {
    throw ApiError.badRequest('Image host is not allowed');
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);
  let upstream;
  try {
    upstream = await fetch(target.toString(), {
      signal: controller.signal,
      redirect: 'manual',
      headers: { Accept: 'image/*' }
    });
  } catch (err) {
    if (err && err.name === 'AbortError') {
      throw new ApiError(504, 'Image fetch timed out', 'IMAGE_TIMEOUT');
    }
    throw new ApiError(502, 'Could not fetch image', 'IMAGE_FETCH_FAILED');
  } finally {
    clearTimeout(timer);
  }

  if (upstream.status >= 300 && upstream.status < 400) {
    throw ApiError.notFound('Image not found');
  }
  if (!upstream.ok) throw ApiError.notFound('Image not found');

  const contentType = upstream.headers.get('content-type') || 'image/jpeg';
  if (!contentType.startsWith('image/')) {
    throw ApiError.badRequest('URL is not an image');
  }

  const buffer = Buffer.from(await upstream.arrayBuffer());
  res.set('Content-Type', contentType);
  res.set('Cache-Control', 'public, max-age=86400');
  res.send(buffer);
});

module.exports = { proxyImage };
