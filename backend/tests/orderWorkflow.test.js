const test = require('node:test');
const assert = require('node:assert/strict');
const {
  normalizePaymentMethod,
  normalizeShippingMethod,
  resolveInitialOrderState,
  computeOrderTotal,
  createNewOrder,
  updateOrderStatus,
  cancelOrder,
} = require('../src/services/orderService');

test('normalizePaymentMethod & normalizeShippingMethod chuẩn hóa đúng COD/PAYOS và STANDARD/EXPRESS', () => {
  assert.equal(normalizePaymentMethod('PAYOS'), 'PAYOS');
  assert.equal(normalizePaymentMethod('Thanh Toán Online (payOS)'), 'PAYOS');
  assert.equal(normalizePaymentMethod('Chuyển khoản VietQR'), 'PAYOS');
  assert.equal(normalizePaymentMethod('COD'), 'COD');
  assert.equal(normalizePaymentMethod('Tiền Mặt COD'), 'COD');
  assert.equal(normalizePaymentMethod(''), 'COD');

  assert.equal(normalizeShippingMethod('EXPRESS'), 'EXPRESS');
  assert.equal(normalizeShippingMethod('Giao Hỏa Tốc 2H'), 'EXPRESS');
  assert.equal(normalizeShippingMethod('STANDARD'), 'STANDARD');
  assert.equal(normalizeShippingMethod(''), 'STANDARD');
});

test('resolveInitialOrderState: COD bắt đầu ở PENDING/UNPAID, còn PAYOS đã xác nhận ở PAID/PAID', () => {
  assert.deepEqual(resolveInitialOrderState({ paymentMethod: 'COD' }), {
    paymentMethod: 'COD',
    status: 'PENDING',
    paymentStatus: 'UNPAID',
  });

  assert.deepEqual(
    resolveInitialOrderState({ paymentMethod: 'PAYOS', paymentStatus: 'PAID', payosOrderCode: '123456' }),
    {
      paymentMethod: 'PAYOS',
      status: 'PAID',
      paymentStatus: 'PAID',
    }
  );

  assert.deepEqual(resolveInitialOrderState({ paymentMethod: 'PAYOS', paymentStatus: 'UNPAID' }), {
    paymentMethod: 'PAYOS',
    status: 'PENDING',
    paymentStatus: 'UNPAID',
  });
});

test('computeOrderTotal cộng đúng phí giao hàng và trừ giảm giá không âm', () => {
  assert.equal(computeOrderTotal({ itemsSubtotal: 100000, shippingFee: 35000, discountAmount: 10000 }), 125000);
  assert.equal(computeOrderTotal({ itemsSubtotal: 50000, shippingFee: 0, discountAmount: 999999 }), 0);
});

