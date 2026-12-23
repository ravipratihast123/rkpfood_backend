const SUPPORTED_LANGUAGES = ['en', 'hi', 'hinglish'];

const STRONG_HINGLISH_MARKERS = [
  'mujhe', 'chahiye', 'dikhao', 'karo', 'kya', 'hai', 'hain', 'ka', 'ki', 'ke',
  'mein', 'main', 'aur', 'nahi', 'nahin', 'kaise', 'kab', 'kahan', 'kitna',
  'kitne', 'rupees', 'rs', 'andar', 'wala', 'wali', 'liye', 'batao', 'btao'
];

const DEFAULT_BUNDLES = {
  en: {
    welcomeMessage: 'Hi! I can help you find products, track orders, and answer support questions.',
    suggestedQuestions: ['Show me products under 1000', 'Track my order', 'How do I return a product?'],
    fallbackMessage: 'I can help you find products, track orders, apply coupons, and create support tickets. Try asking "show mobile phones under 2000" or "track my order".',
    productFound: (count, term) => `I found ${count} product(s) for "${term}".`,
    productNotFound: (term) => `I could not find products for "${term}". Try a category, brand, or price like "under 1000".`,
    notLoggedInOrders: 'Please sign in to track your orders. You can also check order status from My Orders after login.',
    noOrders: 'You have no orders yet. You can start shopping from the products page.',
    orderNotFound: 'I could not find that order. Please reply with your full order number, for example ORD-12345.',
    orderTrackingMultiple: 'You have multiple orders:\n{list}\n\nReply with the order number you want to track.',
    orderStatus: (order) => `Order ${order.orderId || order._id}: status is ${order.status || 'pending'}, payment is ${order.paymentStatus || 'pending'}.`,
    supportTicketCreated: (id) => `I created support ticket ${id}. Our support team will reply soon.`,
    supportLoginRequired: 'Please sign in to create a support ticket. You can also visit the Support page.',
    cartHelp: 'You can add products from product pages, update quantities in the cart, apply coupons at checkout, and complete payment through Razorpay, wallet, or COD. I can also help you find products or track orders.',
    quickReplies: {
      product: ['Show more', 'Track my order', 'Need help'],
      order: ['Track another order', 'Need help'],
      support: ['Track my order', 'Find products'],
      cart: ['Find products', 'Track my order', 'Need help']
    }
  },
  hi: {
    welcomeMessage: 'नमस्ते! मैं आपकी खरीदारी में मदद कर सकता हूँ। आप उत्पाद खोज सकते हैं, ऑर्डर ट्रैक कर सकते हैं और सहायता ले सकते हैं।',
    suggestedQuestions: ['1000 रुपये के अंदर उत्पाद दिखाओ', 'मेरा ऑर्डर ट्रैक करो', 'रिटर्न कैसे करें?'],
    fallbackMessage: 'मैं उत्पाद खोजने, ऑर्डर ट्रैक करने, कूपन लगाने और सहायता टिकट बनाने में मदद कर सकता हूँ। उदाहरण: "2000 ke andar mobile dikhao" या "track my order"।',
    productFound: (count, term) => `मुझे "${term}" के लिए ${count} उत्पाद मिले।`,
    productNotFound: (term) => `"${term}" के लिए कोई उत्पाद नहीं मिला। श्रेणी, ब्रांड या कीमत जैसे "1000 ke andar" ट्राई करें।`,
    notLoggedInOrders: 'ऑर्डर ट्रैक करने के लिए कृपया लॉगिन करें। लॉगिन के बाद My Orders से भी देख सकते हैं।',
    noOrders: 'आपका अभी तक कोई ऑर्डर नहीं है। आप उत्पाद पेज से खरीदारी शुरू कर सकते हैं।',
    orderNotFound: 'वह ऑर्डर नहीं मिला। कृपया पूरा ऑर्डर नंबर लिखें, जैसे ORD-12345।',
    orderTrackingMultiple: 'आपके कई ऑर्डर हैं:\n{list}\n\nजिस ऑर्डर का स्टेटस चाहिए, उसका ऑर्डर नंबर लिखें।',
    orderStatus: (order) => `ऑर्डर ${order.orderId || order._id}: स्टेटस ${order.status || 'pending'} है, भुगतान ${order.paymentStatus || 'pending'} है।`,
    supportTicketCreated: (id) => `मैंने सहायता टिकट ${id} बनाया है। हमारी टीम जल्द जवाब देगी।`,
    supportLoginRequired: 'सहायता टिकट बनाने के लिए कृपया लॉगिन करें। आप Support पेज भी इस्तेमाल कर सकते हैं।',
    cartHelp: 'आप उत्पाद पेज से कार्ट में जोड़ सकते हैं, कार्ट में मात्रा बदल सकते हैं, चेकआउट पर कूपन लगा सकते हैं और Razorpay, वॉलेट या COD से भुगतान कर सकते हैं। मैं उत्पाद खोजने या ऑर्डर ट्रैक करने में भी मदद कर सकता हूँ।',
    quickReplies: {
      product: ['और दिखाओ', 'मेरा ऑर्डर ट्रैक करो', 'मदद चाहिए'],
      order: ['दूसरा ऑर्डर ट्रैक करो', 'मदद चाहिए'],
      support: ['मेरा ऑर्डर ट्रैक करो', 'उत्पाद खोजो'],
      cart: ['उत्पाद खोजो', 'मेरा ऑर्डर ट्रैक करो', 'मदद चाहिए']
    }
  },
  hinglish: {
    welcomeMessage: 'Namaste! Main aapki shopping mein help kar sakta hoon. Products search karo, order track karo, ya support lo.',
    suggestedQuestions: ['1000 ke andar products dikhao', 'Mera order track karo', 'Return kaise karein?'],
    fallbackMessage: 'Main products search, order tracking, coupon help, aur support ticket banane mein help kar sakta hoon. Try: "mobile under 2000" ya "track my order".',
    productFound: (count, term) => `Mujhe "${term}" ke liye ${count} product mile.`,
    productNotFound: (term) => `"${term}" ke liye koi product nahi mila. Category, brand, ya price jaise "1000 ke andar" try karo.`,
    notLoggedInOrders: 'Order track karne ke liye please login karo. Login ke baad My Orders se bhi dekh sakte ho.',
    noOrders: 'Aapka abhi koi order nahi hai. Products page se shopping start karo.',
    orderNotFound: 'Woh order nahi mila. Please full order number likho, jaise ORD-12345.',
    orderTrackingMultiple: 'Aapke multiple orders hain:\n{list}\n\nJis order ka status chahiye, uska order number likho.',
    orderStatus: (order) => `Order ${order.orderId || order._id}: status ${order.status || 'pending'} hai, payment ${order.paymentStatus || 'pending'} hai.`,
    supportTicketCreated: (id) => `Maine support ticket ${id} bana diya hai. Team jaldi reply karegi.`,
    supportLoginRequired: 'Support ticket banane ke liye please login karo. Aap Support page bhi use kar sakte ho.',
    cartHelp: 'Aap product pages se cart mein add kar sakte ho, cart mein quantity change kar sakte ho, checkout par coupon apply kar sakte ho, aur Razorpay, wallet, ya COD se payment kar sakte ho. Main products search ya order tracking mein bhi help kar sakta hoon.',
    quickReplies: {
      product: ['Aur dikhao', 'Mera order track karo', 'Help chahiye'],
      order: ['Dusra order track karo', 'Help chahiye'],
      support: ['Mera order track karo', 'Products search karo'],
      cart: ['Products search karo', 'Mera order track karo', 'Help chahiye']
    }
  }
};

