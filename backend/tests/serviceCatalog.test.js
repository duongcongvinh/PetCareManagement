const test = require('node:test');
const assert = require('node:assert/strict');
const { DEFAULT_SERVICES, ensureDefaultServices } = require('../src/config/defaultServices');

test('DEFAULT_SERVICES chứa đủ 18 dịch vụ thuộc đúng 3 danh mục chuẩn (không còn Khách Sạn & Khoa Sinh Sản)', () => {
  assert.equal(DEFAULT_SERVICES.length, 18);

  const byCategory = DEFAULT_SERVICES.reduce((acc, s) => {
    acc[s.category] = (acc[s.category] || 0) + 1;
    return acc;
  }, {});

  assert.deepEqual(byCategory, {
    'Spa & Grooming': 8,
    'Y Tế & Tiêm Phòng': 6,
    'Khám Bệnh & Trị Liệu': 4,
  });

  // Đảm bảo không còn danh mục Khách Sạn & Lưu Trú, Khoa Sinh Sản hay tên cũ Khám Bệnh
  assert.equal(DEFAULT_SERVICES.filter((s) => s.category === 'Khách Sạn & Lưu Trú').length, 0);
  assert.equal(DEFAULT_SERVICES.filter((s) => s.category === 'Khoa Sinh Sản').length, 0);
  assert.equal(DEFAULT_SERVICES.filter((s) => s.category === 'Khám Bệnh').length, 0);
});

test('Không còn bất kỳ dịch vụ sản khoa / hộ sinh / triệt sản nào trong DEFAULT_SERVICES', () => {
  const forbiddenKeywords = ['siêu âm thai', 'hộ sinh', 'đỡ đẻ', 'mổ đẻ', 'triệt sản', 'thiến', 'pyometra'];

  for (const kw of forbiddenKeywords) {
    assert.equal(
      DEFAULT_SERVICES.some((s) => s.name.toLowerCase().includes(kw)),
      false,
      `Không được còn dịch vụ chứa "${kw}"`
    );
  }
});

test('ensureDefaultServices xóa an toàn dịch vụ Khách Sạn & Khoa Sinh Sản không bị tham chiếu và giữ dịch vụ có lịch hẹn cũ', async () => {
  const rows = [
    { id: '1', name: 'Phòng VIP Suite Kính Cường Lực & Camera Trực Tuyến 24/7', category: 'Khách Sạn & Lưu Trú' },
    { id: '2', name: 'Siêu Âm Thai Kỹ Thuật Số Doppler & Dự Sinh Chuẩn Xác', category: 'Khoa Sinh Sản' },
    { id: '3', name: 'Phòng Khách Sạn Standard Điều Hòa 24/7 (Tiêu Chuẩn)', category: 'Khách Sạn & Lưu Trú' },
    { id: '4', name: 'Khám Sức Khỏe Tổng Quát', category: 'Khám Bệnh' },
  ];
  const deletedIds = [];

  const mockPrisma = {
    serviceCatalog: {
      updateMany: async ({ where, data }) => {
        const targets = where.category.in;
        for (const r of rows) {
          if (targets.includes(r.category)) r.category = data.category;
        }
      },
      findMany: async () => [...rows],
      delete: async ({ where }) => {
        deletedIds.push(where.id);
        const idx = rows.findIndex((r) => r.id === where.id);
        if (idx >= 0) rows.splice(idx, 1);
      },
      update: async ({ where, data }) => {
        const row = rows.find((r) => r.id === where.id);
        if (row) Object.assign(row, data);
        return row;
      },
      create: async ({ data }) => {
        const created = { id: `new-${rows.length + 1}`, ...data };
        rows.push(created);
        return created;
      },
    },
    appointment: {
      count: async ({ where }) => (where.serviceId === '3' ? 1 : 0),
    },
  };

  const res = await ensureDefaultServices(mockPrisma);

  assert.equal(res.removedCount, 2);
  assert.deepEqual(deletedIds, ['1', '2']); // id=1 (Khách sạn, 0 lịch) và id=2 (Khoa Sinh Sản, 0 lịch) bị xóa; id=3 (1 lịch hẹn cũ) được giữ an toàn
  assert.equal(rows.find((r) => r.id === '4').category, 'Khám Bệnh & Trị Liệu');
  assert.equal(res.createdCount, 17);
  assert.equal(res.totalExpected, 18);
});
