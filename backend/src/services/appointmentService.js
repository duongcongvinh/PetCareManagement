const prisma = require('../config/prisma');

const ACTIVE_SLOT_STATUSES = ['PENDING', 'CONFIRMED', 'IN_PROGRESS'];

const getDayRange = (dateInput) => {
  const targetDate = dateInput instanceof Date ? new Date(dateInput.getTime()) : new Date(dateInput);
  const startOfDay = new Date(targetDate);
  startOfDay.setHours(0, 0, 0, 0);
  const endOfDay = new Date(targetDate);
  endOfDay.setHours(23, 59, 59, 999);
  return { targetDate, startOfDay, endOfDay };
};

/**
 * Kiểm tra xung đột khung giờ theo Hướng 1:
 *  1) Khóa theo từng dịch vụ: (serviceId + ngày + khung giờ)
 *  2) Chặn trùng cùng thú cưng: (petId + ngày + khung giờ)
 */
const checkSlotConflict = async (
  { appointmentDate, timeSlot, serviceId, petId, excludeId },
  db = prisma
) => {
  const { targetDate, startOfDay, endOfDay } = getDayRange(appointmentDate);
  const orConditions = [];
  if (serviceId) orConditions.push({ serviceId });
  if (petId) orConditions.push({ petId });
  if (orConditions.length === 0) return null;

  const conflicts = await db.appointment.findMany({
    where: {
      ...(excludeId ? { id: { not: excludeId } } : {}),
      appointmentDate: { gte: startOfDay, lte: endOfDay },
      timeSlot,
      status: { in: ACTIVE_SLOT_STATUSES },
      OR: orConditions,
    },
    include: {
      pet: { select: { id: true, name: true } },
      service: { select: { id: true, name: true } },
    },
  });

  if (!conflicts || conflicts.length === 0) return null;

  const dateLabel = targetDate.toLocaleDateString('vi-VN');
  const serviceConflict = serviceId ? conflicts.find((c) => c.serviceId === serviceId) : null;
  const petConflict = petId ? conflicts.find((c) => c.petId === petId) : null;

  if (serviceConflict) {
    const svcName = serviceConflict.service?.name || 'dịch vụ này';
    if (petId && serviceConflict.petId === petId) {
      const petName = serviceConflict.pet?.name || 'thú cưng này';
      return {
        type: 'PET_AND_SERVICE',
        conflict: serviceConflict,
        message: `Bé ${petName} đã có lịch "${svcName}" vào khung giờ ${timeSlot} ngày ${dateLabel} rồi!`,
      };
    }
    return {
      type: 'SERVICE',
      conflict: serviceConflict,
      message: `Khung giờ ${timeSlot} ngày ${dateLabel} của dịch vụ "${svcName}" đã có khách đặt. Vui lòng chọn khung giờ hoặc dịch vụ khác!`,
    };
  }

  if (petConflict) {
    const petName = petConflict.pet?.name || 'thú cưng này';
    const conflictSvcName = petConflict.service?.name || 'dịch vụ khác';
    return {
      type: 'PET',
      conflict: petConflict,
      message: `Bé ${petName} đã có lịch "${conflictSvcName}" vào khung giờ ${timeSlot} ngày ${dateLabel}. Một thú cưng không thể đặt trùng 2 dịch vụ cùng khung giờ!`,
    };
  }

  return null;
};

const getBookedSlots = async ({ date, serviceId } = {}, db = prisma) => {
  const where = {
    status: { in: ACTIVE_SLOT_STATUSES },
  };
  if (serviceId) {
    where.serviceId = serviceId;
  }
  if (date) {
    const { startOfDay, endOfDay } = getDayRange(date);
    where.appointmentDate = { gte: startOfDay, lte: endOfDay };
  }
  return await db.appointment.findMany({
    where,
    select: {
      id: true,
      serviceId: true,
      appointmentDate: true,
      timeSlot: true,
      status: true,
    },
    orderBy: { appointmentDate: 'asc' },
  });
};

const buildAppointmentWhere = (user) => {
  if (user && user.role === 'CUSTOMER') {
    return { customerId: user.id };
  }
  // Nhân viên (CARE_STAFF) và Quản trị (ADMIN) xem toàn bộ lịch hẹn của cửa hàng để điều phối,
  // tránh lỗi Prisma+MongoDB bỏ sót lịch mới chưa có field staffId (isSet: false) hoặc ẩn ca đồng nghiệp.
  return {};
};

