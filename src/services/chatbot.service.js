const crypto = require('crypto');
const Conversation = require('../models/conversation.model');
const ChatbotSetting = require('../models/chatbotSetting.model');
const { User } = require('../models');
const productService = require('./product.service');
const orderService = require('./order.service');
const supportService = require('./support.service');
const aiProvider = require('./aiProvider.service');
const i18n = require('./chatbot.i18n');
const ApiError = require('../utils/apiError');


const sanitize = (text, maxLength) => String(text || '').replace(/<[^>]*>/g, '').trim().slice(0, maxLength);

const detectLanguage = (text) => (/[\u0900-\u097F]/.test(text) ? 'hi' : 'en');

const detectIntent = (text) => {
  const lower = text.toLowerCase();
  if (/track|where is my order|order status|my orders|which order|mera order|order kahan|order kab/.test(lower)) return 'order';
  if (/cancel|return|refund|रद्द|रिटर्न|रिफंड|wapis/.test(lower)) return 'faq';
  if (/support|human|agent|help|ticket|contact|sahayata|madad/.test(lower)) return 'support';
  if (/cart|checkout|coupon|shipping|gst|wallet|कार्ट|कूपन/.test(lower)) return 'cart';
  if (/show|find|search|product|buy|price|under|cheap|best|recommend|dikhao|chahiye|lao|mangta|mangti|उत्पाद|दिखाओ|चाहिए|कीमत/.test(lower)) return 'product';
  if (/\d/.test(lower) && /ke andar|under|below|rs|rupees|₹/.test(lower)) return 'product';
  return 'faq';
  if (/cart|checkout|coupon|shipping|gst|total/.test(lower)) return 'cart';
  if (/show|find|search|product|buy|price|under|cheap|best|recommend/.test(lower)) return 'product';
  return 'faq';
};

const parseMaxPrice = (text) => {
  const match = text.match(/(?:under|below|less than|max|upto|up to)\s*(?:rs\.?|₹|inr)?\s*([\d,]+)/i);
  if (!match) return null;
  const value = Number(match[1].replace(/,/g, ''));
  return Number.isFinite(value) ? value * 100 : null;
};

const cleanSearchTerm = (text) => {
  return text
    .replace(/show|find|search|me|please|products?|items?/gi, '')
    .replace(/under|below|less than|max|upto|up to/gi, '')
    .replace(/rs\.?|₹|inr/gi, '')
    .replace(/\d[\d,]*/g, '')
    .replace(/\s+/g, ' ')
    .trim();
};

const mapProduct = (product) => ({
  _id: product._id,
  name: product.name,
  price: product.price,
  image:
    product?.images?.[0]?.secureUrl ||
    product?.images?.[0]?.url ||
    product?.thumbnail ||
    null,
  rating: product.rating || 0,
  stock: product.stock ?? 0,
  slug: product.slug || null
});

const getSettings = async () => {
  let settings = await ChatbotSetting.findOne();
  if (!settings) settings = await ChatbotSetting.create({});
  if (!Array.isArray(settings.supportedLanguages) || !settings.supportedLanguages.length) {
    settings.supportedLanguages = i18n.SUPPORTED_LANGUAGES;
  }
  if (!settings.supportedLanguages.includes('hinglish')) settings.supportedLanguages.push('hinglish');
  if (!settings.defaultLanguage) settings.defaultLanguage = 'en';
  await settings.save().catch(() => {});
  return settings;
};

const getPublicConfig = async (lang) => {
  const settings = await getSettings();
  const language = i18n.normalizeLanguage(lang) || settings.defaultLanguage || 'en';
  const bundle = i18n.getBundle(language, settings);
  return {
    enabled: settings.enabled,
    language,
    welcomeMessage: bundle.welcomeMessage,
    suggestedQuestions: bundle.suggestedQuestions,
    supportedLanguages: settings.supportedLanguages,
    defaultLanguage: settings.defaultLanguage || 'en'
  };
};

