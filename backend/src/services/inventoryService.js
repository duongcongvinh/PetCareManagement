const prisma = require('../config/prisma');

const getAllProducts = async () => {
  return await prisma.product.findMany({
    include: { supplier: true },
    orderBy: { name: 'asc' },
  });
};

const resolveSupplierId = async (supplierId, supplierName) => {
  if (supplierId && /^[0-9a-fA-F]{24}$/.test(String(supplierId))) {
    return supplierId;
  }
  if (supplierName && String(supplierName).trim()) {
    const found = await prisma.supplier.findFirst({
      where: { name: { contains: String(supplierName).trim(), mode: 'insensitive' } },
    });
    if (found) return found.id;
  }
  return null;
};

const validateProductPayload = (
  { name, unitPrice, costPrice, currentStock, minStockLevel, maxStockLevel },
  { isCreate = false } = {}
) => {
  if (isCreate && (!name || !String(name).trim())) {
    throw new Error('Vui lòng nhập tên sản phẩm!');
  }

  if (isCreate || unitPrice !== undefined) {
    const sell = Number(unitPrice);
    if (unitPrice === '' || unitPrice === null || Number.isNaN(sell) || sell <= 0) {
      throw new Error('Đơn giá bán phải lớn hơn 0 đ!');
    }
  }

  if (isCreate || (costPrice !== undefined && costPrice !== '')) {
    const cost = Number(costPrice);
    if (costPrice === null || Number.isNaN(cost) || cost <= 0) {
      throw new Error('Giá vốn nhập phải lớn hơn 0 đ!');
    }
  }

  if (isCreate || currentStock !== undefined) {
    const stock = Number(currentStock);
    if (
      currentStock === '' ||
      currentStock === null ||
      Number.isNaN(stock) ||
      !Number.isInteger(stock) ||
      stock <= 0
    ) {
      throw new Error('Số lượng tồn kho phải là số nguyên lớn hơn 0 (tối thiểu 1 sản phẩm)!');
    }
  }

  let parsedMin;
  if (minStockLevel !== undefined && minStockLevel !== '') {
    parsedMin = Number(minStockLevel);
    if (Number.isNaN(parsedMin) || !Number.isInteger(parsedMin) || parsedMin <= 0) {
      throw new Error('Ngưỡng cảnh báo Min phải là số nguyên lớn hơn 0 (tối thiểu 1)!');
    }
  }

  let parsedMax;
  if (maxStockLevel !== undefined && maxStockLevel !== '') {
    parsedMax = Number(maxStockLevel);
    if (Number.isNaN(parsedMax) || !Number.isInteger(parsedMax) || parsedMax <= 0) {
      throw new Error('Ngưỡng tối đa Max phải là số nguyên lớn hơn 0 (tối thiểu 1)!');
    }
  }

  if (parsedMin !== undefined && parsedMax !== undefined && parsedMax < parsedMin) {
    throw new Error('Ngưỡng tối đa (Max) phải lớn hơn hoặc bằng ngưỡng cảnh báo (Min)!');
  }
};

const createNewProduct = async ({
  name,
  category,
  sku,
  unitPrice,
  costPrice,
  currentStock,
  minStockLevel,
  maxStockLevel,
  supplierId,
  supplierName,
  image,
  brand,
  unit,
  targetPet,
  origin,
  expiryDate,
  description,
  usageGuide,
  status,
}) => {
  validateProductPayload(
    { name, unitPrice, costPrice, currentStock, minStockLevel, maxStockLevel },
    { isCreate: true }
  );
  const resolvedSupId = await resolveSupplierId(supplierId, supplierName);
  const product = await prisma.product.create({
    data: {
      name: String(name).trim(),
      category,
      sku,
      unitPrice: parseFloat(unitPrice),
      costPrice: parseFloat(costPrice),
      currentStock: parseInt(currentStock, 10),
      minStockLevel: minStockLevel !== undefined && minStockLevel !== '' ? parseInt(minStockLevel, 10) : 10,
      maxStockLevel: maxStockLevel !== undefined && maxStockLevel !== '' ? parseInt(maxStockLevel, 10) : 100,
      supplierId: resolvedSupId,
      image: image ? String(image).trim() : null,
      brand: brand ? String(brand).trim() : null,
      unit: unit ? String(unit).trim() : null,
      targetPet: targetPet ? String(targetPet).trim() : null,
      origin: origin ? String(origin).trim() : null,
      expiryDate: expiryDate ? String(expiryDate).trim() : null,
      description: description ? String(description).trim() : null,
      usageGuide: usageGuide ? String(usageGuide).trim() : null,
      status: status === 'INACTIVE' ? 'INACTIVE' : 'ACTIVE',
    },
    include: { supplier: true },
  });

  if (product.currentStock > 0) {
    await prisma.stockTransaction.create({
      data: {
        productId: product.id,
        type: 'IN',
        quantity: product.currentStock,
        note: 'Khởi tạo số lượng kho ban đầu',
      },
    });
  }

  return product;
};

