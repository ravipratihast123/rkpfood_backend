const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const config = require('../src/config');
const { User } = require('../src/models');

(async () => {
  await mongoose.connect(config.mongo.uri, { serverSelectionTimeoutMS: 10000 });
  const email = 'admin@ecommerce.com';
  const password = 'Admin@123456';
  let user = await User.findOne({ email });
  if (!user) {
    const hashed = await bcrypt.hash(password, 12);
    user = await User.create({ name: 'Super Admin', email, password: hashed, role: 'admin', isEmailVerified: true, isActive: true });
    console.log('created', user._id.toString());
  } else {
    user.password = await bcrypt.hash(password, 12);
    user.role = 'admin';
    user.isEmailVerified = true;
    user.isActive = true;
    await user.save();
    console.log('updated', user._id.toString());
  }
  await mongoose.disconnect();
  process.exit(0);
})().catch((err) => { console.error(err.message); process.exit(1); });
