const test = require('node:test');
const assert = require('node:assert/strict');
const {
  ACTIVE_SLOT_STATUSES,
  checkSlotConflict,
  getBookedSlots,
} = require('../src/services/appointmentService');

const makeMockDb = (records) => ({
  appointment: {
    findMany: async ({ where }) => {
      return records.filter((rec) => {
        if (where.id?.not && rec.id === where.id.not) return false;
        if (where.status?.in && !where.status.in.includes(rec.status)) return false;
        if (where.timeSlot && rec.timeSlot !== where.timeSlot) return false;
        if (where.serviceId && rec.serviceId !== where.serviceId) return false;
        if (where.appointmentDate) {
          const ts = new Date(rec.appointmentDate).getTime();
          if (where.appointmentDate.gte && ts < where.appointmentDate.gte.getTime()) return false;
          if (where.appointmentDate.lte && ts > where.appointmentDate.lte.getTime()) return false;
        }
        if (Array.isArray(where.OR) && where.OR.length > 0) {
          const matchedOr = where.OR.some((cond) => {
            if (cond.serviceId && rec.serviceId === cond.serviceId) return true;
            if (cond.petId && rec.petId === cond.petId) return true;
            return false;
          });
          if (!matchedOr) return false;
        }
        return true;
      });
    },
  },
});

const baseRecords = [
  {
    id: 'app-1',
    petId: 'pet-heo',
    serviceId: 'svc-spa',
    appointmentDate: new Date('2026-12-15T00:00:00.000Z'),
    timeSlot: '19:00 - 20:00',
    status: 'PENDING',
    pet: { id: 'pet-heo', name: 'heo' },
    service: { id: 'svc-spa', name: 'Spa Grooming Trọn Gói' },
  },
  {
    id: 'app-cancelled',
    petId: 'pet-miu',
    serviceId: 'svc-vaccine',
    appointmentDate: new Date('2026-12-15T00:00:00.000Z'),
    timeSlot: '19:00 - 20:00',
    status: 'CANCELLED',
    pet: { id: 'pet-miu', name: 'Miu' },
    service: { id: 'svc-vaccine', name: 'Tiêm Phòng' },
  },
];

test('Cho phép đặt dịch vụ KHÁC cùng khung giờ cho thú cưng KHÁC (không khóa chéo dịch vụ)', async () => {
  const db = makeMockDb(baseRecords);
  const conflict = await checkSlotConflict(
    {
      appointmentDate: '2026-12-15',
      timeSlot: '19:00 - 20:00',
      serviceId: 'svc-exam',
      petId: 'pet-miu',
    },
    db
  );
  assert.equal(conflict, null);
});

test('Chặn đặt trùng CÙNG dịch vụ cùng khung giờ dù khác thú cưng', async () => {
  const db = makeMockDb(baseRecords);
  const conflict = await checkSlotConflict(
    {
      appointmentDate: '2026-12-15',
      timeSlot: '19:00 - 20:00',
      serviceId: 'svc-spa',
      petId: 'pet-miu',
    },
    db
  );
  assert.ok(conflict);
  assert.equal(conflict.type, 'SERVICE');
  assert.match(conflict.message, /Spa Grooming Trọn Gói/);
});

test('Chặn đặt dịch vụ KHÁC cùng khung giờ cho CÙNG 1 thú cưng', async () => {
  const db = makeMockDb(baseRecords);
  const conflict = await checkSlotConflict(
    {
      appointmentDate: '2026-12-15',
      timeSlot: '19:00 - 20:00',
      serviceId: 'svc-exam',
      petId: 'pet-heo',
    },
    db
  );
  assert.ok(conflict);
  assert.equal(conflict.type, 'PET');
  assert.match(conflict.message, /Bé heo/);
});

test('Chặn đặt trùng cả dịch vụ lẫn thú cưng với thông báo rõ ràng', async () => {
  const db = makeMockDb(baseRecords);
  const conflict = await checkSlotConflict(
    {
      appointmentDate: '2026-12-15',
      timeSlot: '19:00 - 20:00',
      serviceId: 'svc-spa',
      petId: 'pet-heo',
    },
    db
  );
  assert.ok(conflict);
  assert.equal(conflict.type, 'PET_AND_SERVICE');
});

test('Không khóa khung giờ của lịch đã hủy (CANCELLED) hoặc hoàn thành (COMPLETED)', async () => {
  const db = makeMockDb(baseRecords);
  const conflict = await checkSlotConflict(
    {
      appointmentDate: '2026-12-15',
      timeSlot: '19:00 - 20:00',
      serviceId: 'svc-vaccine',
      petId: 'pet-miu',
    },
    db
  );
  assert.equal(conflict, null);
});

test('Đổi lịch (reschedule) bỏ qua chính bản ghi đang đổi qua excludeId', async () => {
  const db = makeMockDb(baseRecords);
  const conflict = await checkSlotConflict(
    {
      appointmentDate: '2026-12-15',
      timeSlot: '19:00 - 20:00',
      serviceId: 'svc-spa',
      petId: 'pet-heo',
      excludeId: 'app-1',
    },
    db
  );
  assert.equal(conflict, null);
});

test('getBookedSlots chỉ trả về các ca đang hoạt động (ACTIVE_SLOT_STATUSES)', async () => {
  const db = makeMockDb(baseRecords);
  const slots = await getBookedSlots({ date: '2026-12-15' }, db);
  assert.equal(slots.length, 1);
  assert.equal(slots[0].id, 'app-1');
  assert.equal(ACTIVE_SLOT_STATUSES.includes(slots[0].status), true);
});
