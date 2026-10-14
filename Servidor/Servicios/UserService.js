import bcrypt from 'bcryptjs';
import DatabaseService from './DatabaseService.js';

class UserService {
  static allowedRoles = new Set(['admin', 'recepcion', 'empleado']);

  static normalizeUsername(username) {
    const normalized = String(username || '').trim().toLowerCase();
    if (!/^[a-z0-9._-]{3,150}$/.test(normalized)) {
      throw new Error('El usuario debe tener entre 3 y 150 caracteres alfanuméricos, punto, guion o guion bajo');
    }
    return normalized;
  }

  static validateRole(role) {
    if (!this.allowedRoles.has(role)) throw new Error('Rol de usuario inválido');
    return role;
  }

  static async findByUsername(username) {
    const sql = 'SELECT id, username, passwordHash, role, active, twoFactorEnabled, twoFactorSecret, backupCodes, createdAt FROM users WHERE LOWER(username) = LOWER(?);';
    const [rows] = await DatabaseService.query(sql, [username]);
    return rows[0] || null;
  }

  static async verifyCredentials(username, password) {
    const user = await this.findByUsername(username);
    if (!user || !user.active) {
      return null;
    }

    const isValidPassword = await bcrypt.compare(password, user.passwordHash);
    if (!isValidPassword) {
      return null;
    }

    const { passwordHash, ...safeUser } = user;
    return safeUser;
  }

  static async getAllUsers() {
    const sql = 'SELECT id, username, role, active, twoFactorEnabled, createdAt FROM users ORDER BY createdAt DESC;';
    const [rows] = await DatabaseService.query(sql);
    return rows;
  }

  static async createUser({ username, password, role = 'empleado' }) {
    if (!username || !password) {
      throw new Error('Usuario y contraseña son obligatorios');
    }

    const normalizedUsername = this.normalizeUsername(username);
    if (typeof password !== 'string' || password.length < 8) {
      throw new Error('La contraseña debe tener al menos 8 caracteres');
    }
    const validRole = this.validateRole(role);
    const existing = await this.findByUsername(normalizedUsername);
    if (existing) {
      throw new Error('El nombre de usuario ya existe');
    }

    const passwordHash = await bcrypt.hash(password, 10);
    const sql = `INSERT INTO users (username, passwordHash, role, active, createdAt) VALUES (?, ?, ?, 1, NOW());`;
    const [result] = await DatabaseService.query(sql, [normalizedUsername, passwordHash, validRole]);

    return {
      id: result.insertId,
      username: normalizedUsername,
      role: validRole,
      active: true,
      twoFactorEnabled: false,
      createdAt: new Date().toISOString()
    };
  }

  static async updateUserRole(id, role, active) {
    const validRole = this.validateRole(role);
    if (!Number.isInteger(Number(id)) || Number(id) <= 0) throw new Error('ID de usuario inválido');
    if (typeof active !== 'boolean') throw new Error('El estado activo debe ser booleano');
    const sql = 'UPDATE users SET role = ?, active = ? WHERE id = ?;';
    const [result] = await DatabaseService.query(sql, [validRole, active ? 1 : 0, id]);
    if (!result.affectedRows) throw new Error('Usuario no encontrado');
  }

  static async setTwoFactor(id, enabled, secret = null, backupCodes = null) {
    const sql = 'UPDATE users SET twoFactorEnabled = ?, twoFactorSecret = ?, backupCodes = ? WHERE id = ?;';
    const [result] = await DatabaseService.query(sql, [enabled ? 1 : 0, secret, backupCodes ? JSON.stringify(backupCodes) : null, id]);
    if (!result.affectedRows) throw new Error('Usuario no encontrado');
  }

  static async consumeBackupCode(username, code) {
    const user = await this.findByUsername(username);
    if (!user || !user.twoFactorEnabled || !user.backupCodes) return false;
    let backupCodes;
    try {
      backupCodes = Array.isArray(user.backupCodes) ? user.backupCodes : JSON.parse(user.backupCodes);
    } catch {
      return false;
    }
    const index = backupCodes.findIndex(item => item?.code === code && !item.used);
    if (index < 0) return false;
    backupCodes[index] = { ...backupCodes[index], used: true };
    await this.setTwoFactor(user.id, true, user.twoFactorSecret, backupCodes);
    return true;
  }

  static async deleteUser(id) {
    const sql = 'DELETE FROM users WHERE id = ?;';
    const [result] = await DatabaseService.query(sql, [id]);
    if (!result.affectedRows) throw new Error('Usuario no encontrado');
  }
}

export default UserService;
