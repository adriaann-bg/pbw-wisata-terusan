import express from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
import path from 'path';

import authRoutes from './services/auth/auth.routes.js';
import catalogRoutes from './services/catalog/catalog.routes.js';
import paymentRoutes from './services/payment/payment.routes.js';
import ticketingRoutes from './services/ticketing/ticketing.routes.js';

dotenv.config();

const app = express();

app.use(cors());
app.use(express.json());

// Sajikan file frontend statis & folder PDF lokal saat berjalan di server biasa
if (!process.env.NETLIFY && !process.env.AWS_LAMBDA_FUNCTION_NAME) {
  app.use(express.static(path.resolve(process.cwd(), 'frontend')));
  app.use('/storage', express.static(path.resolve(process.cwd(), 'storage')));
}

// 4 Microservice REST API Routes
app.use('/api/auth', authRoutes);
app.use('/api/catalog', catalogRoutes);
app.use('/api', catalogRoutes);
app.use('/api/payments', paymentRoutes);
app.use('/api', ticketingRoutes);

app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok', service: 'Wisata Terusan API Gateway', timestamp: new Date().toISOString() });
});

export default app;
