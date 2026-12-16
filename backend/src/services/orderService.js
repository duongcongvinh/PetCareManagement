const prisma = require('../config/prisma');

const VALID_ORDER_STATUSES = ['PENDING', 'CONFIRMED', 'PAID', 'SHIPPED', 'COMPLETED', 'CANCELLED'];

// Khóa idempotency trong bộ nhớ nhằm chống tạo trùng đơn hàng khi payOS SDK onSuccess và polling/returnUrl gọi đồng thời
const inflightPayosOrders = new Map();

const STATUS_ALIASES = {
  DELIVERED: 'COMPLETED',
  SHIPPING: 'SHIPPED',
};

const normalizePaymentMethod = (raw) => {
  const s = String(raw || '').trim().toUpperCase();
  if (
    s === 'PAYOS' ||
    s.includes('PAYOS') ||
    s.includes('ONLINE') ||
    s.includes('VIETQR') ||
    s.includes('CHUYỂN KHOẢN') ||
    s.includes('TRANSFER')
  ) {
    return 'PAYOS';
  }
  return 'COD';
};

const normalizeShippingMethod = (raw) => {
  const s = String(raw || '').trim().toUpperCase();
  if (s === 'EXPRESS' || s.includes('EXPRESS') || s.includes('HỎA TỐC') || s.includes('2H')) {
    return 'EXPRESS';
  }
  return 'STANDARD';
};

const normalizeOrderStatusInput = (raw) => {
  const upper = String(raw || '').trim().toUpperCase();
  return STATUS_ALIASES[upper] || upper;
};

/**
 * Xác định trạng thái đơn hàng & trạng thái thanh toán ban đầu theo hình thức thanh toán:
 *  - PAYOS (đã xác nhận thanh toán qua cổng payOS/VietQR): status = 'PAID', paymentStatus = 'PAID'
 *  - COD (thanh toán khi nhận hàng): status = 'PENDING', paymentStatus = 'UNPAID'
 */
const resolveInitialOrderState = ({ paymentMethod, paymentStatus, payosOrderCode } = {}) => {
  const method = normalizePaymentMethod(paymentMethod);
  if (method === 'PAYOS') {
    const isPaid =
      String(paymentStatus || '').trim().toUpperCase() === 'PAID' || Boolean(payosOrderCode);
    return {
      paymentMethod: 'PAYOS',
      status: isPaid ? 'PAID' : 'PENDING',
      paymentStatus: isPaid ? 'PAID' : 'UNPAID',
    };
  }
  return {
    paymentMethod: 'COD',
    status: 'PENDING',
    paymentStatus: 'UNPAID',
  };
};

const computeOrderTotal = ({ itemsSubtotal, shippingFee = 0, discountAmount = 0 }) => {
  const base = Math.max(0, Number(itemsSubtotal) || 0);
  const cleanShip = Math.max(0, Number(shippingFee) || 0);
  const cleanDiscount = Math.max(0, Math.min(base, Number(discountAmount) || 0));
  return Math.max(0, Math.round(base - cleanDiscount + cleanShip));
};

