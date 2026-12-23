# Backend API — Multi-Vendor E-Commerce Platform

A production-ready Node.js, Express, and MongoDB REST API backend service with complete subscription limits enforcement, Razorpay payments, and role-based access control.

## Technologies
- **Runtime**: Node.js & Express.js
- **Database**: MongoDB with Mongoose ODM
- **Authentication**: Firebase Admin SDK & JWT with refresh tokens
- **Payments**: Razorpay SDK with webhook signature verification & idempotency
- **Media**: Cloudinary server-side signed uploads
- **Documentation**: Swagger UI at `/api-docs`

## Base URL
`/api/v1`

## API Endpoints Summary
- `/api/v1/auth`: Login, register, token refresh, password resets
- `/api/v1/products`: Public search & catalog, seller product management, admin product approvals
- `/api/v1/categories` & `/api/v1/subcategories` & `/api/v1/brands`
- `/api/v1/cart` & `/api/v1/wishlist` & `/api/v1/addresses`
- `/api/v1/orders`: Multi-vendor orders, customer tracking, seller fulfillment
- `/api/v1/payments` & `/api/v1/webhooks`: Razorpay checkout, verification, webhook handlers
- `/api/v1/subscription`:
  - Public plans: `GET /api/v1/subscription/plans`
  - Seller subscription, usage, checkout, verify, renew, upgrade
  - Admin plan CRUD, platform subscriptions, recurring revenue reports
- `/api/v1/seller`: Seller profile, bank details, dashboard, analytics
- `/api/v1/admin`: Admin dashboard, seller approvals/rejections/blocks, user moderation, audit logs
- `/api/v1/support`: Tickets, message threads, returns, refunds
- `/api/v1/notifications` & `/api/v1/invoices`
