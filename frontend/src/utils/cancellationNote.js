// Chuẩn hóa & phân tích ghi chú hủy lịch hẹn (phân biệt rõ Khách hàng hủy vs Nhân viên / Admin hủy)

export const CUSTOMER_CANCEL_REASONS = [
  'Bận việc đột xuất, không đưa bé đến kịp',
  'Muốn đổi sang ngày / khung giờ khác',
  'Bé chưa khỏe để di chuyển',
  'Đặt nhầm dịch vụ cần chọn lại',
];

export const STAFF_CANCEL_REASONS = [
  'Khách gọi điện / nhắn tin yêu cầu hủy lịch',
  'Khách không đến quá thời gian hẹn',
  'Bác sĩ / Groomer bận ca cấp cứu đột xuất',
  'Thú cưng chưa đủ điều kiện sức khỏe để thực hiện',
];

export const CUSTOMER_ORDER_CANCEL_REASONS = [
  'Đổi ý không muốn mua sản phẩm này nữa',
  'Muốn thay đổi sản phẩm hoặc số lượng đặt mua',
  'Nhập nhầm địa chỉ hoặc số điện thoại nhận hàng',
  'Muốn đổi sang phương thức thanh toán khác',
];

export const STAFF_ORDER_CANCEL_REASONS = [
  'Khách hàng gọi điện / nhắn tin yêu cầu hủy đơn',
  'Không liên hệ được với khách hàng để xác nhận đơn',
  'Sản phẩm tạm hết hàng hoặc lỗi đóng gói tại kho',
  'Đã đối soát hoàn tiền theo yêu cầu khách hàng',
];

export function formatLocalCancellationNote({ role, fullName, reason }) {
  const cleanReason = String(reason || '').trim();
  const cleanName = String(fullName || '').trim();
  const actorLabel =
    role === 'CUSTOMER'
      ? 'Khách hàng hủy'
      : role === 'ADMIN'
        ? 'Admin hủy'
        : 'Nhân viên hủy';
  return `[${actorLabel}${cleanName ? ` - ${cleanName}` : ''}] Lý do: ${cleanReason}`;
}

export function parseCancellationNote(app) {
  const rawSummary = String(app?.cancelReason || app?.careSummary || '').trim();
  const rawNotes = String(app?.notes || '').trim();

  // Định dạng chuẩn: "[Khách hàng hủy - Tên] Lý do: ..." hoặc "[Nhân viên hủy - Tên] Lý do: ..."
  const match = rawSummary.match(/^\[(Khách hàng hủy|Nhân viên hủy|Admin hủy)(?:\s*-\s*([^\]]+))?\]\s*(?:Lý do:\s*)?(.*)$/i);
  if (match) {
    const label = match[1].toLowerCase();
    const actorName = (match[2] || '').trim() || null;
    const reason = (match[3] || '').trim() || null;

    if (label.includes('khách hàng')) {
      return {
        actorType: 'CUSTOMER',
        actorBadge: 'Khách hàng hủy',
        actorName: actorName || app?.customerName || null,
        reason,
        hasReason: Boolean(reason),
      };
    }
    if (label.includes('admin')) {
      return {
        actorType: 'ADMIN',
        actorBadge: 'Admin hủy',
        actorName: actorName || app?.staffName || null,
        reason,
        hasReason: Boolean(reason),
      };
    }
    return {
      actorType: 'STAFF',
      actorBadge: 'Nhân viên hủy',
      actorName: actorName || app?.staffName || null,
      reason,
      hasReason: Boolean(reason),
    };
  }

  // Tương thích dữ liệu đã hủy cũ trước khi có định dạng chuẩn
  const fallbackReason = rawSummary || rawNotes || null;
  return {
    actorType: 'UNKNOWN',
    actorBadge: 'Đã hủy',
    actorName: app?.staffName || null,
    reason: fallbackReason,
    hasReason: Boolean(fallbackReason),
  };
}