const getAppointmentsByUser = async (user) => {
  const where = buildAppointmentWhere(user);

  try {
    return await prisma.appointment.findMany({
      where,
      include: {
        pet: true,
        customer: { select: { fullName: true, phone: true, email: true } },
        staff: { select: { fullName: true } },
        service: true,
      },
      orderBy: [{ createdAt: 'desc' }, { appointmentDate: 'desc' }],
    });
  } catch (err) {
    // Fallback an toàn nếu có bản ghi cũ tham chiếu tới pet/service/customer đã bị xóa (tránh lỗi 500 trắng danh sách)
    console.warn('Appointment relation hydrate fallback:', err.message);
    const rawApps = await prisma.appointment.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { appointmentDate: 'desc' }],
    });
    const petIds = [...new Set(rawApps.map((a) => a.petId).filter(Boolean))];
    const userIds = [...new Set(rawApps.flatMap((a) => [a.customerId, a.staffId]).filter(Boolean))];
    const serviceIds = [...new Set(rawApps.map((a) => a.serviceId).filter(Boolean))];

    const [pets, users, services] = await Promise.all([
      petIds.length ? prisma.pet.findMany({ where: { id: { in: petIds } } }) : [],
      userIds.length
        ? prisma.user.findMany({
            where: { id: { in: userIds } },
            select: { id: true, fullName: true, phone: true, email: true },
          })
        : [],
      serviceIds.length ? prisma.serviceCatalog.findMany({ where: { id: { in: serviceIds } } }) : [],
    ]);

    const petMap = new Map(pets.map((p) => [p.id, p]));
    const userMap = new Map(users.map((u) => [u.id, u]));
    const serviceMap = new Map(services.map((s) => [s.id, s]));

    return rawApps.map((a) => ({
      ...a,
      pet: petMap.get(a.petId) || null,
      customer: userMap.get(a.customerId) || null,
      staff: a.staffId ? userMap.get(a.staffId) || null : null,
      service: serviceMap.get(a.serviceId) || null,
    }));
  }
};

const createNewAppointment = async (
  { petId, serviceId, appointmentDate, totalPrice, timeSlot, notes },
  customerId
) => {
  const targetDate = new Date(appointmentDate);
  const service = await prisma.serviceCatalog.findUnique({ where: { id: serviceId } });

  // Kiểm tra trùng khung giờ (Slot Lock) theo từng dịch vụ + chặn trùng cùng thú cưng
  const slotConflict = await checkSlotConflict({
    appointmentDate: targetDate,
    timeSlot,
    serviceId,
    petId,
  });

  if (slotConflict) {
    throw new Error(slotConflict.message);
  }

  return await prisma.appointment.create({
    data: {
      petId,
      customerId,
      staffId: null,
      serviceId,
      appointmentDate: targetDate,
      totalPrice: totalPrice !== undefined && totalPrice !== null ? parseFloat(totalPrice) : service?.price || 0,
      timeSlot,
      notes,
      status: 'PENDING',
    },
    include: {
      pet: true,
      service: true,
      customer: { select: { fullName: true, phone: true, email: true } },
    },
  });
};

const updateAppointmentStatus = async (id, { status, careSummary, staffId }, user) => {
  const dataToUpdate = {};
  if (status) dataToUpdate.status = status;
  if (careSummary) dataToUpdate.careSummary = careSummary;
  if (staffId) dataToUpdate.staffId = staffId;
  if (user.role === 'CARE_STAFF' && !dataToUpdate.staffId) {
    dataToUpdate.staffId = user.id;
  }

  return await prisma.appointment.update({
    where: { id },
    data: dataToUpdate,
    include: { pet: true, service: true, customer: true, staff: true },
  });
};

const rescheduleAppointment = async (
  id,
  { appointmentDate, totalPrice, timeSlot, notes },
  user
) => {
  const existing = await prisma.appointment.findUnique({
    where: { id },
    include: { service: true },
  });
  if (!existing) {
    throw new Error('Lịch hẹn không tồn tại.');
  }
  if (user.role === 'CUSTOMER' && existing.customerId !== user.id) {
    throw new Error('Bạn không có quyền chỉnh sửa lịch hẹn này.');
  }
  const editableStatuses = user.role === 'CUSTOMER' ? ['PENDING'] : ['PENDING', 'CONFIRMED'];
  if (!editableStatuses.includes(existing.status)) {
    throw new Error('Chỉ có thể đổi lịch khi ca hẹn chưa bắt đầu thực hiện.');
  }

  const nextDate = appointmentDate ? new Date(appointmentDate) : existing.appointmentDate;
  const nextSlot = timeSlot || existing.timeSlot;

  const slotConflict = await checkSlotConflict({
    appointmentDate: nextDate,
    timeSlot: nextSlot,
    serviceId: existing.serviceId,
    petId: existing.petId,
    excludeId: id,
  });

  if (slotConflict) {
    throw new Error(slotConflict.message);
  }

  const dataToUpdate = {
    appointmentDate: nextDate,
    timeSlot: nextSlot,
  };
  if (notes !== undefined) dataToUpdate.notes = notes;
  if (totalPrice !== undefined && totalPrice !== null) dataToUpdate.totalPrice = parseFloat(totalPrice);

  return await prisma.appointment.update({
    where: { id },
    data: dataToUpdate,
    include: { pet: true, service: true, customer: true, staff: true },
  });
};