const updateProductStock = async (id, { type, quantity, note, minStockLevel, maxStockLevel }) => {
  const product = await prisma.product.findUnique({ where: { id } });
  if (!product) {
    throw new Error('Sản phẩm không tồn tại.');
  }

  let newStock = product.currentStock;
  const changeQty = parseInt(quantity, 10);

  if (Number.isNaN(changeQty) || changeQty < 0) {
    throw new Error('Số lượng tồn kho không hợp lệ (không được âm).');
  }

  if (type === 'IN') {
    if (changeQty <= 0) throw new Error('Số lượng nhập kho phải lớn hơn 0!');
    newStock += changeQty;
  } else if (type === 'OUT') {
    if (changeQty <= 0) throw new Error('Số lượng xuất kho phải lớn hơn 0!');
    if (product.currentStock < changeQty) {
      throw new Error('Số lượng xuất vượt quá tồn kho hiện tại!');
    }
    newStock -= changeQty;
  } else if (type === 'ADJUSTMENT') {
    newStock = changeQty;
  } else {
    throw new Error('Loại giao dịch kho không hợp lệ (chỉ hỗ trợ IN, OUT, ADJUSTMENT).');
  }

  const updateData = { currentStock: newStock };
  if (minStockLevel !== undefined && minStockLevel !== '' && !Number.isNaN(parseInt(minStockLevel, 10))) {
    updateData.minStockLevel = Math.max(0, parseInt(minStockLevel, 10));
  }
  if (maxStockLevel !== undefined && maxStockLevel !== '' && !Number.isNaN(parseInt(maxStockLevel, 10))) {
    updateData.maxStockLevel = Math.max(1, parseInt(maxStockLevel, 10));
  }

  const updatedProduct = await prisma.product.update({
    where: { id },
    data: updateData,
  });

  await prisma.stockTransaction.create({
    data: {
      productId: id,
      type,
      quantity: changeQty,
      note:
        note ||
        (type === 'ADJUSTMENT'
          ? `Điều chỉnh tồn kho: ${product.currentStock} → ${newStock}`
          : 'Cập nhật kho thủ công'),
    },
  });

  return updatedProduct;
};

