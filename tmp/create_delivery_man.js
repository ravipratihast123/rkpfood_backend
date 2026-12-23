const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
require('dotenv').config();
const { User, DeliveryMan } = require('../src/models');

async function main() {
  await mongoose.connect(process.env.MONGODB_URI || 'mongodb://localhost:27017/ecommerce_platform');
  const email = 'delivery@test.com';
  const password = 'Delivery@123';
  let user = await User.findOne({ email });
  if (!user) {
    const hashed = await bcrypt.hash(password, 10);
    user = await User.create({
      name: 'Test Delivery Man',
      email,
      password: hashed,
      role: 'delivery_man',
      phone: '9999999999',
      isEmailVerified: true,
      isActive: true
    });
  } else {
    user.role = 'delivery_man';
    user.password = await bcrypt.hash(password, 10);
    await user.save();
  }
  let dm = await DeliveryMan.findOne({ user: user._id });
  if (!dm) {
    dm = await DeliveryMan.create({ user: user._id, name: user.name, phone: user.phone, isActive: true, isAvailable: true });
  }
  console.log('USER_ID=' + user._id);
  console.log('DELIVERY_MAN_ID=' + dm._id);
  console.log('EMAIL=' + email);
  console.log('PASSWORD=' + password);
  await mongoose.disconnect();
}
main().catch((e) => { console.error(e); process.exit(1); });