const getOrCreateConversation = async (conversationId, userId, language) => {
  let conversation = await Conversation.findOne({ conversationId });
  if (!conversation) {
    conversation = await Conversation.create({
      conversationId,
      user: userId || null,
      language,
      messages: [],
      context: {}
    });
  }
  if (userId && !conversation.user) conversation.user = userId;
  conversation.language = language || conversation.language;
  return conversation;
};

const getConversationForUser = async (conversationId, userId) => {
  const conversation = await Conversation.findOne({ conversationId });
  if (!conversation) throw ApiError.notFound('Conversation not found');
  if (conversation.user && String(conversation.user) !== String(userId)) {
    throw ApiError.forbidden('You do not have permission to view this conversation');
  }
  return conversation;
};

const searchProducts = async (message, language) => {
  const maxPrice = parseMaxPrice(message);
  const normalizedMessage = i18n.normalizeSearchQuery(message);
  const term = cleanSearchTerm(normalizedMessage);
  const candidates = [term, ...term.split(' ')].filter((value) => value && value.length > 1);
  if (!candidates.length) candidates.push(message.replace(/under.*$/i, '').trim());

  let products = [];
  for (const candidate of candidates) {
    const result = await productService.getProducts(
      { search: candidate },
      { page: 1, limit: 8, sort: '-createdAt' }
    );
    const found = Array.isArray(result?.products) ? result.products : Array.isArray(result) ? result : [];
    if (found.length) {
      products = found;
      break;
    }
  }

  const filtered = maxPrice ? products.filter((p) => Number(p.price || 0) <= maxPrice) : products;
  return filtered.slice(0, 5).map(mapProduct);
};

const formatOrderReply = (order) => {
  const status = order.status || 'pending';
  const payment = order.paymentStatus || 'pending';
  const expected = order.expectedDelivery
    ? new Date(order.expectedDelivery).toLocaleDateString('en-IN')
    : null;
  let reply = `Order ${order.orderId || order._id}: status is ${status}, payment is ${payment}.`;
  if (expected) reply += ` Expected delivery: ${expected}.`;
  return reply;
};

const trackOrders = async (user, message, conversation, lang, bundle) => {
  if (!user) {
    return {
      reply: bundle.notLoggedInOrders,
      quickReplies: ['Sign in', 'Find products']
    };
  }

  const recentResult = await orderService.getUserOrders(user._id, {}, { page: 1, limit: 5 });
  const orders = Array.isArray(recentResult?.orders)
    ? recentResult.orders
    : Array.isArray(recentResult?.data)
    ? recentResult.data
    : [];

  const matchedOrder = orders.find((order) => {
    const orderId = String(order.orderId || order._id || '');
    return orderId && message.toLowerCase().includes(orderId.toLowerCase());
  });

  if (matchedOrder) {
    if (conversation.context) {
      conversation.context.awaitingOrderId = false;
      conversation.markModified('context');
    }
    return {
      reply: bundle.orderStatus(matchedOrder),
      quickReplies: bundle.quickReplies.order
    };
  }

  if (conversation.context?.awaitingOrderId) {
    return {
      reply: bundle.orderNotFound,
      quickReplies: ['My orders', 'Need help']
    };
  }

  if (!orders.length) {
    return {
      reply: bundle.noOrders,
      quickReplies: ['Find products']
    };
  }

  if (orders.length === 1) {
    return {
      reply: bundle.orderStatus(orders[0]),
      quickReplies: bundle.quickReplies.order
    };
  }

  const list = orders
    .map((order) => `- ${order.orderId || order._id} (${order.status || 'pending'})`)
    .join('\n');
  if (conversation.context) {
    conversation.context.awaitingOrderId = true;
    conversation.markModified('context');
  }
  return {
    reply: bundle.orderTrackingMultiple.replace('{list}', list),
    quickReplies: orders.slice(0, 3).map((order) => order.orderId || String(order._id))
  };
};

