const mongoose = require('mongoose');

const { Schema } = mongoose;

/**
 * Support Ticket Message Sub-Schema
 */
const ticketMessageSchema = new Schema(
  {
    sender: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'Message sender is required']
    },
    senderRole: {
      type: String,
      enum: {
        values: ['customer', 'seller', 'admin', 'support', 'system'],
        message: '{VALUE} is not a valid sender role'
      },
      required: true
    },
    message: {
      type: String,
      required: [true, 'Message content is required'],
      trim: true,
      maxlength: [5000, 'Message cannot exceed 5000 characters']
    },
    attachments: [
      {
        publicId: { type: String, required: true },
        secureUrl: { type: String, required: true },
        fileName: { type: String, default: '' },
        fileType: { type: String, default: '' }
      }
    ],
    timestamp: {
      type: Date,
      default: Date.now
    }
  },
  { _id: true }
);

/**
 * Support Ticket Schema definition
 * Manages customer and seller support requests with threaded messaging and assignment tracking.
 */
const supportTicketSchema = new Schema(
  {
    ticketId: {
      type: String,
      unique: true
    },
    user: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      default: null,
      index: true
    },
    seller: {
      type: Schema.Types.ObjectId,
      ref: 'Seller',
      default: null,
      index: true
    },
    subject: {
      type: String,
      required: [true, 'Ticket subject is required'],
      trim: true,
      maxlength: [300, 'Subject cannot exceed 300 characters']
    },
    description: {
      type: String,
      required: [true, 'Ticket description is required'],
      trim: true,
      maxlength: [5000, 'Description cannot exceed 5000 characters']
    },
    category: {
      type: String,
      enum: {
        values: [
          'order_issue',
          'payment_issue',
          'product_issue',
          'account_issue',
          'subscription_issue',
          'technical_issue',
          'return_refund',
          'shipping',
          'general',
          'other'
        ],
        message: '{VALUE} is not a valid ticket category'
      },
      default: 'general',
      required: [true, 'Ticket category is required'],
      index: true
    },
    priority: {
      type: String,
      enum: {
        values: ['low', 'medium', 'high', 'urgent'],
        message: '{VALUE} is not a valid priority'
      },
      default: 'medium',
      index: true
    },
    status: {
      type: String,
      enum: {
        values: ['open', 'in_progress', 'resolved', 'closed'],
        message: '{VALUE} is not a valid ticket status'
      },
      default: 'open',
      index: true
    },
    messages: [ticketMessageSchema],
    assignedTo: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      default: null,
      index: true
    },
    relatedOrder: {
      type: Schema.Types.ObjectId,
      ref: 'Order',
      default: null
    },
    relatedProduct: {
      type: Schema.Types.ObjectId,
      ref: 'Product',
      default: null
    },
    resolvedAt: {
      type: Date,
      default: null
    },
    closedAt: {
      type: Date,
      default: null
    }
  },
  {
    timestamps: true,
    toJSON: { virtuals: true },
    toObject: { virtuals: true }
  }
);

// Indexes
supportTicketSchema.index({ user: 1, createdAt: -1 });
supportTicketSchema.index({ seller: 1, createdAt: -1 });
supportTicketSchema.index({ status: 1, priority: -1 });
supportTicketSchema.index({ assignedTo: 1, status: 1 });
supportTicketSchema.index({ category: 1, status: 1 });
supportTicketSchema.index({ createdAt: -1 });

/**
 * Pre-validate hook: generate ticketId if not present
 */
supportTicketSchema.pre('validate', function (next) {
  if (!this.ticketId) {
    const today = new Date();
    const yyyy = today.getUTCFullYear();
    const mm = String(today.getUTCMonth() + 1).padStart(2, '0');
    const dd = String(today.getUTCDate()).padStart(2, '0');
    const randomHex = Math.random().toString(36).substring(2, 7).toUpperCase();
    this.ticketId = `TKT-${yyyy}${mm}${dd}-${randomHex}`;
  }
  next();
});

/**
 * Add a message to the ticket thread
 * @param {mongoose.Types.ObjectId} sender
 * @param {string} senderRole
 * @param {string} message
 * @param {Array} attachments
 * @returns {Promise<SupportTicket>}
 */
supportTicketSchema.methods.addMessage = function (sender, senderRole, message, attachments) {
  this.messages.push({
    sender,
    senderRole,
    message,
    attachments: attachments || [],
    timestamp: new Date()
  });

  if (this.status === 'open') {
    this.status = 'in_progress';
  }

  return this.save();
};

/**
 * Resolve the ticket
 * @returns {Promise<SupportTicket>}
 */
supportTicketSchema.methods.resolve = function () {
  this.status = 'resolved';
  this.resolvedAt = new Date();
  return this.save();
};

/**
 * Close the ticket
 * @returns {Promise<SupportTicket>}
 */
supportTicketSchema.methods.close = function () {
  this.status = 'closed';
  this.closedAt = new Date();
  return this.save();
};

const SupportTicket = mongoose.model('SupportTicket', supportTicketSchema);

module.exports = SupportTicket;