const FAQS = {
  en: [
    { match: /place an order|how.*buy|place order/i, answer: 'To place an order: add products to your cart, open Checkout, choose an address and payment method, then confirm. Payment is verified on the server before the order is confirmed.' },
    { match: /cancel/i, answer: 'You can cancel an order while it is pending, confirmed, or processing. Open My Orders, select the order, and use Cancel Order. Packed or shipped orders cannot be cancelled.' },
    { match: /return/i, answer: 'Returns are available for delivered orders. Open the order and start a return request, or create a support ticket if you need help.' },
    { match: /refund/i, answer: 'Refunds are processed after a return is approved. You can track refund status in your account.' },
    { match: /coupon/i, answer: 'Apply a coupon on the Cart or Checkout page. The server validates the coupon, discount, and cart total before it is applied.' },
    { match: /wallet/i, answer: 'You can recharge your wallet with Razorpay and use the main balance at checkout. Promotional cashback has its own spending limit.' },
    { match: /invoice/i, answer: 'Invoices are generated when an order is packed. Open the order details page and download the invoice PDF.' },
    { match: /support|contact/i, answer: 'You can create a support ticket here by asking for human support, or use the Support page in your account.' }
  ],
  hi: [
    { match: /order|ऑर्डर|kaise.*order/i, answer: 'ऑर्डर देने के लिए: उत्पाद कार्ट में जोड़ें, चेकआउट खोलें, पता और भुगतान चुनें, फिर कन्फर्म करें। भुगतान सर्वर पर वेरिफाई होता है।' },
    { match: /cancel|रद्द/i, answer: 'आप pending, confirmed या processing ऑर्डर रद्द कर सकते हैं। My Orders खोलें, ऑर्डर चुनें और Cancel Order इस्तेमाल करें। Packed या shipped ऑर्डर रद्द नहीं होते।' },
    { match: /return|रिटर्न|वापसी/i, answer: 'Delivered ऑर्डर के लिए रिटर्न उपलब्ध है। ऑर्डर खोलें और रिटर्न रिक्वेस्ट शुरू करें, या सहायता टिकट बनाएं।' },
    { match: /refund|रिफंड/i, answer: 'रिटर्न approve होने के बाद रिफंड प्रोसेस होता है। आप अपने अकाउंट में रिफंड स्टेटस देख सकते हैं।' },
    { match: /coupon|कूपन/i, answer: 'कार्ट या चेकआउट पेज पर कूपन लगाएं। सर्वर कूपन, छूट और कार्ट टोटल वेरिफाई करता है।' },
    { match: /wallet|वॉलेट/i, answer: 'आप Razorpay से वॉलेट रिचार्ज कर सकते हैं और चेकआउट पर मेन बैलेंस इस्तेमाल कर सकते हैं।' },
    { match: /invoice|इनवॉइस/i, answer: 'ऑर्डर pack होने पर इनवॉइस बनता है। ऑर्डर डिटेल पेज खोलें और PDF डाउनलोड करें।' },
    { match: /support|सहायता|contact/i, answer: 'आप यहां human support मांगकर टिकट बना सकते हैं या Support पेज इस्तेमाल कर सकते हैं।' }
  ],
  hinglish: [
    { match: /order|kaise.*order/i, answer: 'Order place karne ke liye: products cart mein add karo, Checkout kholo, address aur payment choose karo, phir confirm karo. Payment server par verify hota hai.' },
    { match: /cancel|rad/i, answer: 'Aap pending, confirmed ya processing order cancel kar sakte ho. My Orders kholo, order choose karo aur Cancel Order use karo. Packed ya shipped orders cancel nahi hote.' },
    { match: /return/i, answer: 'Delivered orders ke liye returns available hain. Order kholo aur return request start karo, ya support ticket banao.' },
    { match: /refund/i, answer: 'Return approve hone ke baad refund process hota hai. Aap account mein refund status track kar sakte ho.' },
    { match: /coupon/i, answer: 'Cart ya Checkout page par coupon apply karo. Server coupon, discount aur cart total verify karta hai.' },
    { match: /wallet/i, answer: 'Aap Razorpay se wallet recharge kar sakte ho aur checkout par main balance use kar sakte ho.' },
    { match: /invoice/i, answer: 'Order packed hone par invoice generate hota hai. Order details page kholo aur invoice PDF download karo.' },
    { match: /support|help|contact/i, answer: 'Aap yahan human support mang kar ticket bana sakte ho, ya Support page use kar sakte ho.' }
  ]
};