test('createNewOrder lưu đầy đủ paymentMethod, paymentStatus, shippingMethod và trừ tồn kho chuẩn', async () => {
  const products = new Map([
    ['prod-1', { id: 'prod-1', name: 'Bánh Quy Cá Ngừ', unitPrice: 54000, currentStock: 10 }],
  ]);
  const createdOrders = [];
  const stockTxs = [];

  const mockDb = {
    product: {
      findUnique: async ({ where }) => products.get(where.id) || null,
      update: async ({ where, data }) => {
        const p = products.get(where.id);
        if (data.currentStock?.decrement) p.currentStock -= data.currentStock.decrement;
        if (data.currentStock?.increment) p.currentStock += data.currentStock.increment;
        return p;
      },
    },
    order: {
      create: async ({ data }) => {
        const ord = { id: '6b228cd7e949405910abfb01', ...data };
        createdOrders.push(ord);
        return ord;
      },
    },
    stockTransaction: {
      create: async ({ data }) => {
        stockTxs.push(data);
        return data;
      },
    },
    $transaction: async (fn) => fn(mockDb),
  };

  // 1) Đơn COD -> PENDING + UNPAID + EXPRESS
  const codOrder = await createNewOrder([{ productId: 'prod-1', quantity: 1 }], 'cust-1', {
    paymentMethod: 'COD',
    shippingMethod: 'EXPRESS',
    shippingFee: 35000,
    recipientName: 'Dương Công Vĩnh',
    recipientPhone: '0707110206',
    deliveryAddress: 'Quận 1, TP.HCM',
  }, mockDb);

  assert.equal(codOrder.paymentMethod, 'COD');
  assert.equal(codOrder.paymentStatus, 'UNPAID');
  assert.equal(codOrder.status, 'PENDING');
  assert.equal(codOrder.shippingMethod, 'EXPRESS');
  assert.equal(codOrder.totalAmount, 89000);
  assert.equal(products.get('prod-1').currentStock, 9);

  // 2) Đơn PAYOS -> PAID + PAID + STANDARD
  const payosOrder = await createNewOrder([{ productId: 'prod-1', quantity: 2 }], 'cust-1', {
    paymentMethod: 'PAYOS',
    paymentStatus: 'PAID',
    payosOrderCode: '99887766',
    shippingMethod: 'STANDARD',
    shippingFee: 0,
    discountAmount: 8000,
  }, mockDb);

  assert.equal(payosOrder.paymentMethod, 'PAYOS');
  assert.equal(payosOrder.paymentStatus, 'PAID');
  assert.equal(payosOrder.status, 'PAID');
  assert.equal(payosOrder.payosOrderCode, '99887766');
  assert.equal(payosOrder.totalAmount, 100000);
  assert.equal(products.get('prod-1').currentStock, 7);
  assert.equal(stockTxs.length, 2);
});

test('updateOrderStatus giữ UNPAID khi xác nhận/đang giao COD, chuyển PAID khi hoàn tất, và hoàn kho khi hủy', async () => {
  const orderId = '6b228cd7e949405910abfb99';
  const state = {
    order: {
      id: orderId,
      status: 'PENDING',
      paymentMethod: 'COD',
      paymentStatus: 'UNPAID',
      items: [{ productId: 'prod-1', quantity: 2 }],
    },
    stock: 8,
    txs: [],
  };

  const mockDb = {
    order: {
      findUnique: async ({ where }) => (where.id === orderId ? { ...state.order } : null),
      update: async ({ data }) => {
        state.order = { ...state.order, ...data };
        return { ...state.order };
      },
    },
    product: {
      update: async ({ data }) => {
        if (data.currentStock?.increment) state.stock += data.currentStock.increment;
        return { id: 'prod-1', currentStock: state.stock };
      },
    },
    stockTransaction: {
      create: async ({ data }) => {
        state.txs.push(data);
        return data;
      },
    },
    $transaction: async (fn) => fn(mockDb),
  };

  // PENDING -> CONFIRMED (COD vẫn UNPAID!)
  const confirmed = await updateOrderStatus(orderId, 'CONFIRMED', mockDb);
  assert.equal(confirmed.status, 'CONFIRMED');
  assert.equal(confirmed.paymentStatus, 'UNPAID');

  // CONFIRMED -> SHIPPED (COD vẫn UNPAID!)
  const shipped = await updateOrderStatus(orderId, 'SHIPPED', mockDb);
  assert.equal(shipped.status, 'SHIPPED');
  assert.equal(shipped.paymentStatus, 'UNPAID');

  // SHIPPED -> DELIVERED (alias -> COMPLETED, thu tiền xong -> PAID!)
  const completed = await updateOrderStatus(orderId, 'DELIVERED', mockDb);
  assert.equal(completed.status, 'COMPLETED');
  assert.equal(completed.paymentStatus, 'PAID');

  // Reset về PENDING và test hủy đơn -> hoàn kho 2 sản phẩm
  state.order.status = 'PENDING';
  state.order.paymentStatus = 'UNPAID';
  const cancelled = await updateOrderStatus(orderId, 'CANCELLED', mockDb);
  assert.equal(cancelled.status, 'CANCELLED');
  assert.equal(state.stock, 10);
  assert.equal(state.txs.length, 1);
  assert.equal(state.txs[0].type, 'IN');
  assert.equal(state.txs[0].quantity, 2);

  // Hủy lặp lại không cộng kho 2 lần
  await updateOrderStatus(orderId, 'CANCELLED', mockDb);
  assert.equal(state.stock, 10);
});