const createNewOrder = async (items, customerId, options = {}, db = prisma) => {
  if (!items || !items.length) {
    throw new Error('Đơn hàng phải chứa ít nhất 1 sản phẩm!');
  }

  const cleanPayosCode = options.payosOrderCode ? String(options.payosOrderCode).trim().slice(0, 60) : null;

  // Chống race condition: nếu cùng payosOrderCode đang được xử lý song song -> dùng chung kết quả, không tạo đơn 2 hay trừ kho 2 lần
  if (cleanPayosCode && inflightPayosOrders.has(cleanPayosCode)) {
    return await inflightPayosOrders.get(cleanPayosCode);
  }

  const executeCreate = async () => {
    // Kiểm tra idempotency trong DB theo payosOrderCode (tránh tạo lặp do callback + polling + F5/returnUrl)
    if (cleanPayosCode && typeof db.order?.findFirst === 'function') {
      const existingByPayos = await db.order.findFirst({
        where: { payosOrderCode: cleanPayosCode },
        include: {
          customer: { select: { fullName: true, phone: true, email: true, address: true } },
          items: { include: { product: true } },
        },
      });
      if (existingByPayos) {
        return existingByPayos;
      }
    }

    let itemsSubtotal = 0;
    const orderItemsData = [];

    // Kiểm tra tồn kho & tính tiền từng sản phẩm theo đơn giá gốc từ DB
    for (const item of items) {
      const qty = parseInt(item.quantity, 10);
      if (!qty || qty <= 0) {
        throw new Error('Số lượng sản phẩm đặt mua phải lớn hơn 0.');
      }
      const product = await db.product.findUnique({ where: { id: item.productId } });
      if (!product) {
        throw new Error(`Sản phẩm mã ID ${item.productId} không tồn tại.`);
      }
      if (product.currentStock < qty) {
        throw new Error(
          `Sản phẩm "${product.name}" chỉ còn ${product.currentStock} trong kho (bạn đặt ${qty}).`
        );
      }

      itemsSubtotal += product.unitPrice * qty;
      orderItemsData.push({
        productId: item.productId,
        quantity: qty,
        unitPrice: product.unitPrice,
      });
    }

    const shippingMethod = normalizeShippingMethod(options.shippingMethod);
    const shippingFee = Math.max(0, Number(options.shippingFee) || 0);
    const discountAmount = Math.max(0, Math.min(itemsSubtotal, Number(options.discountAmount) || 0));
    const totalAmount = computeOrderTotal({ itemsSubtotal, shippingFee, discountAmount });

    const { paymentMethod, status, paymentStatus } = resolveInitialOrderState({
      paymentMethod: options.paymentMethod,
      paymentStatus: options.paymentStatus,
      payosOrderCode: cleanPayosCode,
    });

    // Đảm bảo tính toàn vẹn giao dịch (Transaction)
    const result = await db.$transaction(async (tx) => {
      const order = await tx.order.create({
        data: {
          customerId,
          totalAmount,
          status,
          paymentMethod,
          paymentStatus,
          shippingMethod,
          shippingFee,
          discountAmount,
          recipientName: options.recipientName ? String(options.recipientName).trim().slice(0, 120) : null,
          recipientPhone: options.recipientPhone ? String(options.recipientPhone).trim().slice(0, 30) : null,
          deliveryAddress: options.deliveryAddress ? String(options.deliveryAddress).trim().slice(0, 300) : null,
          deliveryNotes: options.deliveryNotes ? String(options.deliveryNotes).trim().slice(0, 300) : null,
          payosOrderCode: cleanPayosCode,
          items: {
            create: orderItemsData,
          },
        },
        include: {
          customer: { select: { fullName: true, phone: true, email: true, address: true } },
          items: { include: { product: true } },
        },
      });

      // Trừ số lượng kho & tạo nhật ký xuất kho
      for (const item of orderItemsData) {
        await tx.product.update({
          where: { id: item.productId },
          data: { currentStock: { decrement: item.quantity } },
        });

        await tx.stockTransaction.create({
          data: {
            productId: item.productId,
            type: 'OUT',
            quantity: item.quantity,
            note: `Xuất kho tự động cho Đơn hàng #${order.id.slice(-6)}`,
          },
        });
      }

      return order;
    });

    return result;
  };

  if (!cleanPayosCode) {
    return await executeCreate();
  }

  const inflightPromise = executeCreate().finally(() => {
    inflightPayosOrders.delete(cleanPayosCode);
  });
  inflightPayosOrders.set(cleanPayosCode, inflightPromise);
  return await inflightPromise;
};

const getOrdersByUser = async (user, db = prisma) => {
  const where = user.role === 'CUSTOMER' ? { customerId: user.id } : {};
  return await db.order.findMany({
    where,
    include: {
      customer: { select: { fullName: true, phone: true, email: true, address: true } },
      items: { include: { product: true } },
    },
    orderBy: { createdAt: 'desc' },
  });
};

const resolveNextPaymentStatus = (existingOrder, nextStatus) => {
  if (nextStatus === 'PAID' || nextStatus === 'COMPLETED') {
    return 'PAID';
  }
  if (existingOrder?.paymentStatus) {
    return existingOrder.paymentStatus;
  }
  if (normalizePaymentMethod(existingOrder?.paymentMethod) === 'PAYOS' || existingOrder?.status === 'PAID') {
    return 'PAID';
  }
  return 'UNPAID';
};

const updateOrderStatus = async (id, status, db = prisma) => {
  if (!/^[0-9a-fA-F]{24}$/.test(String(id || ''))) {
    throw new Error('Mã đơn hàng không hợp lệ.');
  }

  const normalizedStatus = normalizeOrderStatusInput(status);
  if (!VALID_ORDER_STATUSES.includes(normalizedStatus)) {
    throw new Error(`Trạng thái đơn hàng "${status}" không hợp lệ.`);
  }

  const existing = await db.order.findUnique({
    where: { id },
    include: { items: true },
  });
  if (!existing) {
    throw new Error('Đơn hàng không tồn tại.');
  }

  const nextPaymentStatus = resolveNextPaymentStatus(existing, normalizedStatus);
  const shouldRestoreStock = existing.status !== 'CANCELLED' && normalizedStatus === 'CANCELLED';

  if (shouldRestoreStock && Array.isArray(existing.items) && existing.items.length > 0) {
    return await db.$transaction(async (tx) => {
      for (const item of existing.items) {
        await tx.product.update({
          where: { id: item.productId },
          data: { currentStock: { increment: item.quantity } },
        });
        await tx.stockTransaction.create({
          data: {
            productId: item.productId,
            type: 'IN',
            quantity: item.quantity,
            note: `Hoàn kho tự động do hủy Đơn hàng #${id.slice(-6)}`,
          },
        });
      }

      return await tx.order.update({
        where: { id },
        data: { status: normalizedStatus, paymentStatus: nextPaymentStatus },
        include: {
          customer: { select: { fullName: true, phone: true, email: true, address: true } },
          items: { include: { product: true } },
        },
      });
    });
  }

  return await db.order.update({
    where: { id },
    data: { status: normalizedStatus, paymentStatus: nextPaymentStatus },
    include: {
      customer: { select: { fullName: true, phone: true, email: true, address: true } },
      items: { include: { product: true } },
    },
  });
};

