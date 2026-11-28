const express = require('express');
const cors = require('cors');
const dotenv = require('dotenv');

dotenv.config();

const apiRoutes = require('./routes/api');
const prisma = require('./config/prisma');
const { ensureDefaultServices } = require('./config/defaultServices');
const { ensureDefaultOperationalData } = require('./config/defaultOperationalData');
const { ensureDefaultReviews } = require('./services/reviewService');

const app = express();
const PORT = process.env.PORT || 5000;

// Middlewares
app.use(cors());
app.use(express.json({ limit: '10mb' }));

// Health Check
app.get('/health', (req, res) => {
  res.json({
    status: 'ok',
    service: 'PetCare Express Backend',
    timestamp: new Date().toISOString(),
  });
});

// API Routes
app.use('/api', apiRoutes);

// Global Error Handler
app.use((err, req, res, next) => {
  console.error('Unhandled Error:', err.stack);
  res.status(500).json({
    message: 'Đã xảy ra lỗi hệ thống server.',
    error: process.env.NODE_ENV === 'development' ? err.message : undefined,
  });
});

app.listen(PORT, async () => {
  console.log(`🚀 PetCare Backend Server is running on http://localhost:${PORT}`);
  console.log(`🔗 API Endpoint: http://localhost:${PORT}/api`);
  try {
    const syncRes = await ensureDefaultServices(prisma);
    console.log(
      `✅ Service catalog synced (${syncRes.createdCount} added, ${syncRes.updatedCount} updated, ${syncRes.removedCount || 0} removed, ${syncRes.totalExpected} standard services)`
    );
    const opRes = await ensureDefaultOperationalData(prisma);
    console.log(
      `✅ Operational data synced (${opRes.usersTotal} users, ${opRes.suppliersTotal} suppliers, +${opRes.productsAdded} products, +${opRes.appointmentsAdded} appointments, +${opRes.ordersAdded} orders, +${opRes.proposalsAdded || 0} proposals)`
    );
    const revRes = await ensureDefaultReviews(prisma);
    if (revRes.seededCount > 0) {
      console.log(`✅ Customer reviews synced (+${revRes.seededCount} reviews)`);
    }
  } catch (err) {
    console.warn('⚠️ Startup service catalog sync skipped:', err.message);
  }
});
