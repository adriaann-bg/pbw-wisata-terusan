import fs from 'fs';
import path from 'path';
import { pool } from '../config/db.js';

const schemaPath = path.resolve(process.cwd(), 'database', 'schema.sql');
const sql = fs.readFileSync(schemaPath, 'utf-8');

await pool.query(sql);
console.log('Migrasi database Neon PostgreSQL selesai.');
await pool.end();