test('createNewOrder chống tạo trùng đơn hàng payOS khi nhận 2 request đồng thời hoặc lặp lại cùng payosOrderCode', async () => {
  const products = new Map([
    ['prod-1', { id: 'prod-1', name: 'Bánh Quy Cá Ngừ', unitPrice: 54000, currentStock: 10 }],
  ]);
  const createdOrders = [];

  const mockDb = {
    product: {
      findUnique: async ({ where }) => products.get(where.id) || null,
      update: async ({ where, data }) => {
        const p = products.get(where.id);
        if (data.currentStock?.decrement) p.currentStock -= data.currentStock.decrement;
        return p;
      },
    },
    order: {
      findFirst: async ({ where }) =>
        createdOrders.find((o) => o.payosOrderCode === where.payosOrderCode) || null,
      create: async ({ data }) => {
        // Giả lập độ trễ DB để kiểm chứng 2 request gọi song song cùng millisecond
        await new Promise((r) => setTimeout(r, 25));
        const ord = { id: `6b22907afde62407ec06f70${createdOrders.length + 1}`, ...data };
        createdOrders.push(ord);
        return ord;
      },
    },
    stockTransaction: {
      create: async ({ data }) => data,
    },
    $transaction: async (fn) => fn(mockDb),
  };

  const opts = {
    paymentMethod: 'PAYOS',
    paymentStatus: 'PAID',
    payosOrderCode: '729489116',
    shippingMethod: 'STANDARD',
    discountAmount: 10800,
  };

  // Gọi đồng thời 2 request (giả lập onSuccess + polling 3s)
  const [ord1, ord2] = await Promise.all([
    createNewOrder([{ productId: 'prod-1', quantity: 1 }], 'cust-1', opts, mockDb),
    createNewOrder([{ productId: 'prod-1', quantity: 1 }], 'cust-1', opts, mockDb),
  ]);

  // Gọi thêm lần 3 sau khi đã lưu DB (giả lập returnUrl / F5)
  const ord3 = await createNewOrder([{ productId: 'prod-1', quantity: 1 }], 'cust-1', opts, mockDb);

  assert.equal(createdOrders.length, 1);
  assert.equal(ord1.id, ord2.id);
  assert.equal(ord1.id, ord3.id);
  assert.equal(products.get('prod-1').currentStock, 9); // Chỉ trừ kho đúng 1 lần!
});

test('cancelOrder: Khách hàng hủy được đơn COD PENDING của mình, hoàn tồn kho & lưu đúng tag lý do', async () => {
  const orderId = '6b22927ee7d6b068df07f9e5';
  const state = {
    order: {
      id: orderId,
      customerId: 'cust-1',
      status: 'PENDING',
      paymentMethod: 'COD',
      paymentStatus: 'UNPAID',
      items: [{ productId: 'prod-1', quantity: 2 }],
    },
    stock: 10,
    txs: [],
  };

  const mockDb = {
    order: {
      findUnique: async () => ({ ...state.order }),
      update: async ({ data }) => {
        state.order = { ...state.order, ...data };
        return { ...state.order };
      },
    },
    product: {
      update: async ({ data }) => {
        if (data.currentStock?.increment) state.stock += data.currentStock.increment;
        return { id: 'prod-1', currentStock: state.stock };
      },
    },
    stockTransaction: {
      create: async ({ data }) => {
        state.txs.push(data);
        return data;
      },
    },
    $transaction: async (fn) => fn(mockDb),
  };

  // Khách khác không thể hủy đơn không thuộc về mình
  await assert.rejects(
    () => cancelOrder(orderId, { id: 'cust-other', role: 'CUSTOMER', fullName: 'Khách Khác' }, 'Đổi ý', mockDb),
    /không có quyền hủy/
  );

  // Lý do quá ngắn bị chặn
  await assert.rejects(
    () => cancelOrder(orderId, { id: 'cust-1', role: 'CUSTOMER', fullName: 'Dương Công Vĩnh' }, 'ok', mockDb),
    /tối thiểu 3 ký tự/
  );

  // Chính chủ hủy đơn COD PENDING thành công + hoàn 2 tồn kho
  const res = await cancelOrder(
    orderId,
    { id: 'cust-1', role: 'CUSTOMER', fullName: 'Dương Công Vĩnh' },
    'Nhập nhầm địa chỉ nhận hàng',
    mockDb
  );
  assert.equal(res.status, 'CANCELLED');
  assert.equal(res.cancelReason, '[Khách hàng hủy - Dương Công Vĩnh] Lý do: Nhập nhầm địa chỉ nhận hàng');
  assert.equal(state.stock, 12);
  assert.equal(state.txs.length, 1);
  assert.equal(state.txs[0].type, 'IN');
});

