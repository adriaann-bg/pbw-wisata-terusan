import fs from 'fs';
import path from 'path';
import { pool } from '../config/db.js';

const seedPath = path.resolve(process.cwd(), 'database', 'seed.sql');
const sql = fs.readFileSync(seedPath, 'utf-8');

await pool.query(sql);
console.log('Seeding data wisata & akun default selesai.');
await pool.end();