const formatCancellationNote = ({ role, fullName, reason }) => {
  const cleanReason = String(reason || '').trim();
  if (cleanReason.length < 3) {
    throw new Error('Vui lòng nhập lý do hủy lịch hẹn (tối thiểu 3 ký tự).');
  }
  if (cleanReason.length > 500) {
    throw new Error('Lý do hủy lịch hẹn tối đa 500 ký tự.');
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

const cancelAppointment = async (id, user, reason) => {
  const app = await prisma.appointment.findUnique({ where: { id } });
  if (!app) {
    throw new Error('Lịch hẹn không tồn tại.');
  }
  if (user.role === 'CUSTOMER' && app.customerId !== user.id) {
    throw new Error('Bạn không có quyền hủy lịch hẹn này.');
  }
  const cancellableStatuses = user.role === 'CUSTOMER' ? ['PENDING'] : ['PENDING', 'CONFIRMED'];
  if (!cancellableStatuses.includes(app.status)) {
    throw new Error('Chỉ có thể hủy ca hẹn khi đang chờ tiếp nhận (PENDING / CONFIRMED).');
  }

  let actorName = user.fullName || '';
  if (!actorName && user.id) {
    const actor = await prisma.user.findUnique({
      where: { id: user.id },
      select: { fullName: true },
    });
    actorName = actor?.fullName || '';
  }

  const careSummary = formatCancellationNote({
    role: user.role,
    fullName: actorName,
    reason,
  });

  const dataToUpdate = {
    status: 'CANCELLED',
    careSummary,
  };
  if (user.role !== 'CUSTOMER' && user.id) {
    dataToUpdate.staffId = user.id;
  }

  return await prisma.appointment.update({
    where: { id },
    data: dataToUpdate,
    include: {
      pet: true,
      service: true,
      customer: { select: { fullName: true, phone: true, email: true } },
      staff: { select: { fullName: true } },
    },
  });
};

const getAllServices = async () => {
  return await prisma.serviceCatalog.findMany({
    orderBy: { createdAt: 'asc' },
  });
};

const createNewService = async ({
  name,
  description,
  durationMinutes,
  price,
  category,
  image,
  targetPet,
  standard,
  processSteps,
  prepNote,
  status,
}) => {
  return await prisma.serviceCatalog.create({
    data: {
      name,
      description,
      durationMinutes: parseInt(durationMinutes || 45, 10),
      price: parseFloat(price),
      category: category || 'Spa & Grooming',
      image: image ? String(image).trim() : null,
      targetPet: targetPet ? String(targetPet).trim() : null,
      standard: standard ? String(standard).trim() : null,
      processSteps: processSteps ? String(processSteps).trim() : null,
      prepNote: prepNote ? String(prepNote).trim() : null,
      status: status === 'INACTIVE' ? 'INACTIVE' : 'ACTIVE',
    },
  });
};

const updateService = async (
  id,
  { name, description, durationMinutes, price, category, image, targetPet, standard, processSteps, prepNote, status }
) => {
  const data = {};
  if (name !== undefined) data.name = name;
  if (description !== undefined) data.description = description;
  if (durationMinutes !== undefined) data.durationMinutes = parseInt(durationMinutes, 10);
  if (price !== undefined) data.price = parseFloat(price);
  if (category !== undefined) data.category = category;
  if (image !== undefined) data.image = image ? String(image).trim() : null;
  if (targetPet !== undefined) data.targetPet = targetPet ? String(targetPet).trim() : null;
  if (standard !== undefined) data.standard = standard ? String(standard).trim() : null;
  if (processSteps !== undefined) data.processSteps = processSteps ? String(processSteps).trim() : null;
  if (prepNote !== undefined) data.prepNote = prepNote ? String(prepNote).trim() : null;
  if (status !== undefined) data.status = status === 'INACTIVE' ? 'INACTIVE' : 'ACTIVE';

  return await prisma.serviceCatalog.update({
    where: { id },
    data,
  });
};

const deleteService = async (id) => {
  return await prisma.serviceCatalog.delete({ where: { id } });
};

module.exports = {
  ACTIVE_SLOT_STATUSES,
  getDayRange,
  checkSlotConflict,
  getBookedSlots,
  buildAppointmentWhere,
  formatCancellationNote,
  getAppointmentsByUser,
  createNewAppointment,
  updateAppointmentStatus,
  rescheduleAppointment,
  cancelAppointment,
  getAllServices,
  createNewService,
  updateService,
  deleteService,
};