const createSupportTicket = async (user, message, bundle) => {
  if (!user) {
    return {
      reply: bundle.supportLoginRequired,
      quickReplies: ['Sign in', 'Find products']
    };
  }
  const ticket = await supportService.createTicket(user._id, {
    subject: 'Chatbot support request',
    description: message,
    category: 'general',
    priority: 'medium'
  });
  return {
    reply: bundle.supportTicketCreated(ticket._id),
    ticketId: ticket._id,
    quickReplies: bundle.quickReplies.support
  };
};

const getFaqReply = (bundle, message) => {
  const found = (bundle.faqs || []).find((item) => {
    try {
      return new RegExp(item.match, 'i').test(message);
    } catch (err) {
      return false;
    }
  });
  return found ? found.answer : null;
};

const processMessage = async ({ conversationId, userId, message, language, productId, variantId, compareProductIds }) => {
  console.log('PM compareProductIds', compareProductIds);
  const settings = await getSettings();
  if (!settings.enabled) {
    throw ApiError.badRequest('Chatbot is currently disabled', [], 'CHATBOT_DISABLED');
  }

  const cleanMessage = sanitize(message, settings.maxMessageLength);
  if (!cleanMessage) throw ApiError.badRequest('Message is required', [], 'INVALID_MESSAGE');

  const requestedLang = i18n.normalizeLanguage(language);
  const convId = conversationId || crypto.randomUUID();
  const existingConversation = await Conversation.findOne({ conversationId: convId });
  const user = userId ? await User.findById(userId).select('-password') : null;
  const detectedLang = i18n.detectLanguage(cleanMessage);
  const lang =
    requestedLang ||
    i18n.normalizeLanguage(existingConversation?.language) ||
    i18n.normalizeLanguage(user?.languagePreference) ||
    detectedLang;

  const conversation = await getOrCreateConversation(convId, userId || null, lang);
  const bundle = i18n.getBundle(lang, settings);

  let productContext = [];
  let loadedProduct = null;
  let selectedVariantInfo = null;
  if (productId) {
    try {
      const product = await productService.getProductById(productId, {});
      loadedProduct = product;
      const variants = Array.isArray(product.variants) ? product.variants : [];
      const selectedVariant = variantId
        ? variants.flatMap((group) => group.options || []).find((option) => String(option._id || option.id) === String(variantId))
        : null;
      selectedVariantInfo = selectedVariant ? {
        variantId: String(selectedVariant._id || selectedVariant.id),
        name: selectedVariant.name,
        sku: selectedVariant.sku,
        price: selectedVariant.price,
        stock: selectedVariant.stock
      } : null;
      productContext = [{
        productId: String(product._id),
        name: product.name,
        category: product.category?.name || null,
        brand: product.brand?.name || null,
        description: product.description,
        price: product.price,
        stock: product.stock,
        selectedVariant: selectedVariantInfo
      }];
    } catch (err) {
      productContext = [];
    }
  }

  let comparison = null;
  let products = [];
  console.log('CMP CHECK', Array.isArray(compareProductIds), compareProductIds && compareProductIds.length);
  if (Array.isArray(compareProductIds) && compareProductIds.length >= 2) {
    try {
      const comparedProducts = await Promise.all(
        compareProductIds.slice(0, 4).map((id) => productService.getProductById(id, {}))
      );
      comparison = {
        products: comparedProducts.map((p) => ({
          productId: String(p._id),
          name: p.name,
          price: p.price,
          stock: p.stock,
          rating: p.rating || 0,
          brand: p.brand?.name || null,
          category: p.category?.name || null
        }))
      };
      const names = comparison.products.map((p) => p.name).join(' vs ');
      const cheapest = comparison.products.reduce((a, b) => (a.price <= b.price ? a : b));
      products = comparedProducts.map(mapProduct);
      reply = `Comparing ${names}. Lowest price: ${cheapest.name} at ${cheapest.price}.`;
    } catch (err) {
      console.log('COMPARISON ERROR', err.message);
      comparison = null;
    }
  }

  const intent = conversation.context?.awaitingOrderId ? 'order' : detectIntent(cleanMessage);

  let reply = null;
  if (loadedProduct) {
    products = [{ ...mapProduct(loadedProduct), selectedVariant: selectedVariantInfo }];
  }
  let quickReplies = bundle.suggestedQuestions.slice(0, 4);
  let ticketId = null;
  let escalated = false;

  if (settings.aiEnabled && !comparison) {
    reply = await aiProvider.generateReply({ message: cleanMessage, settings, productContext });
  }

  if (!reply) {
    switch (intent) {
      case 'product': {
        products = await searchProducts(cleanMessage, lang);
        const productTerm = cleanSearchTerm(i18n.normalizeSearchQuery(cleanMessage)) || cleanMessage;
        reply = products.length
          ? bundle.productFound(products.length, productTerm)
          : bundle.productNotFound(productTerm);
        quickReplies = bundle.quickReplies.product;
        break;
      }
      case 'order': {
        const result = await trackOrders(user, cleanMessage, conversation, lang, bundle);
        reply = result.reply;
        quickReplies = result.quickReplies || quickReplies;
        break;
      }
      case 'support': {
        const result = await createSupportTicket(user, cleanMessage, bundle);
        reply = result.reply;
        ticketId = result.ticketId || null;
        escalated = Boolean(ticketId);
        quickReplies = result.quickReplies || quickReplies;
        break;
      }
      case 'cart': {
        reply = bundle.cartHelp;
        quickReplies = bundle.quickReplies.cart;
        break;
      }
      default: {
        reply = getFaqReply(bundle, cleanMessage);
        if (!reply) reply = bundle.fallbackMessage;
        quickReplies = bundle.suggestedQuestions.slice(0, 4);
      }
    }
  }

  if (loadedProduct) {
    const selectedProductWithVariant = { ...mapProduct(loadedProduct), selectedVariant: selectedVariantInfo };
    products = [selectedProductWithVariant, ...products.filter((p) => String(p._id || p.id) !== String(loadedProduct._id))];
  }

  if (!settings.aiEnabled && loadedProduct && selectedVariantInfo) {
    reply = `${loadedProduct.name}: ${selectedVariantInfo.name || 'selected variant'} (SKU ${selectedVariantInfo.sku || 'N/A'}) has ${selectedVariantInfo.stock ?? 0} in stock.`;
  } else if (!settings.aiEnabled && loadedProduct) {
    reply = `${loadedProduct.name} is available with ${loadedProduct.stock ?? 0} in stock.`;
  }

  if (user && user.languagePreference !== lang) {
    user.languagePreference = lang;
    await user.save().catch(() => {});
  }

  conversation.messages.push({ sender: 'user', text: cleanMessage, language: lang, createdAt: new Date() });
  conversation.messages.push({
    sender: 'bot',
    text: reply,
    products: products.map((p) => p._id).filter(Boolean),
    quickReplies,
    language: lang,
    createdAt: new Date()
  });
  conversation.language = lang;
  conversation.lastMessageAt = new Date();
  conversation.context = conversation.context || {};
  conversation.markModified('context');
  await conversation.save();

  return {
    conversationId: convId,
    reply,
    products,
    quickReplies,
    language: lang,
    ticketId,
    escalated,
    comparison
  };
};

const updateSettings = async (payload) => {
  const settings = await getSettings();
  const allowed = [
    'enabled',
    'aiEnabled',
    'provider',
    'model',
    'rateLimitPerMinute',
    'maxMessageLength',
    'welcomeMessage',
    'suggestedQuestions',
    'supportedLanguages',
    'defaultLanguage',
    'enabledLanguages',
    'localized'
  ];
  allowed.forEach((key) => {
    if (Object.prototype.hasOwnProperty.call(payload, key)) {
      settings[key] = payload[key];
    }
  });
  await settings.save();
  return settings;
};

module.exports = {
  getSettings,
  getPublicConfig,
  getConversationForUser,
  processMessage,
  updateSettings
};
