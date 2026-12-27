import jwt from 'jsonwebtoken';
import { getJwtSecret } from '../config/env.js';

export function authenticateJwt(req, res, next) {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Token autentikasi tidak ditemukan.' });
  }
  const token = authHeader.slice(7);
  try {
    req.user = jwt.verify(token, getJwtSecret(), { algorithms: ['HS256'] });
    return next();
  } catch {
    return res.status(401).json({ error: 'Token tidak valid atau sudah kedaluwarsa.' });
  }
}

export function optionalJwt(req, _res, next) {
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    try {
      req.user = jwt.verify(authHeader.slice(7), getJwtSecret(), { algorithms: ['HS256'] });
    } catch {
      req.user = null;
    }
  }
  next();
}

export function requireRoles(...allowedRoles) {
  return (req, res, next) => {
    if (!req.user || !allowedRoles.includes(req.user.role)) {
      return res.status(403).json({ error: 'Akses ditolak untuk peran akun Anda.' });
    }
    return next();
  };
}