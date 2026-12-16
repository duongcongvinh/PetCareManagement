// Shared Order payment, shipping & status helpers (single source of truth across all portals)

export const ORDER_STATUS_META = {
  PENDING: { label: 'Chờ xác nhận', badge: 'badge-pending' },
  CONFIRMED: { label: 'Đã xác nhận', badge: 'badge-info' },
  PAID: { label: 'Đã thanh toán', badge: 'badge-paid' },
  SHIPPED: { label: 'Đang giao hàng', badge: 'badge-coral' },
  COMPLETED: { label: 'Đã giao hàng', badge: 'badge-success' },
  DELIVERED: { label: 'Đã giao hàng', badge: 'badge-success' },
  CANCELLED: { label: 'Đã hủy', badge: 'badge-danger' },
};

export const getOrderStatusMeta = (status) => {
  const key = String(status || 'PENDING').toUpperCase();
  return ORDER_STATUS_META[key] || { label: status || 'Chờ xác nhận', badge: 'badge-info' };
};

export const isCompletedOrderStatus = (status) =>
  status === 'COMPLETED' || status === 'DELIVERED';

export const isOnlinePayment = (raw) => {
  const s = String(raw || '').trim().toLowerCase();
  return (
    s === 'payos' ||
    s.includes('payos') ||
    s.includes('online') ||
    s.includes('vietqr') ||
    s.includes('chuyển khoản') ||
    s.includes('transfer')
  );
};

export const getPaymentMethodCode = (raw) => (isOnlinePayment(raw) ? 'PAYOS' : 'COD');

export const formatPaymentMethodLabel = (raw) =>
  isOnlinePayment(raw) ? 'Chuyển khoản Online (payOS)' : 'Tiền Mặt COD';

export const getShippingMethodCode = (raw) => {
  const s = String(raw || '').trim().toLowerCase();
  return s === 'express' || s.includes('express') || s.includes('hỏa tốc') || s.includes('2h')
    ? 'EXPRESS'
    : 'STANDARD';
};

export const formatShippingMethodLabel = (raw) =>
  getShippingMethodCode(raw) === 'EXPRESS' ? 'Giao Hỏa Tốc 2H' : 'Giao Tiêu Chuẩn';

export const resolvePaymentStatus = (order) => {
  if (!order) return 'UNPAID';
  const explicit = String(order.paymentStatus || '').trim().toUpperCase();
  if (explicit === 'PAID' || explicit === 'UNPAID') {
    return explicit;
  }
  if (
    order.status === 'PAID' ||
    order.status === 'COMPLETED' ||
    order.status === 'DELIVERED'
  ) {
    return 'PAID';
  }
  if (isOnlinePayment(order.paymentMethod) && order.status !== 'CANCELLED') {
    return 'PAID';
  }
  return 'UNPAID';
};

export const getPaymentStatusBadge = (order) => {
  const paid = resolvePaymentStatus(order) === 'PAID';
  if (order?.status === 'CANCELLED') {
    return paid
      ? { label: 'Đã TT (đã hủy)', color: '#64748b', bg: '#f1f5f9' }
      : { label: 'Chưa thanh toán', color: '#64748b', bg: '#f1f5f9' };
  }
  if (paid) {
    return { label: 'Đã thanh toán', color: '#059669', bg: '#ecfdf5' };
  }
  return {
    label: isOnlinePayment(order?.paymentMethod) ? 'Chờ thanh toán' : 'Thu khi nhận hàng',
    color: '#b45309',
    bg: '#fffbeb',
  };
};

export const getOrderSortTimestamp = (order) => {
  if (order?.createdAt) {
    const t = new Date(order.createdAt).getTime();
    if (!Number.isNaN(t)) return t;
  }
  return 0;
};