const updateProduct = async (
  id,
  {
    name,
    category,
    sku,
    unitPrice,
    costPrice,
    currentStock,
    minStockLevel,
    maxStockLevel,
    supplierId,
    supplierName,
    image,
    brand,
    unit,
    targetPet,
    origin,
    expiryDate,
    description,
    usageGuide,
    status,
  }
) => {
  if (!/^[0-9a-fA-F]{24}$/.test(String(id || ''))) {
    throw new Error('Mã sản phẩm không hợp lệ trong cơ sở dữ liệu.');
  }
  const existing = await prisma.product.findUnique({ where: { id } });
  if (!existing) {
    throw new Error('Sản phẩm không tồn tại.');
  }

  validateProductPayload(
    {
      name,
      unitPrice,
      costPrice,
      currentStock,
      minStockLevel: minStockLevel !== undefined ? minStockLevel : existing.minStockLevel,
      maxStockLevel: maxStockLevel !== undefined ? maxStockLevel : existing.maxStockLevel,
    },
    { isCreate: false }
  );

  const data = {};
  if (name !== undefined && String(name).trim()) data.name = String(name).trim();
  if (category !== undefined && String(category).trim()) data.category = String(category).trim();
  if (sku !== undefined && String(sku).trim()) data.sku = String(sku).trim().toUpperCase();
  if (unitPrice !== undefined && !Number.isNaN(parseFloat(unitPrice))) data.unitPrice = parseFloat(unitPrice);
  if (costPrice !== undefined && !Number.isNaN(parseFloat(costPrice))) data.costPrice = parseFloat(costPrice);
  if (currentStock !== undefined && !Number.isNaN(parseInt(currentStock, 10))) data.currentStock = parseInt(currentStock, 10);
  if (minStockLevel !== undefined && !Number.isNaN(parseInt(minStockLevel, 10))) data.minStockLevel = parseInt(minStockLevel, 10);
  if (maxStockLevel !== undefined && !Number.isNaN(parseInt(maxStockLevel, 10))) data.maxStockLevel = parseInt(maxStockLevel, 10);
  if (supplierId !== undefined || supplierName !== undefined) {
    const resolved = await resolveSupplierId(supplierId, supplierName);
    data.supplierId = resolved;
  }
  if (image !== undefined) data.image = image ? String(image).trim() : null;
  if (brand !== undefined) data.brand = brand ? String(brand).trim() : null;
  if (unit !== undefined) data.unit = unit ? String(unit).trim() : null;
  if (targetPet !== undefined) data.targetPet = targetPet ? String(targetPet).trim() : null;
  if (origin !== undefined) data.origin = origin ? String(origin).trim() : null;
  if (expiryDate !== undefined) data.expiryDate = expiryDate ? String(expiryDate).trim() : null;
  if (description !== undefined) data.description = description ? String(description).trim() : null;
  if (usageGuide !== undefined) data.usageGuide = usageGuide ? String(usageGuide).trim() : null;
  if (status !== undefined) data.status = status === 'INACTIVE' ? 'INACTIVE' : 'ACTIVE';

  return await prisma.product.update({
    where: { id },
    data,
    include: { supplier: true },
  });
};

const deleteProduct = async (id) => {
  if (!/^[0-9a-fA-F]{24}$/.test(String(id || ''))) {
    throw new Error('Mã sản phẩm không hợp lệ trong cơ sở dữ liệu.');
  }
  const existing = await prisma.product.findUnique({ where: { id } });
  if (!existing) {
    throw new Error('Sản phẩm không tồn tại hoặc đã bị xóa.');
  }

  await prisma.orderItem.deleteMany({ where: { productId: id } });
  return await prisma.product.delete({ where: { id } });
};

const getLowStockProducts = async () => {
  const allProducts = await prisma.product.findMany({ include: { supplier: true } });
  return allProducts.filter((p) => p.currentStock <= p.minStockLevel);
};

const getAllSuppliers = async () => {
  return await prisma.supplier.findMany({ orderBy: { name: 'asc' } });
};

const createNewSupplier = async ({ name, contactPerson, phone, email, address }) => {
  return await prisma.supplier.create({
    data: {
      name,
      contactPerson,
      phone,
      email,
      address,
    },
  });
};

const updateSupplierById = async (id, { name, contactPerson, phone, email, address }) => {
  if (!/^[0-9a-fA-F]{24}$/.test(String(id || ''))) {
    throw new Error('Mã nhà cung cấp không hợp lệ.');
  }
  const data = {};
  if (name !== undefined && String(name).trim()) data.name = String(name).trim();
  if (contactPerson !== undefined) data.contactPerson = contactPerson;
  if (phone !== undefined) data.phone = phone;
  if (email !== undefined) data.email = email;
  if (address !== undefined) data.address = address;
  return await prisma.supplier.update({
    where: { id },
    data,
  });
};

const deleteSupplierById = async (id) => {
  if (!/^[0-9a-fA-F]{24}$/.test(String(id || ''))) {
    throw new Error('Mã nhà cung cấp không hợp lệ.');
  }
  await prisma.product.updateMany({
    where: { supplierId: id },
    data: { supplierId: null },
  });
  return await prisma.supplier.delete({ where: { id } });
};

module.exports = {
  validateProductPayload,
  getAllProducts,
  createNewProduct,
  updateProduct,
  updateProductStock,
  deleteProduct,
  getLowStockProducts,
  getAllSuppliers,
  createNewSupplier,
  updateSupplierById,
  deleteSupplierById,
};