const formatOrderCancellationNote = ({ role, fullName, reason }) => {
  const cleanReason = String(reason || '').trim();
  if (cleanReason.length < 3) {
    throw new Error('Vui lòng nhập lý do hủy đơn hàng (tối thiểu 3 ký tự).');
  }
  if (cleanReason.length > 500) {
    throw new Error('Lý do hủy đơn hàng tối đa 500 ký tự.');
  }
  const cleanName = String(fullName || '').trim();
  const actorLabel =
    role === 'CUSTOMER'
      ? 'Khách hàng hủy'
      : role === 'ADMIN'
        ? 'Admin hủy'
        : 'Nhân viên hủy';
  return `[${actorLabel}${cleanName ? ` - ${cleanName}` : ''}] Lý do: ${cleanReason}`;
};

const cancelOrder = async (id, user, reason, db = prisma) => {
  if (!/^[0-9a-fA-F]{24}$/.test(String(id || ''))) {
    throw new Error('Mã đơn hàng không hợp lệ.');
  }

  const existing = await db.order.findUnique({
    where: { id },
    include: { items: true },
  });
  if (!existing) {
    throw new Error('Đơn hàng không tồn tại.');
  }

  if (user.role === 'CUSTOMER' && existing.customerId !== user.id) {
    throw new Error('Bạn không có quyền hủy đơn hàng này.');
  }

  if (existing.status === 'CANCELLED') {
    throw new Error('Đơn hàng này đã được hủy trước đó.');
  }

  if (['SHIPPED', 'COMPLETED'].includes(existing.status)) {
    throw new Error('Không thể hủy đơn hàng đang vận chuyển hoặc đã giao hoàn tất.');
  }

  if (user.role === 'CUSTOMER') {
    const isPaidOnline =
      existing.status === 'PAID' ||
      existing.paymentStatus === 'PAID' ||
      normalizePaymentMethod(existing.paymentMethod) === 'PAYOS';
    if (isPaidOnline) {
      throw new Error(
        'Đơn hàng đã thanh toán Online không thể tự hủy trực tiếp. Vui lòng liên hệ Hotline/Zalo Petzera để được đối soát và hỗ trợ hoàn tiền!'
      );
    }
    if (existing.status !== 'PENDING') {
      throw new Error(
        'Đơn hàng đã được cửa hàng xác nhận xử lý. Vui lòng liên hệ Hotline/Zalo nếu bạn cần hỗ trợ hủy đơn!'
      );
    }
  } else if (!['PENDING', 'CONFIRMED', 'PAID'].includes(existing.status)) {
    throw new Error('Chỉ có thể hủy đơn hàng khi chưa bàn giao vận chuyển.');
  }

  let actorName = user.fullName || '';
  if (!actorName && user.id && typeof db.user?.findUnique === 'function') {
    const actor = await db.user.findUnique({
      where: { id: user.id },
      select: { fullName: true },
    });
    actorName = actor?.fullName || '';
  }

  const cancelReason = formatOrderCancellationNote({
    role: user.role,
    fullName: actorName,
    reason,
  });

  const nextPaymentStatus = resolveNextPaymentStatus(existing, 'CANCELLED');

  return await db.$transaction(async (tx) => {
    if (Array.isArray(existing.items) && existing.items.length > 0) {
      for (const item of existing.items) {
        await tx.product.update({
          where: { id: item.productId },
          data: { currentStock: { increment: item.quantity } },
        });
        await tx.stockTransaction.create({
          data: {
            productId: item.productId,
            type: 'IN',
            quantity: item.quantity,
            note: `Hoàn kho tự động do hủy Đơn hàng #${id.slice(-6)}`,
          },
        });
      }
    }

    return await tx.order.update({
      where: { id },
      data: {
        status: 'CANCELLED',
        paymentStatus: nextPaymentStatus,
        cancelReason,
      },
      include: {
        customer: { select: { fullName: true, phone: true, email: true, address: true } },
        items: { include: { product: true } },
      },
    });
  });
};

module.exports = {
  VALID_ORDER_STATUSES,
  normalizePaymentMethod,
  normalizeShippingMethod,
  normalizeOrderStatusInput,
  resolveInitialOrderState,
  resolveNextPaymentStatus,
  formatOrderCancellationNote,
  computeOrderTotal,
  createNewOrder,
  getOrdersByUser,
  updateOrderStatus,
  cancelOrder,
};