test('cancelOrder: Chặn khách hàng tự hủy đơn payOS PAID, CONFIRMED, SHIPPED; cho phép Nhân viên hủy PAID/CONFIRMED', async () => {
  const orderId = '6b2291cfe7d6b068df07f9e2';
  let currentOrder = {
    id: orderId,
    customerId: 'cust-1',
    status: 'PAID',
    paymentMethod: 'PAYOS',
    paymentStatus: 'PAID',
    items: [{ productId: 'prod-1', quantity: 1 }],
  };
  let stock = 5;

  const mockDb = {
    order: {
      findUnique: async () => ({ ...currentOrder }),
      update: async ({ data }) => {
        currentOrder = { ...currentOrder, ...data };
        return { ...currentOrder };
      },
    },
    product: {
      update: async ({ data }) => {
        if (data.currentStock?.increment) stock += data.currentStock.increment;
        return { id: 'prod-1', currentStock: stock };
      },
    },
    stockTransaction: { create: async ({ data }) => data },
    $transaction: async (fn) => fn(mockDb),
  };

  // Khách hàng bị chặn hủy đơn payOS đã thanh toán
  await assert.rejects(
    () => cancelOrder(orderId, { id: 'cust-1', role: 'CUSTOMER', fullName: 'Dương Công Vĩnh' }, 'Đổi ý', mockDb),
    /đã thanh toán Online/
  );

  // Khách hàng bị chặn hủy đơn COD đã xác nhận (CONFIRMED)
  currentOrder = { ...currentOrder, status: 'CONFIRMED', paymentMethod: 'COD', paymentStatus: 'UNPAID' };
  await assert.rejects(
    () => cancelOrder(orderId, { id: 'cust-1', role: 'CUSTOMER', fullName: 'Dương Công Vĩnh' }, 'Đổi ý', mockDb),
    /đã được cửa hàng xác nhận/
  );

  // Khách & Nhân viên đều bị chặn khi đơn đang giao (SHIPPED)
  currentOrder = { ...currentOrder, status: 'SHIPPED' };
  await assert.rejects(
    () => cancelOrder(orderId, { id: 'staff-1', role: 'CARE_STAFF', fullName: 'Nhân Viên A' }, 'Hủy đơn', mockDb),
    /đang vận chuyển/
  );

  // Nhân viên hủy đơn payOS PAID sau khi đối soát hoàn tiền -> thành công & hoàn kho
  currentOrder = { ...currentOrder, status: 'PAID', paymentMethod: 'PAYOS', paymentStatus: 'PAID' };
  const staffRes = await cancelOrder(
    orderId,
    { id: 'staff-1', role: 'CARE_STAFF', fullName: 'Trần Thị Chăm Sóc' },
    'Đã đối soát hoàn tiền cho khách',
    mockDb
  );
  assert.equal(staffRes.status, 'CANCELLED');
  assert.equal(staffRes.cancelReason, '[Nhân viên hủy - Trần Thị Chăm Sóc] Lý do: Đã đối soát hoàn tiền cho khách');
  assert.equal(stock, 6);
});