const SEARCH_ALIASES = {
  'मोबाइल': 'mobile',
  'फोन': 'phone',
  'शर्ट': 'shirt',
  'टीशर्ट': 'tshirt',
  'टी शर्ट': 'tshirt',
  'जूते': 'shoes',
  'जूता': 'shoes',
  'जैकेट': 'jacket',
  'लैपटॉप': 'laptop',
  'मोबाइल': 'mobile',
  'कमीज': 'shirt',
  'पैंट': 'pants',
  'मुझे': '',
  'चाहिए': '',
  'के अंदर': '',
  'दिखाओ': '',
  'दिखाओ।': '',
  'ke andar': '',
  'ke under': '',
  'andar': '',
  'under': '',
  'mujhe': '',
  'chahiye': '',
  'dikhao': '',
  'dikha': '',
  'karo': ''
};

function normalizeLanguage(lang) {
  if (!lang) return null;
  const value = String(lang).toLowerCase().trim();
  if (value === 'hi' || value === 'hindi') return 'hi';
  if (value === 'hinglish') return 'hinglish';
  if (value === 'en' || value === 'english') return 'en';
  return SUPPORTED_LANGUAGES.includes(value) ? value : null;
}

function detectLanguage(text) {
  const value = String(text || '');
  if (/[\u0900-\u097F]/.test(value)) return 'hi';
  const lower = value.toLowerCase();
  if (STRONG_HINGLISH_MARKERS.some((marker) => new RegExp(`\\b${marker}\\b`, 'i').test(lower))) {
    return 'hinglish';
  }
  return 'en';
}

function normalizeSearchQuery(text) {
  let result = String(text || '').toLowerCase();
  Object.keys(SEARCH_ALIASES).forEach((key) => {
    result = result.split(key.toLowerCase()).join(SEARCH_ALIASES[key]);
  });
  result = result.replace(/के अंदर/g, ' ').replace(/चाहिए/g, ' ').replace(/ke andar/g, ' ');
  return result.replace(/\s+/g, ' ').trim();
}

function getBundle(lang, settings) {
  const language = SUPPORTED_LANGUAGES.includes(lang) ? lang : 'en';
  const defaults = DEFAULT_BUNDLES[language];
  const localized = settings?.localized && typeof settings.localized === 'object'
    ? settings.localized[language] || {}
    : {};
  return {
    welcomeMessage: localized.welcomeMessage || defaults.welcomeMessage,
    suggestedQuestions: Array.isArray(localized.suggestedQuestions) && localized.suggestedQuestions.length
      ? localized.suggestedQuestions
      : (Array.isArray(settings?.suggestedQuestions) && settings.suggestedQuestions.length && language === 'en'
        ? settings.suggestedQuestions
        : defaults.suggestedQuestions),
    fallbackMessage: localized.fallbackMessage || defaults.fallbackMessage,
    productFound: defaults.productFound,
    productNotFound: defaults.productNotFound,
    notLoggedInOrders: defaults.notLoggedInOrders,
    noOrders: defaults.noOrders,
    orderNotFound: defaults.orderNotFound,
    orderTrackingMultiple: defaults.orderTrackingMultiple,
    orderStatus: defaults.orderStatus,
    supportTicketCreated: defaults.supportTicketCreated,
    supportLoginRequired: defaults.supportLoginRequired,
    cartHelp: defaults.cartHelp,
    quickReplies: defaults.quickReplies,
    faqs: Array.isArray(localized.faqs) && localized.faqs.length ? localized.faqs : FAQS[language]
  };
}

module.exports = {
  SUPPORTED_LANGUAGES,
  DEFAULT_LANGUAGE: 'en',
  normalizeLanguage,
  detectLanguage,
  normalizeSearchQuery,
  getBundle
};
